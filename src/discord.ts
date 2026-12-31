/** Discord Ed25519 verification, Components V2 payload builder, and Webhook REST helpers. */

import { cleanUrl, isSafePublicUrl } from "./http.js";
import type { PreparedMedia, UploadedFile } from "./media.js";
import type { PlatformProvider, PostData } from "./types.js";

export const DISCORD_API_BASE = "https://discord.com/api/v10";

// Discord message flags
export const MESSAGE_FLAG_EPHEMERAL = 1 << 6; // 64
export const MESSAGE_FLAG_IS_COMPONENTS_V2 = 1 << 15; // 32768

// Discord permission bits
export const PERMISSION_ADMINISTRATOR = 1n << 3n; // 8n
export const PERMISSION_MANAGE_GUILD = 1n << 5n; // 32n
export const PERMISSION_MANAGE_MESSAGES = 1n << 13n; // 8192n

// Discord interaction types
export const INTERACTION_PING = 1;
export const INTERACTION_APPLICATION_COMMAND = 2;
export const INTERACTION_MESSAGE_COMPONENT = 3;
export const INTERACTION_MODAL_SUBMIT = 5;

// Discord interaction response types
export const RESPONSE_PONG = 1;
export const RESPONSE_CHANNEL_MESSAGE = 4;
export const RESPONSE_DEFERRED_CHANNEL_MESSAGE = 5;
export const RESPONSE_DEFERRED_UPDATE_MESSAGE = 6;
export const RESPONSE_UPDATE_MESSAGE = 7;
export const RESPONSE_MODAL = 9;

// Discord Components V2 types
export const COMPONENT_ACTION_ROW = 1;
export const COMPONENT_BUTTON = 2;
export const COMPONENT_SECTION = 9;
export const COMPONENT_TEXT_DISPLAY = 10;
export const COMPONENT_THUMBNAIL = 11;
export const COMPONENT_MEDIA_GALLERY = 12;
export const COMPONENT_SEPARATOR = 14;
export const COMPONENT_CONTAINER = 17;

// Button styles
export const BUTTON_SECONDARY = 2;
export const BUTTON_LINK = 5;

export const MAX_TOTAL_TEXT_CHARS = 3900;
export const MAX_BUTTON_URL_CHARS = 512;
export const MAX_COMPONENTS = 40;
export const DELETE_CUSTOM_ID_PREFIX = "repost:delete:";

export interface DiscordInteraction {
  id: string;
  application_id: string;
  type: number;
  token: string;
  channel_id?: string;
  channel?: { id?: string; parent_id?: string };
  guild_id?: string;
  member?: {
    user?: { id: string; username?: string };
    permissions?: string;
  };
  user?: { id: string; username?: string };
  message?: { id: string; flags?: number };
  data?: {
    id?: string;
    name?: string;
    type?: number;
    custom_id?: string;
    target_id?: string;
    values?: string[];
    options?: Array<{ name: string; type: number; value?: string | boolean | number }>;
    components?: Array<{
      type: number;
      components?: Array<{ type: number; custom_id?: string; value?: string }>;
    }>;
    resolved?: {
      messages?: Record<string, { id: string; content?: string }>;
    };
  };
}

export interface ComponentsV2Payload {
  flags: number;
  components: Record<string, unknown>[];
  allowed_mentions: { parse: never[] };
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Verify Discord Ed25519 request signature natively via Web Crypto API. */
export async function verifyDiscordSignature(
  rawBody: string,
  signatureHex: string | null,
  timestamp: string | null,
  publicKeyHex: string,
): Promise<boolean> {
  if (!signatureHex || !timestamp || !publicKeyHex) return false;
  const sigBytes = hexToBytes(signatureHex);
  const keyBytes = hexToBytes(publicKeyHex);
  if (!sigBytes || !keyBytes || sigBytes.byteLength !== 64 || keyBytes.byteLength !== 32) {
    return false;
  }

  try {
    const encoder = new TextEncoder();
    const message = encoder.encode(timestamp + rawBody);
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      cryptoKey,
      sigBytes,
      message,
    );
  } catch {
    return false;
  }
}

