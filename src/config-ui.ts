/** Interactive BYOK AI translation configuration commands, menus, and modals (zero runtime deps). */

import {
  MESSAGE_FLAG_EPHEMERAL,
  patchOriginalMessage,
  RESPONSE_CHANNEL_MESSAGE,
  RESPONSE_DEFERRED_CHANNEL_MESSAGE,
  RESPONSE_MODAL,
  RESPONSE_UPDATE_MESSAGE,
  type DiscordInteraction,
} from "./discord.js";
import { formatLlmError, LLMError, UnifiedLLMClient } from "./llm/client.js";
import {
  DEFAULT_TARGET_LANGUAGE,
  getLanguageSpec,
  LANGUAGE_LIST,
  type SupportedTargetLanguage,
} from "./llm/languages.js";
import { getPreset, PROVIDER_PRESETS, type ProviderPreset } from "./llm/presets.js";
import {
  getInteractionCallerId,
  hasGuildAdminPermission,
  resolveConfigScope,
  type ConfigScopeResult,
} from "./security/permissions.js";
import { redactSecrets } from "./security/redactor.js";
import { D1KeyVault } from "./security/vault.js";
import { D1Store } from "./storage/d1-store.js";
import type { Env } from "./types.js";

const NO_MENTIONS = { parse: [] as never[] };
const COLOR_INK_SLATE = 0x5865f2;
const COLOR_SAGE = 0x3d7a5a;
const COLOR_AMBER = 0xd98a2b;
const MODEL_PAGE_SIZE = 25;

export const AI_COMMAND_NAMES = new Set([
  "config",
  "model",
  "language",
  "status",
  "reset_config",
]);

export type AiStorageCheck =
  | { readonly ok: true; readonly db: D1Database; readonly masterKey: string }
  | { readonly ok: false; readonly message: string };

export function checkAiStorageReady(env: Env): AiStorageCheck {
  if (!env.DB) {
    return {
      ok: false,
      message:
        "AI translation is not enabled on this deployment yet. Bind a Cloudflare D1 database as `DB` and set the `VAULT_MASTER_KEY` secret (32+ chars).",
    };
  }
  const masterKey = (env.VAULT_MASTER_KEY ?? "").trim();
  if (masterKey.length < 32) {
    return {
      ok: false,
      message:
        "AI translation is not enabled yet. Set the `VAULT_MASTER_KEY` secret to a fixed random string of at least 32 characters.",
    };
  }
  return { ok: true, db: env.DB, masterKey };
}

