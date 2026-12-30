/** Cloudflare Workers entrypoint: Discord HTTP Interactions + HMAC-signed /m/* media proxy. */

import {
  buildPostPayload,
  canUserDeletePost,
  DELETE_CUSTOM_ID_PREFIX,
  deleteComponentMessage,
  editOriginalInteraction,
  INTERACTION_APPLICATION_COMMAND,
  INTERACTION_MESSAGE_COMPONENT,
  INTERACTION_PING,
  MESSAGE_FLAG_EPHEMERAL,
  RESPONSE_CHANNEL_MESSAGE,
  RESPONSE_DEFERRED_CHANNEL_MESSAGE,
  RESPONSE_DEFERRED_UPDATE_MESSAGE,
  RESPONSE_PONG,
  sendEphemeralErrorAfterDefer,
  verifyDiscordSignature,
  type DiscordInteraction,
} from "./discord.js";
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
import { CrawlError, type Env, type MatchedLink, type QualityMode } from "./types.js";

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

async function processRepost(
  interaction: DiscordInteraction,
  link: MatchedLink,
  quality: QualityMode,
  env: Env,
  origin: string,
): Promise<void> {
  const appId = interaction.application_id || env.DISCORD_APP_ID;
  const token = interaction.token;
  const requesterId = interaction.member?.user?.id ?? interaction.user?.id ?? "0";

  try {
    const ctx = { env, quality, origin };
    const post = await fetchPost(link, ctx);

    if (
      !post.text &&
      post.images.length === 0 &&
      post.videos.length === 0 &&
      !post.sharedPost &&
      !post.externalLink
    ) {
      await sendEphemeralErrorAfterDefer(
        appId,
        token,
        "No text, image, or video content could be extracted from that post.",
      );
      return;
    }

    const media = await preparePostMedia(post, ctx, { spoiler: link.spoiler });
    const payload = buildPostPayload(post, media, {
      requesterId,
      spoiler: link.spoiler,
      provider: getProvider(post.platform),
    });

    const resp = await editOriginalInteraction(
      appId,
      token,
      payload,
      media.files,
      media.proxyFallbacks,
    );
    if (!resp.ok) {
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

function handleCommand(
  interaction: DiscordInteraction,
  env: Env,
  origin: string,
  ctx: ExecutionContext,
): Response {
  const data = interaction.data;
  if (!data?.name) return ephemeralResponse("Invalid command payload.");

  if (data.name === "supported") {
    return ephemeralResponse(formatSupportedPlatformsMessage());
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
    ctx.waitUntil(processRepost(interaction, link, "best", env, origin));
    return Response.json({ type: RESPONSE_DEFERRED_CHANNEL_MESSAGE });
  }

  // Slash command: /repost
  if (data.name === "repost") {
    const opts = data.options ?? [];
    const rawUrl = String(opts.find((o) => o.name === "url")?.value ?? "");
    const spoiler = Boolean(opts.find((o) => o.name === "spoiler")?.value ?? false);
    const qualityRaw = String(opts.find((o) => o.name === "quality")?.value ?? "best");
    const quality: QualityMode = qualityRaw === "compact" ? "compact" : "best";

    const { link, reason } = resolveLink(rawUrl, spoiler);
    if (!link) {
      return ephemeralResponse(
        ERROR_MESSAGES[reason ?? "invalid_url"] ?? "Provide a valid public post URL.",
      );
    }

    ctx.waitUntil(processRepost(interaction, link, quality, env, origin));
    return Response.json({ type: RESPONSE_DEFERRED_CHANNEL_MESSAGE });
  }

  return ephemeralResponse("Unknown command.");
}

function handleComponent(
  interaction: DiscordInteraction,
  env: Env,
  ctx: ExecutionContext,
): Response {
  const customId = interaction.data?.custom_id ?? "";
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
        return handleCommand(interaction, env, reqUrl.origin, ctx);
      }
      if (interaction.type === INTERACTION_MESSAGE_COMPONENT) {
        return handleComponent(interaction, env, ctx);
      }

      return ephemeralResponse("Unsupported interaction type.");
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
