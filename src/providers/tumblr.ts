/** Tumblr extractor via ___INITIAL_STATE___ NPF JSON + OpenGraph fallback. */

import { BROWSER_HEADERS, cleanUrl, extractJsonAfter, extractMetaTags, safeFetch } from "../http.js";
import {
  CrawlError,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const TUMBLR_POST_RE = /^\/(?:blog\/view\/)?[A-Za-z0-9_-]+\/\d+/;
const TUMBLR_SUB_POST_RE = /^\/post\/\d+/;

export function canHandleTumblr(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "tumblr.com" || host === "www.tumblr.com") {
      return TUMBLR_POST_RE.test(parsed.pathname);
    }
    if (host.endsWith(".tumblr.com") && host !== "assets.tumblr.com" && host !== "media.tumblr.com") {
      return TUMBLR_SUB_POST_RE.test(parsed.pathname);
    }
  } catch {
    return false;
  }
  return false;
}

function extractNpfMedia(content: unknown[]): {
  texts: string[];
  images: MediaImage[];
  videos: MediaVideo[];
} {
  const texts: string[] = [];
  const images: MediaImage[] = [];
  const videos: MediaVideo[] = [];

  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      texts.push(block.text.trim());
    } else if (block.type === "image" && Array.isArray(block.media)) {
      let best: { url: string; width: number; height: number } | null = null;
      for (const m of block.media) {
        if (!m || typeof m !== "object") continue;
        const obj = m as Record<string, unknown>;
        if (typeof obj.url !== "string" || !obj.url.startsWith("http")) continue;
        const w = typeof obj.width === "number" ? obj.width : 0;
        const h = typeof obj.height === "number" ? obj.height : 0;
        if (!best || w * h > best.width * best.height) {
          best = { url: obj.url, width: w, height: h };
        }
      }
      if (best) {
        images.push({
          url: best.url,
          width: best.width || undefined,
          height: best.height || undefined,
          alt: typeof block.alt_text === "string" ? block.alt_text : undefined,
        });
      }
    } else if (block.type === "video") {
      const media = block.media as Record<string, unknown> | undefined;
      const vidUrl = typeof media?.url === "string" ? media.url : undefined;
      const posterArr = Array.isArray(block.poster) ? block.poster : [];
      const posterEntry = posterArr.find(
        (p): p is Record<string, unknown> =>
          Boolean(p && typeof p === "object" && typeof (p as Record<string, unknown>).url === "string"),
      );
      const thumb =
        posterEntry && typeof posterEntry.url === "string" && posterEntry.url.startsWith("http")
          ? posterEntry.url
          : undefined;
      if (vidUrl && vidUrl.startsWith("http")) {
        videos.push({
          url: vidUrl,
          width: typeof media?.width === "number" ? media.width : undefined,
          height: typeof media?.height === "number" ? media.height : undefined,
          thumbnailUrl: thumb,
          mimeType: typeof media?.type === "string" ? media.type : "video/mp4",
          hasAudio: true,
        });
      }
    }
  }
  return { texts, images, videos };
}

export function parseTumblrHtml(rawHtml: string, sourceUrl: string, finalUrl: string): PostData | null {
  const state = extractJsonAfter(rawHtml, "window['___INITIAL_STATE___'] =") as Record<string, unknown> | null;
  if (state) {
    const peepr = (state.PeeprRoute as Record<string, unknown> | undefined)?.initialTimeline as
      | Record<string, unknown>
      | undefined;
    const objects = Array.isArray(peepr?.objects) ? peepr.objects : [];
    const post = objects.find(
      (o): o is Record<string, unknown> =>
        Boolean(o && typeof o === "object" && (o as Record<string, unknown>).objectType === "post"),
    );
    if (post) {
      const content = Array.isArray(post.content) ? post.content : [];
      const extracted = extractNpfMedia(content);
      const blog = (post.blog ?? {}) as Record<string, unknown>;
      const blogName =
        (typeof post.blogName === "string" ? post.blogName : undefined) ??
        (typeof blog.name === "string" ? blog.name : undefined);
      const avatarArr = Array.isArray(blog.avatar) ? blog.avatar : [];
      const bestAvatar = avatarArr[0] as Record<string, unknown> | undefined;
      return {
        platform: "tumblr",
        sourceUrl,
        finalUrl: typeof post.postUrl === "string" ? cleanUrl(post.postUrl) : cleanUrl(finalUrl),
        permalinkUrl: typeof post.postUrl === "string" ? cleanUrl(post.postUrl) : cleanUrl(finalUrl),
        postId: post.id !== undefined ? String(post.id) : undefined,
        authorName: (typeof blog.title === "string" ? blog.title : undefined) ?? blogName,
        authorHandle: blogName ? `@${blogName}` : undefined,
        authorUrl: typeof blog.url === "string" ? blog.url : undefined,
        authorAvatar: typeof bestAvatar?.url === "string" ? bestAvatar.url : undefined,
        createdAtUnix: typeof post.timestamp === "number" ? post.timestamp : undefined,
        text: extracted.texts.join("\n\n") || undefined,
        images: extracted.images,
        videos: extracted.videos,
        totalMediaCount: extracted.images.length + extracted.videos.length || undefined,
        isNsfw: post.isNsfw === true || post.classification === "adult",
        stats: {
          reactions: typeof post.likeCount === "number" ? post.likeCount : undefined,
          comments: typeof post.replyCount === "number" ? post.replyCount : undefined,
          shares: typeof post.reblogCount === "number" ? post.reblogCount : undefined,
        },
        extractor: "tumblr_npf_state",
      };
    }
  }

  const { first, all } = extractMetaTags(rawHtml);
  const ogVideo = first["og:video:secure_url"] ?? first["og:video"];
  const ogImages = (all["og:image"] ?? []).filter((u) => u.startsWith("http"));
  const desc = first["og:description"] ?? first.description;
  const title = first["og:title"];
  if (!ogVideo && ogImages.length === 0 && !desc) return null;

  const videos: MediaVideo[] =
    ogVideo && ogVideo.startsWith("http")
      ? [{ url: ogVideo, thumbnailUrl: ogImages[0], mimeType: "video/mp4", hasAudio: true }]
      : [];
  const images: MediaImage[] = videos.length === 0 ? ogImages.map((u) => ({ url: u })) : [];
  return {
    platform: "tumblr",
    sourceUrl,
    finalUrl: cleanUrl(finalUrl),
    permalinkUrl: first["og:url"] ? cleanUrl(first["og:url"]) : cleanUrl(finalUrl),
    authorName: title || "Tumblr",
    text: desc || undefined,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: {},
    extractor: "tumblr_opengraph_fallback",
  };
}

async function fetchTumblr(url: string): Promise<PostData> {
  const resp = await safeFetch(url, { headers: BROWSER_HEADERS, maxBytes: 5_000_000 });
  if (resp.status === 404) {
    throw new CrawlError("Tumblr post not found.", "not_found");
  }
  if (resp.status !== 200) {
    throw new CrawlError(`Tumblr returned HTTP ${resp.status}`, "http_error");
  }
  const post = parseTumblrHtml(resp.text(), url, resp.url);
  if (!post) {
    throw new CrawlError("Could not extract Tumblr post data.", "parse_failed");
  }
  return post;
}

export const tumblrProvider: PlatformProvider = {
  name: "tumblr",
  label: "Tumblr",
  color: 0x35465c,
  domainsSummary: "tumblr.com",
  supportsVideo: true,
  canHandle: canHandleTumblr,
  fetch: fetchTumblr,
};
