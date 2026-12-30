/** Cloudflare Workers entrypoint: Discord HTTP Interactions + HMAC-signed /m/* media proxy. */

import {
  AI_COMMAND_NAMES,
  checkAiStorageReady,
  createLlmClient,
  getDefaultTargetLanguage,
  handleAiCommand,
  handleAiComponent,
  handleAiModalSubmit,
} from "./config-ui.js";
import {
  buildNativeYouTubePayload,
  buildPostPayload,
  canUserDeletePost,
  DELETE_CUSTOM_ID_PREFIX,
  deleteComponentMessage,
  editOriginalInteraction,
  INTERACTION_APPLICATION_COMMAND,
  INTERACTION_MESSAGE_COMPONENT,
  INTERACTION_MODAL_SUBMIT,
  INTERACTION_PING,
  MESSAGE_FLAG_EPHEMERAL,
  patchOriginalMessage,
  RESPONSE_CHANNEL_MESSAGE,
  RESPONSE_DEFERRED_CHANNEL_MESSAGE,
  RESPONSE_DEFERRED_UPDATE_MESSAGE,
  RESPONSE_PONG,
  sendEphemeralErrorAfterDefer,
  verifyDiscordSignature,
  type DiscordInteraction,
} from "./discord.js";
import { formatLlmError, LLMError } from "./llm/client.js";
import { getLanguageSpec, isSupportedLanguage } from "./llm/languages.js";
import { translatePostContent } from "./llm/translator.js";
import { preparePostMedia } from "./media.js";
import {
  extractFirstSupportedLink,
  fetchPost,
  formatSupportedPlatformsMessage,
  getProvider,
  PROVIDERS,
  resolveLink,
} from "./providers/index.js";
import { handleMediaProxy } from "./proxy.js";
import { resolveTranslationScopes } from "./security/permissions.js";
import { redactSecrets } from "./security/redactor.js";
import { D1KeyVault, type ScopeLLMConfig } from "./security/vault.js";
import { D1Store } from "./storage/d1-store.js";
import { CrawlError, type Env, type MatchedLink, type PostData } from "./types.js";

const ERROR_MESSAGES: Record<string, string> = {
  invalid_url: "Provide a valid public http:// or https:// post URL.",
  unsupported: "Unsupported URL. Run /supported to see all 11 supported platforms.",
  login_required: "This post requires login or the source blocked this edge IP.",
  not_found: "Could not find that post. Check that the link is public and still exists.",
  rate_limited: "The source platform rate-limited this request. Try again shortly.",
  ssrf_blocked: "That URL is not allowed.",
  too_large: "The source page exceeded the maximum download size.",
};

function isChannelAllowed(interaction: DiscordInteraction, env: Env): boolean {
  // Always allow DMs / Group DMs (User Install)
  if (!interaction.guild_id) return true;
  const raw = env.ALLOWED_CHANNEL_IDS?.trim();
  if (!raw) return true;
  const allowed = new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s)),
  );
  if (allowed.size === 0) return true;
  const chId = interaction.channel_id ?? interaction.channel?.id ?? "";
  const parentId = interaction.channel?.parent_id ?? "";
  return allowed.has(chId) || (parentId !== "" && allowed.has(parentId));
}

function ephemeralResponse(content: string): Response {
  return Response.json({
    type: RESPONSE_CHANNEL_MESSAGE,
    data: {
      content,
      flags: MESSAGE_FLAG_EPHEMERAL,
      allowed_mentions: { parse: [] },
    },
  });
}

function parseCacheTtlSeconds(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return 3600;
  return Math.max(60, Math.min(86_400, n));
}

function appendNotice(post: PostData, extraNotice: string): PostData {
  return {
    ...post,
    notice: post.notice ? `${post.notice}\n${extraNotice}` : extraNotice,
  };
}

async function resolveActiveTranslator(
  interaction: DiscordInteraction,
  env: Env,
): Promise<{
  scopeId: string;
  creds: ScopeLLMConfig;
  store: D1Store;
} | null> {
  const storage = checkAiStorageReady(env);
  if (!storage.ok) return null;
  const vault = new D1KeyVault(storage.db, storage.masterKey);
  const store = new D1Store(storage.db);
  for (const scopeId of resolveTranslationScopes(interaction)) {
    const creds = await vault.getRuntimeCredentials(scopeId);
    if (creds) {
      return { scopeId, creds, store };
    }
  }
  return null;
}