export function sanitizeText(text: string): string {
  return text.replace(/@(everyone|here)/gi, "@\u200b$1");
}

export function escapeMdLabel(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return sanitizeText(flat).replace(/([[\]\\*_`~|])/g, "\\$1");
}

export function safeMdUrl(url: string | undefined): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function mdLink(label: string, url: string | undefined): string {
  const safeLabel = escapeMdLabel(label);
  const safeUrl = safeMdUrl(url);
  return safeUrl ? `[${safeLabel}](${safeUrl})` : safeLabel;
}

export function truncate(text: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (text.length <= maxLen) return text;
  const suffix = "... (read more)";
  if (maxLen <= suffix.length + 4) {
    return text.slice(0, Math.max(0, maxLen - 3)) + "...";
  }
  return text.slice(0, maxLen - suffix.length).trimEnd() + suffix;
}

export function formatCount(n: number | undefined): string | null {
  if (n === undefined || !Number.isFinite(n)) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.floor(n));
}

function metric(n: number | undefined, singular: string, plural: string): string | null {
  const formatted = formatCount(n);
  if (formatted === null) return null;
  return `${formatted} ${n === 1 ? singular : plural}`;
}

export function formatStatsLine(post: PostData): string | null {
  const isFb = post.platform === "facebook";
  const parts = [
    metric(post.stats.reactions, isFb ? "reaction" : "like", isFb ? "reactions" : "likes"),
    metric(post.stats.comments, isFb ? "comment" : "reply", isFb ? "comments" : "replies"),
    metric(post.stats.shares, isFb ? "share" : "repost", isFb ? "shares" : "reposts"),
    metric(post.stats.views, "view", "views"),
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function quoteBlock(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

function pickButtonUrl(post: PostData): string | null {
  for (const candidate of [post.permalinkUrl, post.finalUrl, post.sourceUrl]) {
    if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
    const cleaned = cleanUrl(candidate);
    if (cleaned.length <= MAX_BUTTON_URL_CHARS && isSafePublicUrl(cleaned)) {
      return cleaned;
    }
  }
  return null;
}

export function countComponents(comps: unknown[]): number {
  let total = 0;
  for (const raw of comps) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    total += 1;
    if (Array.isArray(c.components)) total += countComponents(c.components);
    if (c.accessory && typeof c.accessory === "object") total += 1;
  }
  return total;
}

export function sumTextDisplayChars(comps: unknown[]): number {
  let total = 0;
  for (const raw of comps) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    if (c.type === COMPONENT_TEXT_DISPLAY && typeof c.content === "string") {
      total += c.content.length;
    }
    if (Array.isArray(c.components)) total += sumTextDisplayChars(c.components);
  }
  return total;
}

function splitLeadBodyForSection(bodyText: string): { lead: string; rest: string } | null {
  const minPos = 80;
  const maxPos = 520;
  const idealPos = 280;
  const windowText = bodyText.slice(0, Math.min(bodyText.length, maxPos + 1));

  const pickClosest = (candidates: number[]): number | null => {
    const valid = candidates.filter((idx) => idx >= minPos && idx <= maxPos);
    if (valid.length === 0) return null;
    return valid.reduce((best, cur) =>
      Math.abs(cur - idealPos) < Math.abs(best - idealPos) ? cur : best,
    );
  };

  const makeSplit = (idx: number): { lead: string; rest: string } | null => {
    const lead = bodyText.slice(0, idx).trimEnd();
    const rest = bodyText.slice(idx).trimStart();
    if (!lead || rest.length < 60) return null;
    return { lead, rest };
  };

  // 1) Prefer paragraph break, 2) single newline, 3) sentence boundary.
  const paraBreaks: number[] = [];
  let pos = windowText.indexOf("\n\n", minPos);
  while (pos !== -1 && pos <= maxPos) {
    paraBreaks.push(pos);
    pos = windowText.indexOf("\n\n", pos + 2);
  }
  const bestPara = pickClosest(paraBreaks);
  if (bestPara !== null) {
    const split = makeSplit(bestPara);
    if (split) return split;
  }

  const lineBreaks: number[] = [];
  pos = windowText.indexOf("\n", minPos);
  while (pos !== -1 && pos <= maxPos) {
    lineBreaks.push(pos);
    pos = windowText.indexOf("\n", pos + 1);
  }
  const bestLine = pickClosest(lineBreaks);
  if (bestLine !== null) {
    const split = makeSplit(bestLine);
    if (split) return split;
  }

  const sentenceBreaks: number[] = [];
  const sentenceRe = /[.!?。！？](?:\s+|$)/g;
  let match: RegExpExecArray | null;
  while ((match = sentenceRe.exec(windowText)) !== null) {
    const endIdx = match.index + match[0].length;
    if (endIdx >= 140 && endIdx <= 480) {
      sentenceBreaks.push(endIdx);
    }
  }
  const bestSentence = pickClosest(sentenceBreaks);
  if (bestSentence !== null) {
    const split = makeSplit(bestSentence);
    if (split) return split;
  }

  return null;
}

export function buildPostPayload(
  post: PostData,
  media: PreparedMedia,
  options: {
    requesterId: string;
    spoiler: boolean;
    provider?: PlatformProvider;
    translationBadge?: string;
  },
): ComponentsV2Payload {
  const effectiveSpoiler = options.spoiler || Boolean(post.isNsfw);
  const label = options.provider?.label ?? post.platform;
  const accentColor = options.provider?.color ?? 0x5865f2;

  const safeAuthorName = truncate(
    (post.authorName || "Unknown author").replace(/\s+/g, " ").trim(),
    80,
  );
  const authorMd = mdLink(safeAuthorName, post.authorUrl);
  let extra = "";
  if (post.authorHandle) {
    extra = ` \`${post.authorHandle.replace(/`/g, "").trim()}\``;
  } else if (post.groupName) {
    extra = ` in **${mdLink(truncate(post.groupName, 60), post.groupUrl)}**`;
  }
  const headerText = truncate(`**${authorMd}**${extra}`, 240);

  const noteParts: string[] = [];
  if (media.overflowNote) noteParts.push(media.overflowNote);
  if (media.videoNotice) noteParts.push(media.videoNotice);
  if (post.notice) noteParts.push(`-# ${sanitizeText(post.notice)}`);
  const noticeBlock = noteParts.length > 0 ? truncate(noteParts.join("\n"), 300) : null;

  const statsLine = formatStatsLine(post);
  const footerMetaParts = [label];
  if (options.translationBadge) footerMetaParts.push(sanitizeText(options.translationBadge));
  if (post.isNsfw) footerMetaParts.push("Sensitive");
  if (post.createdAtUnix) footerMetaParts.push(`<t:${post.createdAtUnix}:R>`);
  const footerLines: string[] = [];
  if (statsLine) footerLines.push(`-# ${statsLine}`);
  footerLines.push(`-# ${footerMetaParts.join(" · ")}`);
  const footerBlock = truncate(footerLines.join("\n"), 300);

  let extBlock: string | null = null;
  if (post.externalLink) {
    const title = truncate(post.externalLink.title || post.externalLink.url, 180);
    extBlock = `**${mdLink(title, post.externalLink.url)}**`;
    if (post.externalLink.source) {
      extBlock += `\n-# ${escapeMdLabel(post.externalLink.source)}`;
    }
  }

  const fixedOverhead =
    headerText.length +
    (noticeBlock?.length ?? 0) +
    footerBlock.length +
    (extBlock?.length ?? 0);
  let remaining = Math.max(0, MAX_TOTAL_TEXT_CHARS - fixedOverhead);

  const hasCommunityNote = Boolean(post.communityNote && post.communityNote.trim());
  const hasQuote = Boolean(post.sharedPost && (post.sharedPost.text || post.sharedPost.authorName));
  const noteReserve = hasCommunityNote ? Math.min(500, Math.floor(remaining / 4)) : 0;
  const quoteReserve = hasQuote ? Math.min(850, Math.floor(remaining / 3)) : 0;

  let bodyText: string | null = null;
  if (post.text && remaining > 20) {
    const bodyBudget = Math.max(0, remaining - quoteReserve - noteReserve);
    const trimmed = truncate(sanitizeText(post.text), bodyBudget);
    if (trimmed) {
      bodyText = trimmed;
      remaining -= trimmed.length;
    }
  }

  const children: Record<string, unknown>[] = [];

  // 1) Author header (+ body paired beside top-right avatar thumbnail for clean Embedded-style layout)
  if (media.avatarUrl) {
    if (bodyText && bodyText.length <= 1500) {
      children.push({
        type: COMPONENT_SECTION,
        components: [
          { type: COMPONENT_TEXT_DISPLAY, content: headerText },
          { type: COMPONENT_TEXT_DISPLAY, content: bodyText },
        ],
        accessory: {
          type: COMPONENT_THUMBNAIL,
          media: { url: media.avatarUrl },
        },
      });
    } else {
      const leadSplit = bodyText ? splitLeadBodyForSection(bodyText) : null;
      if (leadSplit) {
        children.push({
          type: COMPONENT_SECTION,
          components: [
            { type: COMPONENT_TEXT_DISPLAY, content: headerText },
            { type: COMPONENT_TEXT_DISPLAY, content: leadSplit.lead },
          ],
          accessory: {
            type: COMPONENT_THUMBNAIL,
            media: { url: media.avatarUrl },
          },
        });
        children.push({ type: COMPONENT_TEXT_DISPLAY, content: leadSplit.rest });
      } else {
        children.push({
          type: COMPONENT_SECTION,
          components: [{ type: COMPONENT_TEXT_DISPLAY, content: headerText }],
          accessory: {
            type: COMPONENT_THUMBNAIL,
            media: { url: media.avatarUrl },
          },
        });
        if (bodyText) {
          children.push({ type: COMPONENT_TEXT_DISPLAY, content: bodyText });
        }
      }
    }
  } else {
    children.push({ type: COMPONENT_TEXT_DISPLAY, content: headerText });
    if (bodyText) {
      children.push({ type: COMPONENT_TEXT_DISPLAY, content: bodyText });
    }
  }

  // 3) Community Note / Readers added context
  if (hasCommunityNote && post.communityNote && remaining > 40) {
    const prefix = "-# **Community Note**\n";
    const noteBody = truncate(sanitizeText(post.communityNote.trim()), Math.max(40, remaining - prefix.length - 10));
    const block = truncate(prefix + quoteBlock(noteBody), remaining);
    remaining -= block.length;
    children.push({ type: COMPONENT_SEPARATOR, divider: true, spacing: 1 });
    children.push({ type: COMPONENT_TEXT_DISPLAY, content: block });
  }

  // 4) External link card
  if (extBlock) {
    children.push({ type: COMPONENT_TEXT_DISPLAY, content: extBlock });
  }

  // 5) Quoted / shared post
  if (hasQuote && post.sharedPost && remaining > 40) {
    const sp = post.sharedPost;
    let spAuthor = escapeMdLabel(sp.authorName || "Original post");
    if (sp.authorHandle) {
      spAuthor = `${spAuthor} (${sp.authorHandle.replace(/`/g, "").trim()})`;
    }
    let spHeader = `-# Reposted from **${spAuthor}**`;
    if (sp.createdAtUnix) spHeader += ` · <t:${sp.createdAtUnix}:R>`;

    let quoteText = spHeader;
    if (sp.text && remaining > spHeader.length + 20) {
      const spBody = truncate(sanitizeText(sp.text), Math.max(40, remaining - spHeader.length - 20));
      quoteText = truncate(`${spHeader}\n${quoteBlock(spBody)}`, remaining);
    } else {
      quoteText = truncate(spHeader, remaining);
    }
    remaining -= quoteText.length;
    children.push({ type: COMPONENT_SEPARATOR, divider: true, spacing: 1 });
    children.push({ type: COMPONENT_TEXT_DISPLAY, content: quoteText });
  }

  // 6) Unified MediaGallery (up to 10 images + videos)
  if (media.gallery.length > 0) {
    children.push({
      type: COMPONENT_MEDIA_GALLERY,
      items: media.gallery.slice(0, 10).map((item) => ({
        media: { url: item.mediaUrl },
        ...(item.alt ? { description: item.alt.slice(0, 1024) } : {}),
        ...(item.spoiler || effectiveSpoiler ? { spoiler: true } : {}),
      })),
    });
  }

  if (noticeBlock) {
    children.push({ type: COMPONENT_TEXT_DISPLAY, content: noticeBlock });
  }

  // 7) Compact stats + platform/relative timestamp footer and Action buttons
  children.push({ type: COMPONENT_SEPARATOR, divider: true, spacing: 1 });
  children.push({ type: COMPONENT_TEXT_DISPLAY, content: footerBlock });

  const buttons: Record<string, unknown>[] = [];
  const origUrl = pickButtonUrl(post);
  if (origUrl) {
    buttons.push({
      type: COMPONENT_BUTTON,
      style: BUTTON_LINK,
      label: "View original",
      url: origUrl,
    });
  }
  for (const link of media.hdVideoLinks) {
    if (buttons.length >= 4) break;
    if (link.url.length <= MAX_BUTTON_URL_CHARS && isSafePublicUrl(link.url)) {
      buttons.push({
        type: COMPONENT_BUTTON,
        style: BUTTON_LINK,
        label: link.label.slice(0, 80),
        url: link.url,
      });
    }
  }
  buttons.push({
    type: COMPONENT_BUTTON,
    style: BUTTON_SECONDARY,
    label: "Delete",
    custom_id: `${DELETE_CUSTOM_ID_PREFIX}${options.requesterId}`,
  });

  children.push({
    type: COMPONENT_ACTION_ROW,
    components: buttons,
  });

  const container: Record<string, unknown> = {
    type: COMPONENT_CONTAINER,
    accent_color: accentColor,
    ...(effectiveSpoiler ? { spoiler: true } : {}),
    components: children,
  };

  return {
    flags: MESSAGE_FLAG_IS_COMPONENTS_V2,
    components: [container],
    allowed_mentions: { parse: [] },
  };
}