export function getDefaultTargetLanguage(env: Env): SupportedTargetLanguage {
  return getLanguageSpec(env.DEFAULT_TARGET_LANGUAGE, DEFAULT_TARGET_LANGUAGE).code;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function createLlmClient(env: Env): UnifiedLLMClient {
  return new UnifiedLLMClient({
    allowLocalEndpoints: (env.ALLOW_LOCAL_ENDPOINTS ?? "").trim().toLowerCase() === "true",
    requestTimeoutSeconds: parsePositiveInt(env.LLM_REQUEST_TIMEOUT_SECONDS, 25, 5, 60),
    smokeTestTimeoutSeconds: parsePositiveInt(env.SMOKE_TEST_TIMEOUT_SECONDS, 15, 5, 30),
  });
}

function jsonMsg(
  data: Record<string, unknown>,
  ephemeral = true,
  type = RESPONSE_CHANNEL_MESSAGE,
): Response {
  const flags = ephemeral
    ? Number(data.flags ?? 0) | MESSAGE_FLAG_EPHEMERAL
    : data.flags;
  return Response.json({
    type,
    data: {
      ...data,
      ...(flags !== undefined ? { flags } : {}),
      allowed_mentions: NO_MENTIONS,
    },
  });
}

function deferEphemeral(): Response {
  return Response.json({
    type: RESPONSE_DEFERRED_CHANNEL_MESSAGE,
    data: { flags: MESSAGE_FLAG_EPHEMERAL },
  });
}

function getOptionValue(
  interaction: DiscordInteraction,
  name: string,
): string | number | boolean | undefined {
  return interaction.data?.options?.find((opt) => opt.name === name)?.value;
}

function getModalFieldValue(interaction: DiscordInteraction, customId: string): string {
  for (const row of interaction.data?.components ?? []) {
    for (const comp of row.components ?? []) {
      if (comp.custom_id === customId) {
        return (comp.value ?? "").trim();
      }
    }
  }
  return "";
}

function scopeCode(kind: "guild" | "user"): "g" | "u" {
  return kind === "guild" ? "g" : "u";
}

function scopeFlagToRequested(code: string): "server" | "personal" | null {
  if (code === "g") return "server";
  if (code === "u") return "personal";
  return null;
}

function scopeErrorText(reason: "admin_required" | "missing_user"): string {
  if (reason === "admin_required") {
    return (
      "Only members with **Manage Server** or **Administrator** can edit Server AI settings. " +
      "You can still configure your own key using `scope: Personal`."
    );
  }
  return "Could not identify the Discord user for this interaction.";
}

function randomSessionId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

function formatSafeError(err: unknown, secrets: readonly string[] = []): string {
  if (err instanceof LLMError) {
    return redactSecrets(formatLlmError(err), secrets);
  }
  if (err instanceof Error) {
    return redactSecrets(err.message || err.name, secrets).slice(0, 220);
  }
  return "Unexpected error.";
}

function buildConfigPanel(scope: Extract<ConfigScopeResult, { ok: true }>, storageMode: string) {
  const code = scopeCode(scope.kind);
  return {
    embeds: [
      {
        title: `Configure AI Translation (${scope.label})`,
        description:
          `Select a provider below or choose **Custom Endpoint** to open the private modal.\n` +
          `- Credentials are submitted privately and encrypted with AES-256-GCM\n` +
          `- A tiny live smoke test verifies Key, Endpoint, and Model before saving\n` +
          `- Scope: **${scope.label}** | Storage: \`${storageMode}\` (Write-Only)`,
        color: COLOR_INK_SLATE,
      },
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: `cfg:provider:${code}`,
            placeholder: "Select an OpenAI-compatible AI provider",
            min_values: 1,
            max_values: 1,
            options: PROVIDER_PRESETS.map((p) => ({
              label: p.name,
              value: p.id,
              description: p.description.slice(0, 100),
            })),
          },
        ],
      },
    ],
  };
}

function buildApiConfigModal(preset: ProviderPreset, code: "g" | "u") {
  return {
    custom_id: `cfg:modal:${code}:${preset.id}`,
    title: `Configure ${preset.name}`.slice(0, 45),
    components: [
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: "api_key",
            style: 1,
            label: "API Key (Write-Only)".slice(0, 45),
            placeholder: "sk-... / AIza... / AQ....",
            required: true,
            min_length: 6,
            max_length: 300,
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: "endpoint",
            style: 1,
            label: "Endpoint Base URL (https://)".slice(0, 45),
            value: preset.defaultBaseUrl,
            placeholder: "https://api.example.com/v1",
            required: true,
            min_length: 8,
            max_length: 250,
          },
        ],
      },
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: "model",
            style: 1,
            label: `Model ID (e.g. ${preset.defaultModel})`.slice(0, 45),
            value: preset.isCustom ? undefined : preset.defaultModel,
            placeholder: preset.defaultModel,
            required: true,
            min_length: 2,
            max_length: 120,
          },
        ],
      },
    ],
  };
}

function buildManualModelModal(currentModel: string, code: "g" | "u") {
  return {
    custom_id: `mdl:modal:${code}`,
    title: "Switch Model ID",
    components: [
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: "model_id",
            style: 1,
            label: "New Model ID",
            value: currentModel || undefined,
            placeholder: currentModel || "gemini-2.5-flash",
            required: true,
            min_length: 2,
            max_length: 120,
          },
        ],
      },
    ],
  };
}

