/** Unified OpenAI-compatible LLM client with SSRF guards, secret redaction, param fallback, and SSE recovery. */

import { redactSecrets } from "../security/redactor.js";
import {
  EndpointSecurityError,
  safeEndpointFetch,
  validateEndpointUrl,
} from "../security/ssrf.js";
import type { ScopeLLMConfig } from "../security/vault.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export class LLMError extends Error {
  readonly code: string;
  readonly detail: string;
  readonly statusCode: number | null;
  readonly model: string;

  constructor(
    code: string,
    detail = "",
    options: { statusCode?: number | null; model?: string } = {},
  ) {
    super(detail || code);
    this.name = "LLMError";
    this.code = code;
    this.detail = detail;
    this.statusCode = options.statusCode ?? null;
    this.model = options.model ?? "";
  }
}

export interface SmokeTestResult {
  readonly normalizedBaseUrl: string;
  readonly latencyMs: number;
  readonly replyPreview: string;
}

export interface LLMResponse {
  readonly content: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

interface RawChoice {
  text?: unknown;
  finish_reason?: unknown;
  message?: {
    content?: unknown;
    tool_calls?: Array<{ function?: { arguments?: unknown } }>;
  };
  delta?: {
    content?: unknown;
  };
}

interface RawCompletionResponse {
  choices?: RawChoice[];
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
  };
}

const NON_CHAT_MODEL_KEYWORDS: readonly string[] = [
  "embedding",
  "embed-",
  "whisper",
  "tts",
  "dall-e",
  "imagen",
  "veo",
  "moderation",
  "transcribe",
  "audio",
  "speech",
  "realtime",
  "robotics",
  "computer-use",
  "image",
  "aqa",
  "rerank",
  "babbage",
  "davinci",
  "sora",
  "lyria",
  "nano-banana",
];

const CHAT_MODEL_PRIORITY: readonly (readonly [string, number])[] = [
  ["flash-lite-latest", 0],
  ["flash-latest", 1],
  ["flash-lite", 2],
  ["flash", 3],
  ["mini", 4],
  ["deepseek-chat", 4],
  ["deepseek-flash", 4],
  ["haiku", 5],
  ["sonnet", 6],
  ["gpt-5", 6],
  ["gpt-4o", 7],
  ["versatile", 7],
  ["pro", 8],
];

export function formatLlmError(err: LLMError): string {
  const detail = err.detail || err.code;
  switch (err.code) {
    case "err_ssrf_scheme":
      return "Endpoint URL must start with `https://`.";
    case "err_ssrf_private":
      return "Endpoint blocked because it targets a private, local, or intranet address.";
    case "err_ssrf_invalid":
      return `Invalid Endpoint URL format: ${detail}`;
    case "err_auth":
      return "Invalid or revoked API Key (HTTP 401). Update it via `/config`.";
    case "err_forbidden":
      return "API Key lacks access to this model or region (HTTP 403).";
    case "err_quota":
      return "API Key out of credits or rate limited (HTTP 402/429). Retry later or update via `/config`.";
    case "err_not_found":
      return `Model \`${err.model || "unknown"}\` not found or Endpoint path is wrong (HTTP 404): ${detail}`;
    case "err_bad_request":
      return `Endpoint rejected the request (HTTP 400): ${detail}`;
    case "err_server":
      return "Provider returned a temporary server error (HTTP 5xx). Try again shortly.";
    case "err_timeout":
      return "Endpoint timed out. Try again shortly.";
    case "err_connection":
      return "Could not reach the Endpoint URL.";
    default:
      return `API error: ${detail}`;
  }
}

