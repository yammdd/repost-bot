/** X / Twitter extractor via FxTwitter JSON API (VxTwitter fallback) with 1080p MP4 & ?name=orig. */

import { API_HEADERS, cleanUrl, safeFetch } from "../http.js";
import {
  CrawlError,
  type FetchContext,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
  type QualityMode,
} from "../types.js";

const TWITTER_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "fxtwitter.com",
  "vxtwitter.com",
  "fixupx.com",
]);

const STATUS_RE = /^\/(?<user>[A-Za-z0-9_]+)\/status(?:es)?\/(?<id>\d+)/i;

export function canHandleTwitter(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!TWITTER_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return STATUS_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function upgradeTwitterImageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() === "pbs.twimg.com" && parsed.pathname.includes("/media/")) {
      parsed.searchParams.set("name", "orig");
      return parsed.toString();
    }
  } catch {
    // Keep original URL
  }
  return url;
}

interface FxVariant {
  content_type?: string;
  bitrate?: number;
  url?: string;
}

function parseVariantHeight(url: string): number {
  const m = /\/(\d{2,4})x(\d{2,4})\//.exec(url);
  if (!m) return 0;
  return Number(m[2]) || 0;
}

export function selectBestTwitterVideoVariant(
  variants: FxVariant[] | undefined,
  fallbackUrl: string,
  quality: QualityMode,
): { url: string; bitrate?: number; height?: number } {
  const mp4s = (variants ?? []).filter(
    (v): v is FxVariant & { url: string } =>
      typeof v?.url === "string" &&
      v.url.startsWith("http") &&
      (v.content_type ?? "").toLowerCase() === "video/mp4",
  );
  if (mp4s.length === 0) {
    return { url: fallbackUrl };
  }

  const enriched = mp4s.map((v) => ({
    url: v.url,
    bitrate: typeof v.bitrate === "number" ? v.bitrate : 0,
    height: parseVariantHeight(v.url),
  }));

  if (quality === "compact") {
    const capped = enriched
      .filter((v) => v.height === 0 || v.height <= 720)
      .sort((a, b) => b.bitrate - a.bitrate);
    if (capped.length > 0) return capped[0];
  }

  // Best mode: prefer <=1080p highest bitrate, or highest overall if >1080p only
  const hd1080 = enriched
    .filter((v) => v.height === 0 || v.height <= 1080)
    .sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
  if (hd1080.length > 0) {
    const chosen = hd1080[0];
    return {
      url: chosen.url,
      bitrate: chosen.bitrate || undefined,
      height: chosen.height || undefined,
    };
  }
  enriched.sort((a, b) => b.bitrate - a.bitrate);
  return {
    url: enriched[0].url,
    bitrate: enriched[0].bitrate || undefined,
    height: enriched[0].height || undefined,
  };
}