interface ModelPickerPayload {
  models: string[];
  currentModel: string;
  scopeKind: "guild" | "user";
  panelEmbed: Record<string, unknown>;
}

function buildModelPickerComponents(sessionId: string, payload: ModelPickerPayload, page: number) {
  const totalPages = Math.max(1, Math.ceil(payload.models.length / MODEL_PAGE_SIZE));
  const clampedPage = Math.max(0, Math.min(totalPages - 1, page));
  const rows: Record<string, unknown>[] = [];

  if (payload.models.length > 0) {
    const start = clampedPage * MODEL_PAGE_SIZE;
    const slice = payload.models.slice(start, start + MODEL_PAGE_SIZE);
    rows.push({
      type: 1,
      components: [
        {
          type: 3,
          custom_id: `mdl:sel:${sessionId}:${clampedPage}`,
          placeholder: `Choose a model (${start + 1}-${start + slice.length} of ${payload.models.length})`.slice(0, 100),
          min_values: 1,
          max_values: 1,
          options: slice.map((mid) => ({
            label: mid.slice(0, 100),
            value: mid.slice(0, 100),
            description: mid === payload.currentModel ? "Active" : undefined,
            default: mid === payload.currentModel,
          })),
        },
      ],
    });
  }

  const buttons: Record<string, unknown>[] = [];
  if (totalPages > 1) {
    buttons.push(
      {
        type: 2,
        style: 2,
        label: "Prev",
        custom_id: `mdl:prev:${sessionId}:${clampedPage}`,
        disabled: clampedPage <= 0,
      },
      {
        type: 2,
        style: 2,
        label: "Next",
        custom_id: `mdl:next:${sessionId}:${clampedPage}`,
        disabled: clampedPage >= totalPages - 1,
      },
    );
  }
  buttons.push({
    type: 2,
    style: 2,
    label: "Enter manually",
    custom_id: `mdl:manual:${scopeCode(payload.scopeKind)}`,
  });

  rows.push({ type: 1, components: buttons });
  return rows;
}

async function verifyAndSwitchModel(params: {
  scopeId: string;
  scopeLabel: string;
  newModel: string;
  vault: D1KeyVault;
  llm: UnifiedLLMClient;
  store: D1Store;
}): Promise<{ ok: boolean; message: string }> {
  const creds = await params.vault.getRuntimeCredentials(params.scopeId);
  if (!creds) {
    return {
      ok: false,
      message: `No AI configuration saved for **${params.scopeLabel}**. Run \`/config\` first.`,
    };
  }

  const cleanModel = params.newModel.trim();
  try {
    const smoke = await params.llm.verifyCredentials({
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      model: cleanModel,
    });
    const status = await params.vault.updateModel(params.scopeId, cleanModel);
    await params.store.clearScopeCache(params.scopeId);
    return {
      ok: true,
      message:
        `Switched **${params.scopeLabel}** model (\`${smoke.latencyMs}ms\`)\n` +
        `- Provider: **${status.providerName}** (\`${status.endpointHost}\`)\n` +
        `- Active model: \`${status.model}\``,
    };
  } catch (err) {
    const errorMsg = formatSafeError(err, [creds.apiKey]);
    return {
      ok: false,
      message:
        `Could not switch to \`${cleanModel}\`. Kept previous model \`${creds.model}\`.\n` +
        `- Reason: ${errorMsg}`,
    };
  }
}