export function filterAndRankChatModels(
  rawModelIds: readonly string[],
  currentModel = "",
): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const raw of rawModelIds) {
    let mid = String(raw ?? "").trim();
    if (mid.startsWith("models/")) {
      mid = mid.slice("models/".length);
    }
    if (!mid || seen.has(mid)) continue;
    const low = mid.toLowerCase();
    if (NON_CHAT_MODEL_KEYWORDS.some((kw) => low.includes(kw))) continue;
    seen.add(mid);
    cleaned.push(mid);
  }

  const scoreKey = (mid: string): [number, number, string] => {
    if (currentModel && mid === currentModel) return [-1, 0, mid.toLowerCase()];
    const low = mid.toLowerCase();
    let rank = 50;
    for (const [token, score] of CHAT_MODEL_PRIORITY) {
      if (low.includes(token)) {
        rank = Math.min(rank, score);
      }
    }
    const isPreview =
      low.includes("preview") || low.includes("exp") || low.includes("alpha") ? 1 : 0;
    return [rank, isPreview, low];
  };

  cleaned.sort((a, b) => {
    const ka = scoreKey(a);
    const kb = scoreKey(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    return ka[2].localeCompare(kb[2]);
  });

  return cleaned;
}

function shouldUseJsonResponseFormat(model: string, baseUrl: string): boolean {
  const lowModel = model.toLowerCase();
  const lowUrl = baseUrl.toLowerCase();
  if (lowModel.includes("claude") || lowUrl.includes("anthropic.com")) {
    return false;
  }
  return true;
}

function isReasoningCapableModel(model: string): boolean {
  const bare = model.trim().toLowerCase().split("/").pop() ?? "";
  return (
    bare.startsWith("gemini-2.5") ||
    bare.startsWith("gemini-3") ||
    bare.startsWith("gpt-5") ||
    /^(?:o1|o3|o4)(?:[-.]|$)/.test(bare)
  );
}

function extractErrorDetailFromBody(rawBody: string, apiKey: string): string {
  let extracted = "";
  try {
    let parsed: unknown = JSON.parse(rawBody);
    // Google's OpenAI-compatible layer wraps errors in a single-element JSON array.
    if (Array.isArray(parsed) && parsed.length > 0) {
      parsed = parsed[0];
    }
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (
        obj.error &&
        typeof obj.error === "object" &&
        (obj.error as Record<string, unknown>).message
      ) {
        extracted = String((obj.error as Record<string, unknown>).message);
      } else if (obj.message) {
        extracted = String(obj.message);
      }
    }
  } catch {
    extracted = rawBody;
  }
  return redactSecrets((extracted || rawBody).slice(0, 280).trim(), [apiKey]);
}

function mapHttpError(
  status: number,
  rawBody: string,
  apiKey: string,
  model: string,
): LLMError {
  const detail = extractErrorDetailFromBody(rawBody, apiKey);
  if (status === 401) {
    return new LLMError("err_auth", detail, { statusCode: 401, model });
  }
  if (status === 403) {
    return new LLMError("err_forbidden", detail, { statusCode: 403, model });
  }
  if (status === 402 || status === 429) {
    return new LLMError("err_quota", detail, { statusCode: status, model });
  }
  if (status === 404) {
    return new LLMError("err_not_found", detail, { statusCode: 404, model });
  }
  if (status === 400 || status === 422) {
    return new LLMError("err_bad_request", detail, { statusCode: status, model });
  }
  if (status >= 500) {
    return new LLMError("err_server", detail, { statusCode: status, model });
  }
  return new LLMError("err_unknown", detail, { statusCode: status, model });
}

function mapNetworkError(err: unknown, apiKey: string, model: string): LLMError {
  if (err instanceof LLMError) return err;
  if (err instanceof EndpointSecurityError) {
    return new LLMError(err.code, err.message, { model });
  }
  const name = err instanceof Error ? err.name : "";
  const msg = redactSecrets(err instanceof Error ? err.message : String(err), [apiKey]).slice(
    0,
    200,
  );
  if (name === "TimeoutError" || name === "AbortError") {
    return new LLMError("err_timeout", msg, { model });
  }
  return new LLMError("err_connection", msg, { model });
}