// Keep background repost work safely below Cloudflare Workers' 30s waitUntil ceiling
// so Discord always receives the final message or fallback notice instead of hanging.
const WORKER_WORK_BUDGET_MS = 22_000;

async function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), Math.max(100, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function processRepost(
  interaction: DiscordInteraction,
  link: MatchedLink,
  env: Env,
  origin: string,
  translation: { enabled: boolean; targetLangCode?: string } = { enabled: false },
): Promise<void> {
  const startedAt = Date.now();
  const workDeadlineMs = startedAt + WORKER_WORK_BUDGET_MS;
  const appId = interaction.application_id || env.DISCORD_APP_ID;
  const token = interaction.token;
  const requesterId = interaction.member?.user?.id ?? interaction.user?.id ?? "0";

  try {
    let activeTranslator: Awaited<ReturnType<typeof resolveActiveTranslator>> = null;
    if (translation.enabled) {
      try {
        activeTranslator = await resolveActiveTranslator(interaction, env);
      } catch (err) {
        const safeErr = redactSecrets(err instanceof Error ? err.message : "Vault error", [
          env.VAULT_MASTER_KEY ?? "",
        ]);
        await sendEphemeralErrorAfterDefer(
          appId,
          token,
          `Could not unlock AI translation vault: ${safeErr.slice(0, 180)}`,
        );
        return;
      }
      if (!activeTranslator) {
        await sendEphemeralErrorAfterDefer(
          appId,
          token,
          "No AI API key configured for this server or your account yet. Run `/config` (server admins) or `/config scope:Personal` to set one up.",
        );
        return;
      }
    }

    const ctx = { env, origin };
    const rawPost = await fetchPost(link, ctx);

    if (
      !rawPost.text &&
      rawPost.images.length === 0 &&
      rawPost.videos.length === 0 &&
      !rawPost.sharedPost &&
      !rawPost.externalLink
    ) {
      await sendEphemeralErrorAfterDefer(
        appId,
        token,
        "No text, image, or video content could be extracted from that post.",
      );
      return;
    }

    let postToRender: PostData = rawPost;
    let translationBadge: string | undefined;

    const remainingWorkMs = Math.max(4_000, workDeadlineMs - Date.now());
    const mediaPromise = preparePostMedia(rawPost, ctx, {
      spoiler: link.spoiler,
      deadlineMs: workDeadlineMs,
    });
    const translatePromise = activeTranslator
      ? withHardTimeout(
          (async () => {
            const defaultLang = getDefaultTargetLanguage(env);
            const langCode =
              translation.targetLangCode && isSupportedLanguage(translation.targetLangCode)
                ? translation.targetLangCode
                : await activeTranslator.store.getTargetLanguage(
                    activeTranslator.scopeId,
                    defaultLang,
                  );
            const targetLang = getLanguageSpec(langCode, defaultLang);
            const translateBudgetMs = Math.max(4_000, workDeadlineMs - Date.now() - 500);
            return await translatePostContent({
              post: rawPost,
              scopeId: activeTranslator.scopeId,
              creds: activeTranslator.creds,
              targetLang,
              llm: createLlmClient(env),
              store: activeTranslator.store,
              cacheTtlSeconds: parseCacheTtlSeconds(env.TRANSLATION_CACHE_TTL_SECONDS),
              timeoutMs: translateBudgetMs,
            });
          })().catch((err: unknown) => {
            const reason =
              err instanceof LLMError
                ? redactSecrets(formatLlmError(err), [activeTranslator.creds.apiKey])
                : redactSecrets(err instanceof Error ? err.message : "Translation failed.", [
                    activeTranslator.creds.apiKey,
                  ]);
            return {
              post: appendNotice(rawPost, `Translation skipped: ${reason.slice(0, 140)}`),
              translated: false,
              badge: undefined,
              notice: undefined,
            };
          }),
          remainingWorkMs,
          () => ({
            post: appendNotice(
              rawPost,
              "Translation skipped: Endpoint timed out. Try a faster model via `/model` or retry shortly.",
            ),
            translated: false,
            badge: undefined,
            notice: undefined,
          }),
        )
      : null;

    const [media, trResult] = await Promise.all([mediaPromise, translatePromise]);
    if (trResult) {
      postToRender = trResult.notice
        ? appendNotice(trResult.post, trResult.notice)
        : trResult.post;
      translationBadge = trResult.badge;
    }

    const hasPlayableVideo =
      media.files.some((f) => f.contentType.startsWith("video/")) ||
      media.gallery.some((g) => g.kind === "video");

    if (postToRender.platform === "youtube" && !hasPlayableVideo) {
      const nativePayload = buildNativeYouTubePayload(postToRender, {
        requesterId,
        spoiler: link.spoiler,
        translated: Boolean(trResult?.translated),
        translationBadge,
      });
      const nativeResp = await patchOriginalMessage(appId, token, nativePayload);
      if (!nativeResp.ok) {
        console.error(
          "Discord native YouTube PATCH @original failed",
          nativeResp.status,
          await nativeResp.text().catch(() => ""),
        );
        await sendEphemeralErrorAfterDefer(
          appId,
          token,
          "Discord rejected the rendered post. Try opening the original link directly.",
        );
      }
      return;
    }

    const payload = buildPostPayload(postToRender, media, {
      requesterId,
      spoiler: link.spoiler,
      provider: getProvider(postToRender.platform),
      translationBadge,
    });

    const resp = await editOriginalInteraction(
      appId,
      token,
      payload,
      media.files,
      media.proxyFallbacks,
    );
    if (!resp.ok) {
      if (resp.status === 413 && postToRender.platform === "youtube") {
        const nativeResp = await patchOriginalMessage(
          appId,
          token,
          buildNativeYouTubePayload(postToRender, {
            requesterId,
            spoiler: link.spoiler,
            translated: Boolean(trResult?.translated),
            translationBadge,
          }),
        );
        if (nativeResp.ok) return;
      }
      console.error("Discord PATCH @original failed", resp.status, await resp.text().catch(() => ""));
      await sendEphemeralErrorAfterDefer(
        appId,
        token,
        "Discord rejected the rendered post. Try opening the original link directly.",
      );
    }
  } catch (err) {
    if (err instanceof CrawlError) {
      console.warn("CrawlError", link.provider, err.reason, err.message);
      await sendEphemeralErrorAfterDefer(
        appId,
        token,
        ERROR_MESSAGES[err.reason] ?? "Could not fetch this post. Check that the link is public.",
      );
      return;
    }
    console.error("Unexpected repost error", link.url, err);
    await sendEphemeralErrorAfterDefer(
      appId,
      token,
      "Could not render this post due to an unexpected error.",
    );
  }
}

async function handleCommand(
  interaction: DiscordInteraction,
  env: Env,
  origin: string,
  ctx: ExecutionContext,
): Promise<Response> {
  const data = interaction.data;
  if (!data?.name) return ephemeralResponse("Invalid command payload.");

  if (data.name === "supported") {
    return ephemeralResponse(formatSupportedPlatformsMessage());
  }

  if (AI_COMMAND_NAMES.has(data.name)) {
    return await handleAiCommand(interaction, env, ctx);
  }

  if (!isChannelAllowed(interaction, env)) {
    return ephemeralResponse("This command is not enabled in this channel.");
  }

  // Message Context Menu: "Repost" (data.type === 3)
  if (data.type === 3 && data.name === "Repost") {
    const targetId = data.target_id ?? "";
    const targetMsg = data.resolved?.messages?.[targetId];
    const link = extractFirstSupportedLink(targetMsg?.content ?? "");
    if (!link) {
      return ephemeralResponse(
        "No supported social media link found in that message. Run /supported to check platforms.",
      );
    }
    ctx.waitUntil(processRepost(interaction, link, env, origin));
    return Response.json({ type: RESPONSE_DEFERRED_CHANNEL_MESSAGE });
  }

  // Slash command: /repost
  if (data.name === "repost") {
    const opts = data.options ?? [];
    const rawUrl = String(opts.find((o) => o.name === "url")?.value ?? "");
    const spoiler = Boolean(opts.find((o) => o.name === "spoiler")?.value ?? false);
    const translateOpt = opts.find((o) => o.name === "translate")?.value;
    const targetLangRaw = opts.find((o) => o.name === "target_lang")?.value;
    const targetLangCode =
      typeof targetLangRaw === "string" && targetLangRaw.trim()
        ? targetLangRaw.trim()
        : undefined;
    const wantsTranslate =
      translateOpt === true || (translateOpt === undefined && Boolean(targetLangCode));

    const { link, reason } = resolveLink(rawUrl, spoiler);
    if (!link) {
      return ephemeralResponse(
        ERROR_MESSAGES[reason ?? "invalid_url"] ?? "Provide a valid public post URL.",
      );
    }

    if (wantsTranslate) {
      const storage = checkAiStorageReady(env);
      if (!storage.ok) {
        return ephemeralResponse(storage.message);
      }
    }

    ctx.waitUntil(
      processRepost(interaction, link, env, origin, {
        enabled: wantsTranslate,
        targetLangCode,
      }),
    );
    return Response.json({ type: RESPONSE_DEFERRED_CHANNEL_MESSAGE });
  }

  return ephemeralResponse("Unknown command.");
}

async function handleComponent(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const customId = interaction.data?.custom_id ?? "";
  if (customId.startsWith("cfg:") || customId.startsWith("mdl:")) {
    return await handleAiComponent(interaction, env, ctx);
  }
  if (!customId.startsWith(DELETE_CUSTOM_ID_PREFIX)) {
    return ephemeralResponse("Unknown button action.");
  }

  const ownerId = customId.slice(DELETE_CUSTOM_ID_PREFIX.length);
  if (!canUserDeletePost(interaction, ownerId)) {
    return ephemeralResponse(
      "Only the user who requested this repost or a moderator with Manage Messages can delete it.",
    );
  }

  const messageId = interaction.message?.id;
  if (messageId) {
    const appId = interaction.application_id || env.DISCORD_APP_ID;
    ctx.waitUntil(deleteComponentMessage(appId, interaction.token, messageId));
  }
  return Response.json({ type: RESPONSE_DEFERRED_UPDATE_MESSAGE });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const reqUrl = new URL(request.url);

    // Health check endpoint
    if ((request.method === "GET" || request.method === "HEAD") && (reqUrl.pathname === "/" || reqUrl.pathname === "/healthz")) {
      return Response.json({
        status: "ok",
        runtime: "cloudflare-workers",
        platforms: PROVIDERS.map((p) => p.name),
        translationEnabled: checkAiStorageReady(env).ok,
      });
    }

    // HMAC-signed zero-copy media stream proxy
    if (reqUrl.pathname.startsWith("/m/")) {
      return await handleMediaProxy(request, env);
    }

    // Discord HTTP Interactions endpoint
    if (request.method === "POST" && (reqUrl.pathname === "/" || reqUrl.pathname === "/interactions")) {
      const signature = request.headers.get("X-Signature-Ed25519");
      const timestamp = request.headers.get("X-Signature-Timestamp");
      const rawBody = await request.text();

      const valid = await verifyDiscordSignature(
        rawBody,
        signature,
        timestamp,
        env.DISCORD_PUBLIC_KEY,
      );
      if (!valid) {
        return new Response("Invalid request signature", { status: 401 });
      }

      let interaction: DiscordInteraction;
      try {
        interaction = JSON.parse(rawBody) as DiscordInteraction;
      } catch {
        return new Response("Invalid JSON body", { status: 400 });
      }

      if (interaction.type === INTERACTION_PING) {
        return Response.json({ type: RESPONSE_PONG });
      }
      if (interaction.type === INTERACTION_APPLICATION_COMMAND) {
        return await handleCommand(interaction, env, reqUrl.origin, ctx);
      }
      if (interaction.type === INTERACTION_MESSAGE_COMPONENT) {
        return await handleComponent(interaction, env, ctx);
      }
      if (interaction.type === INTERACTION_MODAL_SUBMIT) {
        return await handleAiModalSubmit(interaction, env, ctx);
      }

      return ephemeralResponse("Unsupported interaction type.");
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
