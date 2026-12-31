/** Threads extractor (posts, carousels, quotes, and HD MP4 videos) with FixThreads fallback. */

import {
  BROWSER_HEADERS,
  cleanUrl,
  DISCORD_BOT_UA,
  extractJsonScripts,
  extractMetaTags,
  safeFetch,
} from "../http.js";
import {
  CrawlError,
  type DashVideoVariant,
  type ExternalLink,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const THREADS_HOSTS = new Set([
  "threads.net",
  "www.threads.net",
  "threads.com",
  "www.threads.com",
]);

const POST_RE = /^\/(?:@(?<user>[A-Za-z0-9._]+)\/post|t)\/(?<code>[A-Za-z0-9_-]+)/i;

export function canHandleThreads(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!THREADS_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return POST_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

function bestCandidateImage(obj: Record<string, unknown>): MediaImage | null {
  const candidates = ((obj.image_versions2 as Record<string, unknown> | undefined)?.candidates ??
    []) as unknown[];
  let bestArea = -1;
  let best: MediaImage | null = null;
  for (const raw of candidates) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    if (typeof c.url !== "string" || !c.url.startsWith("http")) continue;
    const w = typeof c.width === "number" ? c.width : 0;
    const h = typeof c.height === "number" ? c.height : 0;
    if (w * h > bestArea) {
      bestArea = w * h;
      best = {
        url: c.url,
        width: w || undefined,
        height: h || undefined,
        alt: typeof obj.accessibility_caption === "string" ? obj.accessibility_caption : undefined,
        mediaId: obj.pk !== undefined ? String(obj.pk) : undefined,
      };
    }
  }
  return best;
}

function bestCandidateVideo(obj: Record<string, unknown>): MediaVideo | null {
  const versions = Array.isArray(obj.video_versions) ? obj.video_versions : [];
  const valid = versions
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
    .filter((v) => typeof v.url === "string" && (v.url as string).startsWith("http"))
    .map((v) => ({
      url: v.url as string,
      width: typeof v.width === "number" ? v.width : undefined,
      height: typeof v.height === "number" ? v.height : undefined,
      type: typeof v.type === "number" ? v.type : 0,
    }));
  if (valid.length === 0) return null;

  const sorted = [...valid].sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
  const chosen = sorted[0];
  const alts: DashVideoVariant[] = sorted
    .filter((v) => v.url !== chosen.url)
    .map((v) => ({ url: v.url, width: v.width, height: v.height }));
  const thumb = bestCandidateImage(obj)?.url;
  const duration =
    typeof obj.video_duration === "number" && obj.video_duration > 0
      ? Math.round(obj.video_duration)
      : undefined;
  return {
    url: chosen.url,
    fallbackUrl: alts[0]?.url,
    fallbackVariants: alts.length > 0 ? alts : undefined,
    width: chosen.width,
    height: chosen.height,
    duration,
    thumbnailUrl: thumb,
    mimeType: "video/mp4",
    hasAudio: true,
  };
}

function extractAvatar(user: Record<string, unknown>): string | undefined {
  const hdInfo = user.hd_profile_pic_url_info as Record<string, unknown> | undefined;
  if (typeof hdInfo?.url === "string" && hdInfo.url.startsWith("http")) return hdInfo.url;

  const versions = Array.isArray(user.hd_profile_pic_versions) ? user.hd_profile_pic_versions : [];
  let bestArea = -1;
  let bestUrl: string | undefined;
  for (const item of versions) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.url !== "string" || !obj.url.startsWith("http")) continue;
    const area = (typeof obj.width === "number" ? obj.width : 0) * (typeof obj.height === "number" ? obj.height : 0);
    if (area > bestArea) {
      bestArea = area;
      bestUrl = obj.url;
    }
  }
  return bestUrl ?? (typeof user.profile_pic_url === "string" ? user.profile_pic_url : undefined);
}