function extractChoiceText(response: RawCompletionResponse): string {
  const choice = response.choices?.[0];
  if (!choice) return "";
  const msg = choice.message;
  if (!msg) {
    return typeof choice.text === "string" ? choice.text : "";
  }

  if (typeof msg.content === "string" && msg.content.trim()) {
    return msg.content;
  }
  if (Array.isArray(msg.content)) {
    const parts: string[] = [];
    for (const item of msg.content) {
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const itemType = obj.type;
        if (
          (itemType === undefined || itemType === "text" || itemType === "output_text") &&
          typeof obj.text === "string"
        ) {
          parts.push(obj.text);
        }
      }
    }
    const joined = parts.join("");
    if (joined.trim()) return joined;
  }

  // Some OpenAI-to-Claude proxies emit JSON inside tool_calls[0].function.arguments.
  const toolArgs = msg.tool_calls?.[0]?.function?.arguments;
  if (typeof toolArgs === "string" && toolArgs.trim()) {
    return toolArgs;
  }
  return "";
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export class UnifiedLLMClient {
  private readonly allowLocal: boolean;
  private readonly requestTimeoutMs: number;
  private readonly smokeTimeoutMs: number;

  constructor(
    options: {
      allowLocalEndpoints?: boolean;
      requestTimeoutSeconds?: number;
      smokeTestTimeoutSeconds?: number;
    } = {},
  ) {
    this.allowLocal = options.allowLocalEndpoints ?? false;
    this.requestTimeoutMs = (options.requestTimeoutSeconds ?? 18) * 1000;
    this.smokeTimeoutMs = (options.smokeTestTimeoutSeconds ?? 15) * 1000;
  }

  private async postChatRaw(
    baseUrl: string,
    apiKey: string,
    model: string,
    body: Record<string, unknown>,
    deadlineMs: number,
    maxRetries: number,
  ): Promise<Response> {
    const endpoint = `${baseUrl}/chat/completions`;
    let lastError: LLMError | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 1_000) {
        throw lastError ?? new LLMError("err_timeout", "Request timed out.", { model });
      }
      let response: Response;
      try {
        response = await safeEndpointFetch(
          endpoint,
          {
            method: "POST",
            headers: buildAuthHeaders(apiKey),
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(remainingMs),
          },
          { allowLocal: this.allowLocal },
        );
      } catch (err) {
        lastError = mapNetworkError(err, apiKey, model);
        if (
          attempt < maxRetries &&
          lastError.code !== "err_timeout" &&
          lastError.code !== "err_ssrf_private" &&
          lastError.code !== "err_ssrf_scheme" &&
          lastError.code !== "err_ssrf_invalid" &&
          deadlineMs - Date.now() >= 3_000
        ) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        throw lastError;
      }

      if (response.ok) return response;

      const rawText = await response.text();
      if (
        isTransientStatus(response.status) &&
        attempt < maxRetries &&
        deadlineMs - Date.now() >= 3_000
      ) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      throw mapHttpError(response.status, rawText, apiKey, model);
    }

    throw lastError ?? new LLMError("err_unknown", "Request failed.", { model });
  }

  private async callWithParamFallback(
    baseUrl: string,
    apiKey: string,
    initialBody: Record<string, unknown>,
    deadlineMs: number,
    maxRetries: number,
  ): Promise<{ data: RawCompletionResponse; sentJsonFormat: boolean }> {
    const body = { ...initialBody };
    const model = String(body.model ?? "");

    for (let i = 0; i < 4; i += 1) {
      try {
        const res = await this.postChatRaw(baseUrl, apiKey, model, body, deadlineMs, maxRetries);
        return {
          data: (await res.json()) as RawCompletionResponse,
          sentJsonFormat: "response_format" in body,
        };
      } catch (err) {
        if (!(err instanceof LLMError) || err.code !== "err_bad_request") {
          throw err;
        }
        const errText = err.detail.toLowerCase();
        let changed = false;

        if (
          "reasoning_effort" in body &&
          (errText.includes("reasoning") ||
            errText.includes("unrecognized") ||
            errText.includes("unknown") ||
            errText.includes("extra_forbidden"))
        ) {
          delete body.reasoning_effort;
          changed = true;
        }
        if (
          "response_format" in body &&
          (errText.includes("response_format") ||
            errText.includes("json_object") ||
            errText.includes("json"))
        ) {
          delete body.response_format;
          changed = true;
        }
        if (
          "max_tokens" in body &&
          (errText.includes("max_tokens") || errText.includes("max_completion_tokens"))
        ) {
          body.max_completion_tokens = body.max_tokens;
          delete body.max_tokens;
          changed = true;
        }
        if ("temperature" in body && errText.includes("temperature")) {
          delete body.temperature;
          changed = true;
        }
        if (!changed) throw err;
      }
    }

    const res = await this.postChatRaw(baseUrl, apiKey, model, body, deadlineMs, maxRetries);
    return {
      data: (await res.json()) as RawCompletionResponse,
      sentJsonFormat: "response_format" in body,
    };
  }

  private async streamFallback(
    baseUrl: string,
    apiKey: string,
    model: string,
    messages: readonly ChatMessage[],
    maxTokens: number,
    deadlineMs: number,
  ): Promise<{ content: string; promptTokens: number; completionTokens: number }> {
    if (deadlineMs - Date.now() < 2_500) {
      return { content: "", promptTokens: 0, completionTokens: 0 };
    }
    try {
      const response = await this.postChatRaw(
        baseUrl,
        apiKey,
        model,
        {
          model,
          messages,
          max_tokens: maxTokens,
          stream: true,
        },
        deadlineMs,
        0,
      );
      const rawSse = await response.text();
      const parts: string[] = [];
      let promptTokens = 0;
      let completionTokens = 0;

      for (const rawLine of rawSse.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const chunk = JSON.parse(data) as RawCompletionResponse;
          const pt = Number(chunk.usage?.prompt_tokens ?? 0);
          const ct = Number(chunk.usage?.completion_tokens ?? 0);
          if (pt > 0) promptTokens = pt;
          if (ct > 0) completionTokens = ct;
          const deltaText = chunk.choices?.[0]?.delta?.content;
          if (typeof deltaText === "string" && deltaText) {
            parts.push(deltaText);
          }
        } catch {
          // Ignore malformed SSE heartbeats.
        }
      }
      return { content: parts.join(""), promptTokens, completionTokens };
    } catch {
      return { content: "", promptTokens: 0, completionTokens: 0 };
    }
  }

  async verifyCredentials(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
  }): Promise<SmokeTestResult> {
    let normalizedBaseUrl: string;
    try {
      normalizedBaseUrl = validateEndpointUrl(input.baseUrl, { allowLocal: this.allowLocal });
    } catch (err) {
      if (err instanceof EndpointSecurityError) {
        throw new LLMError(err.code, err.message, { model: input.model });
      }
      throw err;
    }

    const cleanKey = (input.apiKey ?? "").trim();
    const cleanModel = (input.model ?? "").trim();
    if (!cleanKey) {
      throw new LLMError("err_auth", "Empty API key.", { model: cleanModel });
    }
    if (!cleanModel) {
      throw new LLMError("err_not_found", "Model ID is empty.", { model: cleanModel });
    }

    const t0 = Date.now();
    const messages: ChatMessage[] = [{ role: "user", content: "Ping. Reply with OK." }];
    let data: RawCompletionResponse;
    try {
      const smokeOutcome = await this.callWithParamFallback(
        normalizedBaseUrl,
        cleanKey,
        {
          model: cleanModel,
          messages,
          max_tokens: 8,
          temperature: 0,
        },
        Date.now() + this.smokeTimeoutMs,
        0,
      );
      data = smokeOutcome.data;
    } catch (err) {
      throw mapNetworkError(err, cleanKey, cleanModel);
    }

    if (!data.choices || data.choices.length === 0) {
      throw new LLMError(
        "err_bad_request",
        "Endpoint returned an empty or non-OpenAI-compatible response.",
        { model: cleanModel },
      );
    }

    const latencyMs = Math.max(1, Date.now() - t0);
    return {
      normalizedBaseUrl,
      latencyMs,
      replyPreview: extractChoiceText(data).trim().slice(0, 30),
    };
  }

  async listChatModels(creds: ScopeLLMConfig): Promise<string[]> {
    let normalizedBaseUrl: string;
    try {
      normalizedBaseUrl = validateEndpointUrl(creds.baseUrl, { allowLocal: this.allowLocal });
    } catch (err) {
      if (err instanceof EndpointSecurityError) {
        throw new LLMError(err.code, err.message, { model: creds.model });
      }
      throw err;
    }

    const timeoutMs = Math.min(this.smokeTimeoutMs, 12_000);
    let response: Response;
    try {
      response = await safeEndpointFetch(
        `${normalizedBaseUrl}/models`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${creds.apiKey}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        },
        { allowLocal: this.allowLocal },
      );
    } catch (err) {
      throw mapNetworkError(err, creds.apiKey, creds.model);
    }

    if (!response.ok) {
      const rawText = await response.text();
      throw mapHttpError(response.status, rawText, creds.apiKey, creds.model);
    }

    const payload = (await response.json()) as { data?: Array<{ id?: unknown }> };
    const rawIds = (payload.data ?? [])
      .map((item) => (item?.id ? String(item.id) : ""))
      .filter(Boolean);
    return filterAndRankChatModels(rawIds, creds.model);
  }

  async completeChat(
    creds: ScopeLLMConfig,
    messages: readonly ChatMessage[],
    options: {
      maxTokens?: number;
      temperature?: number;
      jsonMode?: boolean;
      timeoutMs?: number;
      lowReasoning?: boolean;
    } = {},
  ): Promise<LLMResponse> {
    let normalizedBaseUrl: string;
    try {
      normalizedBaseUrl = validateEndpointUrl(creds.baseUrl, { allowLocal: this.allowLocal });
    } catch (err) {
      if (err instanceof EndpointSecurityError) {
        throw new LLMError(err.code, err.message, { model: creds.model });
      }
      throw err;
    }

    const maxTokens = options.maxTokens ?? 1800;
    const temperature = options.temperature ?? 0.2;
    const jsonMode = options.jsonMode ?? true;
    const effectiveTimeoutMs = Math.max(
      3_000,
      Math.min(this.requestTimeoutMs, options.timeoutMs ?? this.requestTimeoutMs),
    );
    const deadlineMs = Date.now() + effectiveTimeoutMs;

    const initialBody: Record<string, unknown> = {
      model: creds.model,
      messages,
      max_tokens: maxTokens,
      temperature,
    };
    const usedJsonFormat =
      jsonMode && shouldUseJsonResponseFormat(creds.model, normalizedBaseUrl);
    if (usedJsonFormat) {
      initialBody.response_format = { type: "json_object" };
    }
    if (options.lowReasoning && isReasoningCapableModel(creds.model)) {
      initialBody.reasoning_effort = "low";
    }

    const firstAttempt = await this.callWithParamFallback(
      normalizedBaseUrl,
      creds.apiKey,
      initialBody,
      deadlineMs,
      1,
    );
    let response = firstAttempt.data;
    let content = extractChoiceText(response);
    let promptTokens = Number(response.usage?.prompt_tokens ?? 0) || 0;
    let completionTokens = Number(response.usage?.completion_tokens ?? 0) || 0;

    // Recovery 1: retry without response_format if the provider returned empty HTTP 200.
    if (!content.trim() && firstAttempt.sentJsonFormat && deadlineMs - Date.now() >= 3_000) {
      const retryAttempt = await this.callWithParamFallback(
        normalizedBaseUrl,
        creds.apiKey,
        {
          model: creds.model,
          messages,
          max_tokens: Math.max(maxTokens, 2400),
        },
        deadlineMs,
        0,
      );
      response = retryAttempt.data;
      content = extractChoiceText(response);
      promptTokens = Number(response.usage?.prompt_tokens ?? 0) || promptTokens;
      completionTokens = Number(response.usage?.completion_tokens ?? 0) || completionTokens;
    }

    // Recovery 2: SSE streaming fallback for proxies returning empty non-streaming bodies.
    if (!content.trim() && deadlineMs - Date.now() >= 2_500) {
      const streamed = await this.streamFallback(
        normalizedBaseUrl,
        creds.apiKey,
        creds.model,
        messages,
        Math.max(maxTokens, 2400),
        deadlineMs,
      );
      if (streamed.content.trim()) {
        content = streamed.content;
        promptTokens = streamed.promptTokens || promptTokens;
        completionTokens = streamed.completionTokens || completionTokens;
      }
    }

    if (!content.trim()) {
      const finishReason = String(response.choices?.[0]?.finish_reason ?? "no_choices");
      throw new LLMError(
        "err_unknown",
        `Model returned empty content (finish_reason=${finishReason}, completion_tokens=${completionTokens}). Try switching models via /model.`,
        { model: creds.model },
      );
    }

    return {
      content: content.trim(),
      promptTokens,
      completionTokens,
    };
  }
}
