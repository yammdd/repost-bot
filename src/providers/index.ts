/** Provider registry, URL routing, Context Menu extractor, and short isolate TTL cache. */

import { cleanUrl, isSafePublicUrl } from "../http.js";
import type { FetchContext, MatchedLink, PlatformProvider, PostData } from "../types.js";
import { blueskyProvider } from "./bluesky.js";
import { facebookProvider } from "./facebook.js";
import { instagramProvider } from "./instagram.js";
import { pixivProvider } from "./pixiv.js";
import { redditProvider } from "./reddit.js";
import { threadsProvider } from "./threads.js";
import { tiktokProvider } from "./tiktok.js";
import { tumblrProvider } from "./tumblr.js";
import { twitchProvider } from "./twitch.js";
import { twitterProvider } from "./twitter.js";
import { youtubeProvider } from "./youtube.js";

export const PROVIDERS: readonly PlatformProvider[] = [
  twitterProvider,
  tiktokProvider,
  instagramProvider,
  facebookProvider,
  threadsProvider,
  redditProvider,
  blueskyProvider,
  pixivProvider,
  twitchProvider,
  tumblrProvider,
  youtubeProvider,
];

const PROVIDERS_BY_NAME = new Map<string, PlatformProvider>(
  PROVIDERS.map((p) => [p.name, p]),
);

const URL_IN_TEXT_RE = /(?<spoiler>\|\|\s*)?(?:<)?(?<url>https?:\/\/[^\s<>|]+)(?:>)?(?:\s*\|\|)?/gi;

export function getProvider(name: string): PlatformProvider | undefined {
  return PROVIDERS_BY_NAME.get(name);
}

export function matchProvider(url: string): PlatformProvider | undefined {
  return PROVIDERS.find((p) => p.canHandle(url));
}

export function resolveLink(
  raw: string,
  spoiler = false,
): { link: MatchedLink | null; reason: "invalid_url" | "unsupported" | null } {
  let text = raw.trim();
  let effectiveSpoiler = spoiler;

  if (text.startsWith("||") && text.endsWith("||") && text.length > 4) {
    text = text.slice(2, -2).trim();
    effectiveSpoiler = true;
  }
  if (text.startsWith("<") && text.endsWith(">") && text.length > 2) {
    text = text.slice(1, -1).trim();
  }

  if (!text || /\s/.test(text) || !/^https?:\/\//i.test(text) || !isSafePublicUrl(text)) {
    return { link: null, reason: "invalid_url" };
  }

  const provider = matchProvider(text);
  if (!provider) {
    return { link: null, reason: "unsupported" };
  }

  return {
    link: { provider: provider.name, url: text, spoiler: effectiveSpoiler },
    reason: null,
  };
}

/** Extract the first supported social link from arbitrary message text (for Context Menu Repost). */
export function extractFirstSupportedLink(content: string): MatchedLink | null {
  if (!content) return null;
  URL_IN_TEXT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_IN_TEXT_RE.exec(content)) !== null) {
    let candidate = match.groups?.url ?? "";
    // Trim common trailing sentence punctuation
    candidate = candidate.replace(/[.,;:!?)]+$/, "");
    const wrappedSpoiler = Boolean(match.groups?.spoiler && match[0].trimEnd().endsWith("||"));
    const { link } = resolveLink(candidate, wrappedSpoiler);
    if (link) return link;
  }
  return null;
}

const CACHE_TTL_MS = 120_000;
const CACHE_MAX_ENTRIES = 64;
const isolateCache = new Map<string, { expiresAt: number; value: PostData }>();

export function clearPostCache(): void {
  isolateCache.clear();
}

export async function fetchPost(link: MatchedLink, ctx: FetchContext): Promise<PostData> {
  const provider = PROVIDERS_BY_NAME.get(link.provider);
  if (!provider) {
    throw new Error(`Unknown provider: ${link.provider}`);
  }

  const cacheKey = `${provider.name}:${ctx.quality}:${cleanUrl(link.url)}`;
  const now = Date.now();
  const cached = isolateCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const post = await provider.fetch(link.url, ctx);
  isolateCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, value: post });
  while (isolateCache.size > CACHE_MAX_ENTRIES) {
    const oldest = isolateCache.keys().next().value;
    if (oldest === undefined) break;
    isolateCache.delete(oldest);
  }
  return post;
}

export function formatSupportedPlatformsMessage(): string {
  const lines = [
    "**Supported Platforms (11)**",
    ...PROVIDERS.map(
      (p) => `- **${p.label}** (${p.domainsSummary})${p.supportsVideo ? " - images & video" : " - original images"}`,
    ),
    "",
    "**Usage**",
    "- `/repost url:<link> [spoiler] [quality:best|compact] [translate:True] [target_lang]`",
    "- Tip: Wrap a link in `||...||` to mark the card as a spoiler.",
    "",
    "**Optional AI Translation (BYOK)**",
    "- `/config [scope]` - Save your OpenAI-compatible API key privately (encrypted in D1)",
    "- `/model [model_id] [scope]` - Switch active model without re-entering your API key",
    "- `/language language:<lang> [scope]` - Set default target language (default: **English**)",
    "- `/status [scope]` - Check configuration status (never displays keys or endpoint URLs)",
    "- `/reset_config [scope]` - Delete saved credentials and cached translations",
  ];
  return lines.join("\n");
}