function parseThreadsNode(
  post: Record<string, unknown>,
  sourceUrl: string,
  depth = 0,
): PostData {
  const user = (post.user ?? {}) as Record<string, unknown>;
  const username = typeof user.username === "string" ? user.username : undefined;
  const fullName = typeof user.full_name === "string" ? user.full_name : username;
  const caption = (post.caption as Record<string, unknown> | undefined)?.text;
  const tpa = (post.text_post_app_info ?? {}) as Record<string, unknown>;

  const images: MediaImage[] = [];
  const videos: MediaVideo[] = [];

  const carousel = Array.isArray(post.carousel_media) ? post.carousel_media : [];
  if (carousel.length > 0) {
    for (const raw of carousel) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const vid = bestCandidateVideo(item);
      if (vid) {
        videos.push(vid);
      } else {
        const img = bestCandidateImage(item);
        if (img) images.push(img);
      }
    }
  } else {
    const vid = bestCandidateVideo(post);
    if (vid) {
      videos.push(vid);
    } else {
      const img = bestCandidateImage(post);
      if (img) images.push(img);
    }
  }

  let externalLink: ExternalLink | undefined;
  const lp = tpa.link_preview_attachment as Record<string, unknown> | undefined;
  if (lp && typeof lp.url === "string" && lp.url.startsWith("http")) {
    let lpUrl = lp.url;
    const lpHost = new URL(lpUrl).hostname.toLowerCase();
    if (
      lpHost === "l.threads.com" ||
      lpHost === "l.threads.net" ||
      lpHost === "l.instagram.com" ||
      lpHost === "l.facebook.com"
    ) {
      const u = new URL(lpUrl).searchParams.get("u");
      if (u) lpUrl = u;
    }
    externalLink = {
      url: cleanUrl(lpUrl),
      title: typeof lp.title === "string" ? lp.title : undefined,
      source: typeof lp.display_url === "string" ? lp.display_url : undefined,
    };
    if (images.length === 0 && videos.length === 0 && typeof lp.image_url === "string") {
      images.push({ url: lp.image_url });
    }
  }

  let sharedPost: PostData | undefined;
  if (depth === 0) {
    const quoted = (tpa.share_info as Record<string, unknown> | undefined)?.quoted_post as
      | Record<string, unknown>
      | undefined;
    if (quoted && (quoted.caption || quoted.user)) {
      sharedPost = parseThreadsNode(quoted, sourceUrl, 1);
    }
  }

  const code = typeof post.code === "string" ? post.code : undefined;
  const permalink =
    username && code ? `https://www.threads.com/@${username}/post/${code}` : cleanUrl(sourceUrl);
  const reposts = typeof tpa.repost_count === "number" ? tpa.repost_count : undefined;
  const quotes = typeof tpa.quote_count === "number" ? tpa.quote_count : undefined;
  const shares =
    reposts !== undefined || quotes !== undefined ? (reposts ?? 0) + (quotes ?? 0) : undefined;

  return {
    platform: "threads",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: post.pk !== undefined ? String(post.pk) : code,
    authorName: fullName,
    authorHandle: username ? `@${username}` : undefined,
    authorUrl: username ? `https://www.threads.com/@${username}` : undefined,
    authorAvatar: extractAvatar(user),
    createdAtUnix: typeof post.taken_at === "number" ? post.taken_at : undefined,
    text: typeof caption === "string" && caption.trim() ? caption.trim() : undefined,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    externalLink,
    sharedPost,
    stats: {
      reactions: typeof post.like_count === "number" ? post.like_count : undefined,
      comments: typeof tpa.direct_reply_count === "number" ? tpa.direct_reply_count : undefined,
      shares,
    },
    extractor: "threads_sjs",
  };
}