function extractYouTubeTimestamp(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const t = parsed.searchParams.get("t") ?? parsed.searchParams.get("start");
    if (t && /^[0-9hms]+$/i.test(t)) return t;
  } catch {
    // Ignore malformed URLs
  }
  return null;
}

/** Build a standard (non-V2) message payload so Discord natively embeds YouTube's interactive player. */
export function buildNativeYouTubePayload(
  post: PostData,
  options: {
    requesterId: string;
    spoiler: boolean;
    translated?: boolean;
    translationBadge?: string;
  },
): Record<string, unknown> {
  const ts = extractYouTubeTimestamp(post.sourceUrl);
  const watchUrl = post.postId
    ? `https://www.youtube.com/watch?v=${post.postId}${ts ? `&t=${encodeURIComponent(ts)}` : ""}`
    : (post.permalinkUrl ?? post.finalUrl ?? post.sourceUrl);
  const urlLine = options.spoiler ? `||${watchUrl}||` : watchUrl;

  const lines: string[] = [];
  if (options.translated && post.text) {
    lines.push(truncate(sanitizeText(post.text), 1600));
    if (options.translationBadge) {
      lines.push(`-# ${sanitizeText(options.translationBadge)}`);
    }
  }
  lines.push(urlLine);

  return {
    content: lines.join("\n"),
    components: [
      {
        type: COMPONENT_ACTION_ROW,
        components: [
          {
            type: COMPONENT_BUTTON,
            style: BUTTON_SECONDARY,
            label: "Delete",
            custom_id: `${DELETE_CUSTOM_ID_PREFIX}${options.requesterId}`,
          },
        ],
      },
    ],
    allowed_mentions: { parse: [] },
  };
}