export async function handleAiCommand(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const storage = checkAiStorageReady(env);
  if (!storage.ok) {
    return jsonMsg({ content: storage.message }, true);
  }

  const name = interaction.data?.name ?? "";
  const requestedScope = String(getOptionValue(interaction, "scope") ?? "").trim() || undefined;
  const requireAdmin = name !== "status";
  const scope = resolveConfigScope(interaction, requestedScope, {
    requireAdminForGuild: requireAdmin,
  });
  if (!scope.ok) {
    return jsonMsg({ content: scopeErrorText(scope.reason) }, true);
  }

  const store = new D1Store(storage.db);
  const vault = new D1KeyVault(storage.db, storage.masterKey);
  const llm = createLlmClient(env);
  const defaultLang = getDefaultTargetLanguage(env);
  const appId = interaction.application_id || env.DISCORD_APP_ID;

  try {
    if (name === "config") {
      return jsonMsg(buildConfigPanel(scope, vault.storageMode), true);
    }

    if (name === "language") {
      const chosen = String(getOptionValue(interaction, "language") ?? defaultLang);
      const spec = await store.setTargetLanguage(scope.scopeId, chosen, defaultLang);
      const isPersonal = scope.kind === "user";
      return jsonMsg(
        {
          content: `${scope.label} default translation target language set to **${spec.label}** (\`${spec.code}\`).`,
        },
        isPersonal,
      );
    }

    if (name === "reset_config") {
      const deleted = await vault.deleteConfig(scope.scopeId);
      await store.clearScopeCache(scope.scopeId);
      return jsonMsg(
        {
          content: deleted
            ? `Cleared **${scope.label}** API key, endpoint, and cached translations.`
            : `No saved AI configuration found for **${scope.label}**.`,
        },
        true,
      );
    }

    if (name === "status") {
      const [langCode, status] = await Promise.all([
        store.getTargetLanguage(scope.scopeId, defaultLang),
        vault.getPublicStatus(scope.scopeId),
      ]);
      const langSpec = getLanguageSpec(langCode, defaultLang);
      const fields: Array<{ name: string; value: string; inline: boolean }> = [
        {
          name: "Status",
          value: status.configured ? "Configured | Write-Only" : "Not configured (run `/config`)",
          inline: false,
        },
      ];
      // Privacy invariant: /status never exposes API keys or endpointHost/URL.
      if (status.configured) {
        fields.push(
          { name: "Provider", value: `**${status.providerName}**`, inline: true },
          { name: "Model", value: `\`${status.model}\``, inline: true },
        );
      }
      fields.push({
        name: "Default target language",
        value: `${langSpec.label} (\`${langSpec.code}\`)`,
        inline: false,
      });

      if (scope.kind === "guild" && scope.callerId) {
        const personalStatus = await vault.getPublicStatus(`user:${scope.callerId}`);
        fields.push({
          name: "Your personal fallback",
          value: personalStatus.configured
            ? `Configured (**${personalStatus.providerName}**)`
            : "Not configured",
          inline: false,
        });
      }

      fields.push({
        name: "Storage",
        value: `\`${status.storageMode}\` | AES-256-GCM (Write-Only)`,
        inline: false,
      });

      return jsonMsg(
        {
          embeds: [
            {
              title: `AI Translation Status (${scope.label})`,
              color: status.configured ? COLOR_SAGE : COLOR_AMBER,
              fields,
              footer: { text: "Write-Only | API keys and endpoint URLs are never displayed" },
            },
          ],
        },
        scope.kind === "user",
      );
    }

    if (name === "model") {
      const status = await vault.getPublicStatus(scope.scopeId);
      if (!status.configured) {
        return jsonMsg(
          { content: `No AI configuration saved for **${scope.label}**. Run \`/config\` first.` },
          true,
        );
      }

      const directModel = String(getOptionValue(interaction, "model_id") ?? "").trim();
      if (directModel) {
        ctx.waitUntil(
          (async () => {
            const outcome = await verifyAndSwitchModel({
              scopeId: scope.scopeId,
              scopeLabel: scope.label,
              newModel: directModel,
              vault,
              llm,
              store,
            });
            await patchOriginalMessage(appId, interaction.token, { content: outcome.message });
          })(),
        );
        return jsonMsg(
          {
            content: `Testing model \`${directModel}\` on **${status.providerName}** (${scope.label})...`,
          },
          true,
        );
      }

      ctx.waitUntil(
        (async () => {
          try {
            const creds = await vault.getRuntimeCredentials(scope.scopeId);
            if (!creds) {
              await patchOriginalMessage(appId, interaction.token, {
                content: `No AI configuration saved for **${scope.label}**. Run \`/config\` first.`,
              });
              return;
            }
            let models: string[] = [];
            let fetchError = "";
            try {
              models = await llm.listChatModels(creds);
            } catch (err) {
              fetchError = formatSafeError(err, [creds.apiKey]);
            }

            const description =
              models.length > 0
                ? `Provider: **${status.providerName}** | \`${status.endpointHost}\`\n` +
                  `Current model: \`${status.model}\` | Found **${models.length}** chat models\n\n` +
                  "Pick a model below or click **Enter manually**. A live smoke test runs before switching."
                : `Provider: **${status.providerName}** | \`${status.endpointHost}\`\n` +
                  `Current model: \`${status.model}\`\n\n` +
                  `This endpoint did not return a \`/models\` list (${fetchError || "empty list"}). Click **Enter manually** to set a model ID.`;

            const panelEmbed = {
              title: `Select Model (${scope.label})`,
              description,
              color: COLOR_INK_SLATE,
            };
            const payload: ModelPickerPayload = {
              models,
              currentModel: status.model,
              scopeKind: scope.kind,
              panelEmbed,
            };
            const sessionId = randomSessionId();
            await store.saveUiSession(
              sessionId,
              scope.scopeId,
              scope.callerId,
              "model_picker",
              payload,
              300,
            );
            await patchOriginalMessage(appId, interaction.token, {
              embeds: [panelEmbed],
              components: buildModelPickerComponents(sessionId, payload, 0),
            });
          } catch (err) {
            await patchOriginalMessage(appId, interaction.token, {
              content: `Could not load model list: ${formatSafeError(err, [storage.masterKey])}`,
            });
          }
        })(),
      );
      return deferEphemeral();
    }
  } catch (err) {
    return jsonMsg(
      { content: `AI configuration error: ${formatSafeError(err, [storage.masterKey])}` },
      true,
    );
  }

  return jsonMsg({ content: "Unknown AI configuration command." }, true);
}