function findPostByCode(obj: unknown, targetCode: string): Record<string, unknown> | null {
  if (!obj || typeof obj !== "object") return null;
  if (Array.isArray(obj)) {
    for (const v of obj) {
      const hit = findPostByCode(v, targetCode);
      if (hit) return hit;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (
    rec.code === targetCode &&
    ("caption" in rec ||
      "taken_at" in rec ||
      "image_versions2" in rec ||
      "video_versions" in rec ||
      "carousel_media" in rec)
  ) {
    return rec;
  }
  for (const v of Object.values(rec)) {
    const hit = findPostByCode(v, targetCode);
    if (hit) return hit;
  }
  return null;
}

function parseThreadsOgTitle(rawTitle?: string): {
  authorName: string;
  authorHandle?: string;
  authorUrl?: string;
} {
  const title = rawTitle?.trim() ?? "";
  if (!title) return { authorName: "Threads" };

  let m = /^(.+?)\s*\(@([A-Za-z0-9._]+)\)\s+on\s+Threads$/i.exec(title);
  if (m) {
    return {
      authorName: m[1].trim() || `@${m[2]}`,
      authorHandle: `@${m[2]}`,
      authorUrl: `https://www.threads.com/@${m[2]}`,
    };
  }
  m = /^@([A-Za-z0-9._]+)\s+on\s+Threads$/i.exec(title);
  if (m) {
    return {
      authorName: `@${m[1]}`,
      authorHandle: `@${m[1]}`,
      authorUrl: `https://www.threads.com/@${m[1]}`,
    };
  }
  m = /^(.+?)\s+on\s+Threads$/i.exec(title);
  if (m) {
    return { authorName: m[1].trim() || "Threads" };
  }
  return { authorName: title.length <= 80 ? title : "Threads" };
}

export function parseThreadsHtml(
  rawHtml: string,
  sourceUrl: string,
  targetCode: string | null,
): PostData | null {
  if (targetCode) {
    const payloads = extractJsonScripts(rawHtml, [targetCode]);
    for (const p of payloads) {
      const matched = findPostByCode(p, targetCode);
      if (matched) return parseThreadsNode(matched, sourceUrl);
    }
  }

  const { first } = extractMetaTags(rawHtml);
  const ogVideo = first["og:video:secure_url"] ?? first["og:video"] ?? first["og:video:url"];
  const ogImage = first["og:image"];
  const desc = first["og:description"];
  if (!desc && !ogImage && !ogVideo) return null;

  const parsedTitle = parseThreadsOgTitle(first["og:title"]);
  const videos: MediaVideo[] =
    ogVideo && ogVideo.startsWith("http")
      ? [{
          url: ogVideo,
          thumbnailUrl: ogImage && ogImage.startsWith("http") ? ogImage : undefined,
          mimeType: "video/mp4",
          hasAudio: true,
        }]
      : [];
  const images: MediaImage[] =
    videos.length === 0 && ogImage && ogImage.startsWith("http") ? [{ url: ogImage }] : [];

  return {
    platform: "threads",
    sourceUrl,
    finalUrl: cleanUrl(sourceUrl),
    permalinkUrl: first["og:url"] ? cleanUrl(first["og:url"]) : cleanUrl(sourceUrl),
    authorName: parsedTitle.authorName,
    authorHandle: parsedTitle.authorHandle,
    authorUrl: parsedTitle.authorUrl,
    text: desc,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: {},
    extractor: "threads_opengraph_fallback",
  };
}

async function fetchThreads(url: string): Promise<PostData> {
  const parsed = new URL(url);
  const code = POST_RE.exec(parsed.pathname)?.groups?.code ?? null;
  if (parsed.hostname.toLowerCase().includes("threads.net")) {
    parsed.hostname = "www.threads.com";
  }

  try {
    const resp = await safeFetch(parsed.toString(), {
      headers: BROWSER_HEADERS,
      maxBytes: 10_000_000,
    });
    if (resp.status === 200) {
      const post = parseThreadsHtml(resp.text(), url, code);
      if (post) return post;
    }
  } catch {
    // Fall through to FixThreads OG proxy
  }

  const fixUrl = parsed.toString().replace("www.threads.com", "www.fixthreads.net");
  const fbResp = await safeFetch(fixUrl, {
    headers: { "User-Agent": DISCORD_BOT_UA, Accept: "text/html" },
    maxBytes: 1_500_000,
    timeoutMs: 8_000,
  });
  if (fbResp.status === 200) {
    const post = parseThreadsHtml(fbResp.text(), url, null);
    if (post) {
      post.extractor = "fixthreads_og_fallback";
      return post;
    }
  }

  throw new CrawlError("Could not extract Threads post data.", "parse_failed");
}

export const threadsProvider: PlatformProvider = {
  name: "threads",
  label: "Threads",
  color: 0x101010,
  domainsSummary: "threads.com, threads.net",
  supportsVideo: true,
  canHandle: canHandleThreads,
  fetch: fetchThreads,
};