/** Replace attachment:// URLs with signed proxy fallback URLs if Discord rejects with 413. */
export function rewriteAttachmentsToProxy(
  payload: ComponentsV2Payload,
  proxyFallbacks: Record<string, string>,
): ComponentsV2Payload {
  const replaceUrl = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(replaceUrl);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === "url" && typeof v === "string" && proxyFallbacks[v]) {
        out[k] = proxyFallbacks[v];
      } else {
        out[k] = replaceUrl(v);
      }
    }
    return out;
  };
  return replaceUrl(payload) as ComponentsV2Payload;
}

function collectAttachmentUrls(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectAttachmentUrls(item, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === "url" && typeof v === "string" && v.startsWith("attachment://")) {
      out.add(v);
    } else {
      collectAttachmentUrls(v, out);
    }
  }
}

export async function editOriginalInteraction(
  appId: string,
  token: string,
  payload: ComponentsV2Payload,
  files: UploadedFile[],
  proxyFallbacks: Record<string, string> = {},
): Promise<Response> {
  const endpoint = `${DISCORD_API_BASE}/webhooks/${appId}/${token}/messages/@original?with_components=true`;

  if (files.length === 0) {
    return await fetch(endpoint, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }

  const form = new FormData();
  form.append("payload_json", JSON.stringify(payload));
  files.forEach((file, idx) => {
    const buffer = file.data.buffer.slice(
      file.data.byteOffset,
      file.data.byteOffset + file.data.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([buffer], { type: file.contentType });
    form.append(`files[${idx}]`, blob, file.name);
  });

  const resp = await fetch(endpoint, {
    method: "PATCH",
    body: form,
  });

  if (resp.status === 413 && Object.keys(proxyFallbacks).length > 0) {
    const referenced = new Set<string>();
    collectAttachmentUrls(payload, referenced);
    const allRewritable =
      referenced.size > 0 && [...referenced].every((url) => Boolean(proxyFallbacks[url]));
    if (allRewritable) {
      const fallbackPayload = rewriteAttachmentsToProxy(payload, proxyFallbacks);
      return await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fallbackPayload),
      });
    }
  }

  return resp;
}