function authorizeSessionScope(
  interaction: DiscordInteraction,
  sessionScopeId: string,
  ownerUserId: string,
): { ok: true; label: string } | { ok: false; message: string } {
  const callerId = getInteractionCallerId(interaction);
  if (!callerId || callerId !== ownerUserId) {
    return {
      ok: false,
      message: "This panel belongs to another user. Run `/model` to open your own.",
    };
  }
  if (sessionScopeId.startsWith("guild:")) {
    const guildId = sessionScopeId.slice("guild:".length);
    if (interaction.guild_id !== guildId || !hasGuildAdminPermission(interaction)) {
      return {
        ok: false,
        message: "Only members with **Manage Server** or **Administrator** can change Server models.",
      };
    }
    return { ok: true, label: "Server" };
  }
  if (sessionScopeId === `user:${callerId}`) {
    return { ok: true, label: "Personal" };
  }
  return { ok: false, message: "This panel is invalid for the current context." };
}

export async function handleAiComponent(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const storage = checkAiStorageReady(env);
  if (!storage.ok) {
    return jsonMsg({ content: storage.message }, true);
  }

  const customId = interaction.data?.custom_id ?? "";
  const store = new D1Store(storage.db);
  const vault = new D1KeyVault(storage.db, storage.masterKey);
  const llm = createLlmClient(env);
  const appId = interaction.application_id || env.DISCORD_APP_ID;

  if (customId.startsWith("cfg:provider:")) {
    const code = customId.slice("cfg:provider:".length);
    const requested = scopeFlagToRequested(code);
    if (!requested) {
      return jsonMsg({ content: "Invalid configuration scope." }, true);
    }
    const scope = resolveConfigScope(interaction, requested, { requireAdminForGuild: true });
    if (!scope.ok) {
      return jsonMsg({ content: scopeErrorText(scope.reason) }, true);
    }
    const selectedId = interaction.data?.values?.[0] ?? "custom";
    const modal = buildApiConfigModal(getPreset(selectedId), scopeCode(scope.kind));
    return Response.json({ type: RESPONSE_MODAL, data: modal });
  }

  if (customId.startsWith("mdl:")) {
    const parts = customId.split(":");
    const action = parts[1] ?? "";

    if (action === "manual") {
      const requested = scopeFlagToRequested(parts[2] ?? "");
      if (!requested) {
        return jsonMsg({ content: "Invalid model scope." }, true);
      }
      const scope = resolveConfigScope(interaction, requested, { requireAdminForGuild: true });
      if (!scope.ok) {
        return jsonMsg({ content: scopeErrorText(scope.reason) }, true);
      }
      const status = await vault.getPublicStatus(scope.scopeId);
      return Response.json({
        type: RESPONSE_MODAL,
        data: buildManualModelModal(status.model, scopeCode(scope.kind)),
      });
    }

    const sessionId = parts[2] ?? "";
    const session = await store.getUiSession(sessionId);
    if (!session) {
      return jsonMsg(
        { content: "This panel expired. Run `/model` again to open a fresh one.", embeds: [], components: [] },
        true,
        RESPONSE_UPDATE_MESSAGE,
      );
    }

    const auth = authorizeSessionScope(interaction, session.scopeId, session.ownerUserId);
    if (!auth.ok) {
      return jsonMsg({ content: auth.message }, true);
    }

    const payload = JSON.parse(session.payloadJson) as ModelPickerPayload;

    if (action === "prev" || action === "next") {
      const curPage = Number.parseInt(parts[3] ?? "0", 10) || 0;
      const nextPage = action === "prev" ? Math.max(0, curPage - 1) : curPage + 1;
      return jsonMsg(
        {
          embeds: [payload.panelEmbed],
          components: buildModelPickerComponents(sessionId, payload, nextPage),
        },
        true,
        RESPONSE_UPDATE_MESSAGE,
      );
    }

    if (action === "sel") {
      const selectedModel = (interaction.data?.values?.[0] ?? "").trim();
      const status = await vault.getPublicStatus(session.scopeId);
      if (!status.configured) {
        return jsonMsg(
          {
            content: `No AI configuration saved for **${auth.label}**. Run \`/config\` first.`,
            embeds: [],
            components: [],
          },
          true,
          RESPONSE_UPDATE_MESSAGE,
        );
      }

      const curPage = Number.parseInt(parts[3] ?? "0", 10) || 0;
      ctx.waitUntil(
        (async () => {
          const outcome = await verifyAndSwitchModel({
            scopeId: session.scopeId,
            scopeLabel: auth.label,
            newModel: selectedModel,
            vault,
            llm,
            store,
          });
          if (outcome.ok) {
            await patchOriginalMessage(appId, interaction.token, {
              content: outcome.message,
              embeds: [],
              components: [],
            });
          } else {
            await patchOriginalMessage(appId, interaction.token, {
              content: outcome.message,
              embeds: [payload.panelEmbed],
              components: buildModelPickerComponents(sessionId, payload, curPage),
            });
          }
        })(),
      );

      return jsonMsg(
        {
          content: `Testing model \`${selectedModel}\` on **${status.providerName}** (${auth.label})...`,
          embeds: [],
          components: [],
        },
        true,
        RESPONSE_UPDATE_MESSAGE,
      );
    }
  }

  return jsonMsg({ content: "Unknown configuration action." }, true);
}

