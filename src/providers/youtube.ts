/** YouTube Shorts & Video extractor via oEmbed + optional self-hosted Cobalt 1080p MP4. */

import { API_HEADERS, isSafePublicUrl, safeFetch } from "../http.js";
import {
  CrawlError,
  type FetchContext,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function extractYouTubeVideoId(rawUrl: string): { id: string; isShort: boolean } | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (!YT_HOSTS.has(host)) return null;

    if (host === "youtu.be") {
      const id = parsed.pathname.slice(1).split("/")[0];
      return VIDEO_ID_RE.test(id) ? { id, isShort: false } : null;
    }

    const shortsMatch = /^\/shorts\/([A-Za-z0-9_-]{11})/i.exec(parsed.pathname);
    if (shortsMatch) return { id: shortsMatch[1], isShort: true };

    const embedMatch = /^\/(?:embed|live)\/([A-Za-z0-9_-]{11})/i.exec(parsed.pathname);
    if (embedMatch) return { id: embedMatch[1], isShort: false };

    if (parsed.pathname === "/watch") {
      const v = parsed.searchParams.get("v") ?? "";
      return VIDEO_ID_RE.test(v) ? { id: v, isShort: false } : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function canHandleYouTube(rawUrl: string): boolean {
  return extractYouTubeVideoId(rawUrl) !== null;
}

async function tryFetchViaCobalt(
  videoUrl: string,
  ctx: FetchContext,
): Promise<MediaVideo | null> {
  const base = ctx.env.COBALT_API_URL?.trim().replace(/\/+$/, "");
  if (!base || !isSafePublicUrl(base)) return null;

  try {
    const resp = await safeFetch(`${base}/`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: videoUrl,
        videoQuality: ctx.quality === "compact" ? "720" : "1080",
        youtubeVideoCodec: "h264",
      }),
      maxBytes: 256_000,
      timeoutMs: 12_000,
    });
    if (resp.status !== 200) return null;
    const data = resp.json<Record<string, unknown>>();
    const mediaUrl = typeof data.url === "string" ? data.url : undefined;
    if (mediaUrl && isSafePublicUrl(mediaUrl) && (data.status === "tunnel" || data.status === "redirect")) {
      return {
        url: mediaUrl,
        height: ctx.quality === "compact" ? 720 : 1080,
        mimeType: "video/mp4",
        hasAudio: true,
      };
    }
  } catch {
    // Non-fatal; return metadata + thumbnail card
  }
  return null;
}

export function parseYouTubeOEmbed(
  oe: Record<string, unknown>,
  sourceUrl: string,
  id: string,
  isShort: boolean,
  cobaltVideo: MediaVideo | null,
): PostData {
  const permalink = isShort
    ? `https://www.youtube.com/shorts/${id}`
    : `https://www.youtube.com/watch?v=${id}`;
  const thumb = `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
  const title = typeof oe.title === "string" ? oe.title.trim() : "";

  return {
    platform: "youtube",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: id,
    authorName: typeof oe.author_name === "string" ? oe.author_name : "YouTube",
    authorUrl: typeof oe.author_url === "string" ? oe.author_url : undefined,
    text: title ? `**${title}**` : undefined,
    images: cobaltVideo ? [] : [{ url: thumb }],
    videos: cobaltVideo ? [cobaltVideo] : [],
    totalMediaCount: 1,
    notice: cobaltVideo
      ? undefined
      : "YouTube 1080p uses split DASH streams (requires ffmpeg/Cobalt). Showing maxres thumbnail.",
    stats: {},
    extractor: cobaltVideo ? "youtube_oembed_cobalt" : "youtube_oembed",
  };
}

async function fetchYouTube(url: string, ctx: FetchContext): Promise<PostData> {
  const info = extractYouTubeVideoId(url);
  if (!info) {
    throw new CrawlError(`Not a valid YouTube URL: ${url}`, "parse_failed");
  }
  const canonical = `https://www.youtube.com/watch?v=${info.id}`;

  const [oembedResp, cobaltVideo] = await Promise.all([
    safeFetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`, {
      headers: API_HEADERS,
      maxBytes: 256_000,
    }),
    tryFetchViaCobalt(canonical, ctx),
  ]);

  if (oembedResp.status === 404 || oembedResp.status === 400) {
    throw new CrawlError("YouTube video not found or unavailable.", "not_found");
  }
  if (oembedResp.status !== 200) {
    throw new CrawlError(`YouTube oEmbed returned HTTP ${oembedResp.status}`, "http_error");
  }

  return parseYouTubeOEmbed(
    oembedResp.json<Record<string, unknown>>(),
    url,
    info.id,
    info.isShort,
    cobaltVideo,
  );
}

export const youtubeProvider: PlatformProvider = {
  name: "youtube",
  label: "YouTube",
  color: 0xff0000,
  domainsSummary: "youtube.com, youtu.be, shorts",
  supportsVideo: true,
  canHandle: canHandleYouTube,
  fetch: fetchYouTube,
};