export async function patchOriginalMessage(
  appId: string,
  token: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return await fetch(`${DISCORD_API_BASE}/webhooks/${appId}/${token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...body,
      allowed_mentions: { parse: [] },
    }),
  });
}

export async function sendEphemeralErrorAfterDefer(
  appId: string,
  token: string,
  message: string,
): Promise<void> {
  await fetch(`${DISCORD_API_BASE}/webhooks/${appId}/${token}/messages/@original`, {
    method: "DELETE",
  }).catch(() => {});

  await fetch(`${DISCORD_API_BASE}/webhooks/${appId}/${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: message.slice(0, 1900),
      flags: MESSAGE_FLAG_EPHEMERAL,
      allowed_mentions: { parse: [] },
    }),
  }).catch(() => {});
}

export async function deleteComponentMessage(
  appId: string,
  token: string,
  messageId: string,
): Promise<void> {
  await fetch(`${DISCORD_API_BASE}/webhooks/${appId}/${token}/messages/${messageId}`, {
    method: "DELETE",
  }).catch(() => {});
}

export function canUserDeletePost(interaction: DiscordInteraction, ownerId: string): boolean {
  const callerId = interaction.member?.user?.id ?? interaction.user?.id ?? "";
  if (!callerId) return false;
  if (ownerId && callerId === ownerId) return true;
  const permsRaw = interaction.member?.permissions;
  if (permsRaw && /^\d+$/.test(permsRaw)) {
    const perms = BigInt(permsRaw);
    if ((perms & PERMISSION_MANAGE_MESSAGES) === PERMISSION_MANAGE_MESSAGES) {
      return true;
    }
  }
  return false;
}