export async function handleAiModalSubmit(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const storage = checkAiStorageReady(env);
  if (!storage.ok) {
    return jsonMsg({ content: storage.message }, true);
  }

  const customId = interaction.data?.custom_id ?? "";
  const store = new D1Store(storage.db);
  const vault = new D1KeyVault(storage.db, storage.masterKey);
  const llm = createLlmClient(env);
  const appId = interaction.application_id || env.DISCORD_APP_ID;

  if (customId.startsWith("cfg:modal:")) {
    const rest = customId.slice("cfg:modal:".length);
    const sep = rest.indexOf(":");
    const code = sep > 0 ? rest.slice(0, sep) : "";
    const presetId = sep > 0 ? rest.slice(sep + 1) : "custom";
    const requested = scopeFlagToRequested(code);
    if (!requested) {
      return jsonMsg({ content: "Invalid configuration scope." }, true);
    }
    const scope = resolveConfigScope(interaction, requested, { requireAdminForGuild: true });
    if (!scope.ok) {
      return jsonMsg({ content: scopeErrorText(scope.reason) }, true);
    }

    const preset = getPreset(presetId);
    const rawApiKey = getModalFieldValue(interaction, "api_key");
    const rawEndpoint = getModalFieldValue(interaction, "endpoint");
    const rawModel = getModalFieldValue(interaction, "model");

    ctx.waitUntil(
      (async () => {
        try {
          const smoke = await llm.verifyCredentials({
            baseUrl: rawEndpoint,
            apiKey: rawApiKey,
            model: rawModel,
          });
          const status = await vault.setConfig(scope.scopeId, {
            providerId: preset.id,
            providerName: preset.name,
            baseUrl: smoke.normalizedBaseUrl,
            model: rawModel,
            apiKey: rawApiKey,
          });
          await store.clearScopeCache(scope.scopeId);
          await patchOriginalMessage(appId, interaction.token, {
            content:
              `Verification passed (\`${smoke.latencyMs}ms\`)\n` +
              `- Scope: **${scope.label}**\n` +
              `- Provider: **${status.providerName}**\n` +
              `- Endpoint: \`${status.endpointHost}\`\n` +
              `- Model: \`${status.model}\`\n` +
              `- Storage: \`${status.storageMode}\` (Write-Only)\n\n` +
              "Ready to use `/repost url:<link> translate:True` (default target: **English**). " +
              "Run `/language` to change the default target language.",
          });
        } catch (err) {
          const errMsg = formatSafeError(err, [rawApiKey, storage.masterKey]);
          await patchOriginalMessage(appId, interaction.token, {
            content:
              "API key verification failed. Existing configuration (if any) remains unchanged.\n" +
              `- Reason: ${errMsg}\n` +
              "- Check your API Key, Endpoint URL (`https://`), Model ID, or quota and retry `/config`.",
          });
        }
      })(),
    );

    return jsonMsg(
      {
        content: `Verifying connection to **${preset.name}** (\`${rawModel}\`) for **${scope.label}**...`,
      },
      true,
    );
  }

  if (customId.startsWith("mdl:modal:")) {
    const code = customId.slice("mdl:modal:".length);
    const requested = scopeFlagToRequested(code);
    if (!requested) {
      return jsonMsg({ content: "Invalid model scope." }, true);
    }
    const scope = resolveConfigScope(interaction, requested, { requireAdminForGuild: true });
    if (!scope.ok) {
      return jsonMsg({ content: scopeErrorText(scope.reason) }, true);
    }
    const status = await vault.getPublicStatus(scope.scopeId);
    if (!status.configured) {
      return jsonMsg(
        { content: `No AI configuration saved for **${scope.label}**. Run \`/config\` first.` },
        true,
      );
    }

    const newModel = getModalFieldValue(interaction, "model_id");
    ctx.waitUntil(
      (async () => {
        const outcome = await verifyAndSwitchModel({
          scopeId: scope.scopeId,
          scopeLabel: scope.label,
          newModel,
          vault,
          llm,
          store,
        });
        await patchOriginalMessage(appId, interaction.token, { content: outcome.message });
      })(),
    );

    return jsonMsg(
      {
        content: `Testing model \`${newModel}\` on **${status.providerName}** (${scope.label})...`,
      },
      true,
    );
  }

  return jsonMsg({ content: "Unknown modal submission." }, true);
}

export function getLanguageChoicesSummary(): string {
  return LANGUAGE_LIST.map((l) => l.code).join(", ");
}