export function parseFxTwitterTweet(
  tweet: Record<string, unknown>,
  sourceUrl: string,
  quality: QualityMode,
  depth = 0,
): PostData {
  const author = (tweet.author ?? {}) as Record<string, unknown>;
  const handle = typeof author.screen_name === "string" ? author.screen_name : undefined;
  const authorUrl =
    (typeof author.url === "string" ? author.url : undefined) ??
    (handle ? `https://x.com/${handle}` : undefined);
  let avatar = typeof author.avatar_url === "string" ? author.avatar_url : undefined;
  if (avatar) avatar = avatar.replace("_normal.", "_400x400.");

  let text = typeof tweet.text === "string" ? tweet.text : "";
  const article = tweet.article as Record<string, unknown> | undefined;
  if (article && typeof article === "object") {
    const title = typeof article.title === "string" ? article.title : "";
    const preview = typeof article.preview_text === "string" ? article.preview_text : "";
    if (title) {
      text = text ? `**${title}**\n\n${text}` : `**${title}**\n${preview}`.trim();
    }
  }

  const media = (tweet.media ?? {}) as Record<string, unknown>;
  const rawPhotos = Array.isArray(media.photos) ? media.photos : [];
  const rawVideos = Array.isArray(media.videos) ? media.videos : [];

  const images: MediaImage[] = [];
  for (const p of rawPhotos) {
    if (p && typeof p === "object" && typeof (p as Record<string, unknown>).url === "string") {
      const obj = p as Record<string, unknown>;
      images.push({
        url: upgradeTwitterImageUrl(obj.url as string),
        width: typeof obj.width === "number" ? obj.width : undefined,
        height: typeof obj.height === "number" ? obj.height : undefined,
        alt: typeof obj.altText === "string" ? obj.altText : undefined,
      });
    }
  }

  if (images.length === 0 && article && typeof article === "object") {
    const cover = ((article.cover_media as Record<string, unknown> | undefined)?.media_info as
      | Record<string, unknown>
      | undefined)?.original_img_url;
    if (typeof cover === "string" && cover.startsWith("http")) {
      images.push({ url: upgradeTwitterImageUrl(cover) });
    }
  }

  const videos: MediaVideo[] = [];
  for (const v of rawVideos) {
    if (!v || typeof v !== "object") continue;
    const obj = v as Record<string, unknown>;
    const baseUrl = typeof obj.url === "string" ? obj.url : "";
    if (!baseUrl) continue;
    const picked = selectBestTwitterVideoVariant(
      Array.isArray(obj.variants) ? (obj.variants as FxVariant[]) : undefined,
      baseUrl,
      quality,
    );
    videos.push({
      url: picked.url,
      fallbackUrl: baseUrl !== picked.url ? baseUrl : undefined,
      width: typeof obj.width === "number" ? obj.width : undefined,
      height: picked.height ?? (typeof obj.height === "number" ? obj.height : undefined),
      duration: typeof obj.duration === "number" ? obj.duration : undefined,
      bitrate: picked.bitrate,
      thumbnailUrl: typeof obj.thumbnail_url === "string" ? obj.thumbnail_url : undefined,
      alt: typeof obj.altText === "string" ? obj.altText : undefined,
      mimeType: "video/mp4",
      hasAudio: obj.type !== "gif",
    });
  }

  const noteObj = tweet.community_note as Record<string, unknown> | undefined;
  const communityNote =
    noteObj && typeof noteObj.text === "string" && noteObj.text.trim()
      ? noteObj.text.trim()
      : undefined;

  const sharedPost =
    depth === 0 && tweet.quote && typeof tweet.quote === "object"
      ? parseFxTwitterTweet(tweet.quote as Record<string, unknown>, sourceUrl, quality, 1)
      : undefined;

  const permalinkRaw = typeof tweet.url === "string" ? tweet.url : sourceUrl;
  const permalink = cleanUrl(permalinkRaw.replace("https://twitter.com/", "https://x.com/"));

  return {
    platform: "twitter",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: tweet.id !== undefined ? String(tweet.id) : undefined,
    authorName: typeof author.name === "string" ? author.name : handle,
    authorHandle: handle ? `@${handle}` : undefined,
    authorUrl,
    authorAvatar: avatar,
    createdAtUnix: typeof tweet.created_timestamp === "number" ? tweet.created_timestamp : undefined,
    text: text.trim() || undefined,
    communityNote,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    isNsfw: tweet.possibly_sensitive === true,
    sharedPost,
    stats: {
      reactions: typeof tweet.likes === "number" ? tweet.likes : undefined,
      comments: typeof tweet.replies === "number" ? tweet.replies : undefined,
      shares: typeof tweet.retweets === "number" ? tweet.retweets : undefined,
      views: typeof tweet.views === "number" ? tweet.views : undefined,
    },
    extractor: "fxtwitter_api",
  };
}

export function parseVxTwitterTweet(
  data: Record<string, unknown>,
  sourceUrl: string,
  depth = 0,
): PostData {
  const handle = typeof data.user_screen_name === "string" ? data.user_screen_name : undefined;
  let avatar =
    typeof data.user_profile_image_url === "string" ? data.user_profile_image_url : undefined;
  if (avatar) avatar = avatar.replace("_normal.", "_400x400.");

  const images: MediaImage[] = [];
  const videos: MediaVideo[] = [];
  const extended = Array.isArray(data.media_extended) ? data.media_extended : [];
  for (const m of extended) {
    if (!m || typeof m !== "object") continue;
    const obj = m as Record<string, unknown>;
    const mtype = String(obj.type ?? "").toLowerCase();
    const url = typeof obj.url === "string" ? obj.url : "";
    if (!url) continue;
    const size = (obj.size ?? {}) as Record<string, unknown>;
    const width = typeof size.width === "number" ? size.width : undefined;
    const height = typeof size.height === "number" ? size.height : undefined;
    const alt = typeof obj.altText === "string" ? obj.altText : undefined;

    if (mtype === "video" || mtype === "gif") {
      videos.push({
        url,
        width,
        height,
        alt,
        thumbnailUrl: typeof obj.thumbnail_url === "string" ? obj.thumbnail_url : undefined,
        mimeType: "video/mp4",
        hasAudio: mtype === "video",
      });
    } else if (mtype === "image") {
      images.push({
        url: upgradeTwitterImageUrl(url),
        width,
        height,
        alt,
      });
    }
  }

  const sharedPost =
    depth === 0 && data.qrt && typeof data.qrt === "object"
      ? parseVxTwitterTweet(data.qrt as Record<string, unknown>, sourceUrl, 1)
      : undefined;

  const permalinkRaw = typeof data.tweetURL === "string" ? data.tweetURL : sourceUrl;
  const permalink = cleanUrl(permalinkRaw.replace("https://twitter.com/", "https://x.com/"));

  return {
    platform: "twitter",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: data.tweetID !== undefined ? String(data.tweetID) : undefined,
    authorName: typeof data.user_name === "string" ? data.user_name : handle,
    authorHandle: handle ? `@${handle}` : undefined,
    authorUrl: handle ? `https://x.com/${handle}` : undefined,
    authorAvatar: avatar,
    createdAtUnix: typeof data.date_epoch === "number" ? data.date_epoch : undefined,
    text: typeof data.text === "string" && data.text.trim() ? data.text.trim() : undefined,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    isNsfw: data.possibly_sensitive === true,
    sharedPost,
    stats: {
      reactions: typeof data.likes === "number" ? data.likes : undefined,
      comments: typeof data.replies === "number" ? data.replies : undefined,
      shares: typeof data.retweets === "number" ? data.retweets : undefined,
    },
    extractor: "vxtwitter_api",
  };
}

async function fetchTwitter(url: string, ctx: FetchContext): Promise<PostData> {
  const match = STATUS_RE.exec(new URL(url).pathname);
  if (!match?.groups) {
    throw new CrawlError(`Not a valid X/Twitter status URL: ${url}`, "parse_failed");
  }
  const { user, id } = match.groups;

  try {
    const resp = await safeFetch(`https://api.fxtwitter.com/${user}/status/${id}`, {
      headers: API_HEADERS,
      maxBytes: 2_000_000,
    });
    if (resp.status === 200) {
      const payload = resp.json<Record<string, unknown>>();
      if (payload.tweet && typeof payload.tweet === "object") {
        return parseFxTwitterTweet(payload.tweet as Record<string, unknown>, url, ctx.quality);
      }
    } else if (resp.status === 404) {
      throw new CrawlError("Post not found or account is private.", "not_found");
    }
  } catch (err) {
    if (err instanceof CrawlError && err.reason === "not_found") throw err;
  }

  const vxResp = await safeFetch(`https://api.vxtwitter.com/${user}/status/${id}`, {
    headers: API_HEADERS,
    maxBytes: 2_000_000,
  });
  if (vxResp.status === 200) {
    const payload = vxResp.json<Record<string, unknown>>();
    if (payload.tweetID) {
      return parseVxTwitterTweet(payload, url);
    }
  }
  if (vxResp.status === 404) {
    throw new CrawlError("Post not found or account is private.", "not_found");
  }

  throw new CrawlError(`Failed to fetch X post (HTTP ${vxResp.status}).`, "http_error");
}

export const twitterProvider: PlatformProvider = {
  name: "twitter",
  label: "X",
  color: 0x1d9bf0,
  domainsSummary: "x.com, twitter.com",
  supportsVideo: true,
  canHandle: canHandleTwitter,
  fetch: fetchTwitter,
};
