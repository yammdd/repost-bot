/** YouTube Shorts & Video extractor via Cobalt (optional), InnerTube DASH mux, and oEmbed fallback. */

import { API_HEADERS, isSafePublicUrl, safeFetch } from "../http.js";
import {
  CrawlError,
  type DashVideoVariant,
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
const INNERTUBE_PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";

interface InnerTubeClientProfile {
  readonly name: string;
  readonly userAgent: string;
  readonly client: Record<string, unknown>;
}

const INNERTUBE_CLIENTS: readonly InnerTubeClientProfile[] = [
  {
    name: "ANDROID",
    userAgent: "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip",
    client: {
      clientName: "ANDROID",
      clientVersion: "20.10.38",
      androidSdkVersion: 30,
      osName: "Android",
      osVersion: "11",
      hl: "en",
      gl: "US",
    },
  },
  {
    name: "IOS",
    userAgent: "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
    client: {
      clientName: "IOS",
      clientVersion: "20.10.4",
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
      hl: "en",
      gl: "US",
    },
  },
];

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

interface YtRawFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  isDrc?: boolean;
  audioTrack?: { audioIsDefault?: boolean };
}

function parseCodec(mimeType: string | undefined): string | undefined {
  if (!mimeType) return undefined;
  const m = /codecs="([^"]+)"/i.exec(mimeType);
  return m?.[1];
}

function parsePositiveNumber(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function appendFullRangeParam(rawUrl: string, contentLength: unknown): string {
  const len = parsePositiveNumber(contentLength);
  if (!len) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("range")) {
      parsed.searchParams.set("range", `0-${len - 1}`);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function pickBestThumbnail(videoDetails: Record<string, unknown>, id: string): string {
  const thumbs = (videoDetails.thumbnail as Record<string, unknown> | undefined)?.thumbnails;
  if (Array.isArray(thumbs)) {
    let bestUrl: string | undefined;
    let bestArea = -1;
    for (const raw of thumbs) {
      if (!raw || typeof raw !== "object") continue;
      const t = raw as Record<string, unknown>;
      if (typeof t.url !== "string" || !t.url.startsWith("http")) continue;
      const area = (Number(t.width) || 0) * (Number(t.height) || 0);
      if (area > bestArea) {
        bestArea = area;
        bestUrl = t.url;
      }
    }
    if (bestUrl) return bestUrl;
  }
  return `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;
}

export function parseYouTubePlayerResponse(
  player: Record<string, unknown>,
  sourceUrl: string,
  id: string,
  isShort: boolean,
  userAgent: string,
): PostData | null {
  const status = (player.playabilityStatus as Record<string, unknown> | undefined)?.status;
  if (status !== "OK") return null;

  const streaming = player.streamingData as Record<string, unknown> | undefined;
  if (!streaming) return null;

  const rawFormats = (Array.isArray(streaming.formats) ? streaming.formats : []) as YtRawFormat[];
  const rawAdaptive = (
    Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats : []
  ) as YtRawFormat[];

  const progressive = rawFormats
    .filter((f) => typeof f?.url === "string" && f.url.startsWith("http"))
    .filter((f) => (f.mimeType ?? "").toLowerCase().startsWith("video/mp4"))
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0));

  const videoMap = new Map<string, DashVideoVariant>();
  for (const f of rawAdaptive) {
    if (typeof f?.url !== "string" || !f.url.startsWith("http")) continue;
    const mime = (f.mimeType ?? "").toLowerCase();
    // Prefer H.264/AVC1 for broad Discord & browser MP4 playback compatibility.
    if (!mime.startsWith("video/mp4") || !mime.includes("avc1")) continue;
    const w = parsePositiveNumber(f.width);
    const h = parsePositiveNumber(f.height);
    const bitrate = parsePositiveNumber(f.bitrate ?? f.averageBitrate);
    const contentLength = parsePositiveNumber(f.contentLength);
    const key = `${w ?? 0}x${h ?? 0}`;
    const existing = videoMap.get(key);
    if (!existing || (bitrate ?? 0) > (existing.bitrate ?? 0)) {
      videoMap.set(key, {
        // Explicit range query bypasses YouTube's un-ranged stream throttling while returning HTTP 200.
        url: appendFullRangeParam(f.url, f.contentLength),
        width: w,
        height: h,
        bitrate,
        codecs: parseCodec(f.mimeType),
        contentLength,
      });
    }
  }
  const dashVariants = [...videoMap.values()].sort((a, b) => {
    const areaDiff = (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0);
    if (areaDiff !== 0) return areaDiff;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  });

  const audioCandidates = rawAdaptive
    .filter((f) => typeof f?.url === "string" && f.url.startsWith("http"))
    .filter((f) => {
      const mime = (f.mimeType ?? "").toLowerCase();
      return mime.startsWith("audio/mp4") && mime.includes("mp4a");
    })
    .sort((a, b) => {
      const defA = a.audioTrack?.audioIsDefault === false ? 0 : 1;
      const defB = b.audioTrack?.audioIsDefault === false ? 0 : 1;
      if (defB !== defA) return defB - defA;
      const drcA = a.isDrc === true ? 0 : 1;
      const drcB = b.isDrc === true ? 0 : 1;
      if (drcB !== drcA) return drcB - drcA;
      // Prefer standard 128kbps AAC (itag 140) over heavy multichannel tracks for Worker budgets.
      const itag140A = a.itag === 140 ? 1 : 0;
      const itag140B = b.itag === 140 ? 1 : 0;
      if (itag140B !== itag140A) return itag140B - itag140A;
      const brA = parsePositiveNumber(a.bitrate ?? a.averageBitrate) ?? 0;
      const brB = parsePositiveNumber(b.bitrate ?? b.averageBitrate) ?? 0;
      return brB - brA;
    });
  const bestAudio = audioCandidates[0];
  const bestAudioUrl = bestAudio?.url
    ? appendFullRangeParam(bestAudio.url, bestAudio.contentLength)
    : undefined;
  const bestAudioContentLength = parsePositiveNumber(bestAudio?.contentLength);
  const bestProg = progressive[0];

  const details = (player.videoDetails ?? {}) as Record<string, unknown>;
  const duration = parsePositiveNumber(details.lengthSeconds);
  const views = parsePositiveNumber(details.viewCount);
  const thumb = pickBestThumbnail(details, id);
  const title = typeof details.title === "string" ? details.title.trim() : "";
  const channelId = typeof details.channelId === "string" ? details.channelId : undefined;
  const authorName = typeof details.author === "string" ? details.author.trim() : "YouTube";

  const videos: MediaVideo[] = [];
  const reqHeaders = { "User-Agent": userAgent };
  if (dashVariants.length > 0 && bestAudioUrl) {
    const top = dashVariants[0];
    videos.push({
      url: top.url,
      audioUrl: bestAudioUrl,
      dashVariants,
      fallbackUrl: bestProg?.url,
      width: top.width,
      height: top.height,
      bitrate: top.bitrate,
      contentLength: top.contentLength,
      audioContentLength: bestAudioContentLength,
      duration,
      thumbnailUrl: thumb,
      headers: reqHeaders,
      mimeType: "video/mp4",
      hasAudio: true,
    });
  } else if (bestProg?.url) {
    videos.push({
      url: bestProg.url,
      width: parsePositiveNumber(bestProg.width),
      height: parsePositiveNumber(bestProg.height),
      bitrate: parsePositiveNumber(bestProg.bitrate ?? bestProg.averageBitrate),
      contentLength: parsePositiveNumber(bestProg.contentLength),
      duration,
      thumbnailUrl: thumb,
      headers: reqHeaders,
      mimeType: "video/mp4",
      hasAudio: true,
    });
  }

  if (videos.length === 0) return null;

  const permalink = isShort
    ? `https://www.youtube.com/shorts/${id}`
    : `https://www.youtube.com/watch?v=${id}`;

  return {
    platform: "youtube",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: id,
    authorName: authorName || "YouTube",
    authorUrl: channelId ? `https://www.youtube.com/channel/${channelId}` : undefined,
    text: title ? `**${title}**` : undefined,
    images: [],
    videos,
    totalMediaCount: 1,
    stats: { views },
    extractor: "youtube_innertube",
  };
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
        videoQuality: "max",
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
        mimeType: "video/mp4",
        hasAudio: true,
      };
    }
  } catch {
    // Non-fatal; fall back to InnerTube / oEmbed
  }
  return null;
}

async function tryFetchViaInnerTube(
  sourceUrl: string,
  id: string,
  isShort: boolean,
): Promise<PostData | null> {
  for (const profile of INNERTUBE_CLIENTS) {
    try {
      const resp = await safeFetch(INNERTUBE_PLAYER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": profile.userAgent,
          Accept: "application/json",
        },
        body: JSON.stringify({
          context: { client: profile.client },
          videoId: id,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
        maxBytes: 2_000_000,
        timeoutMs: 8_000,
      });
      if (resp.status !== 200) continue;
      const parsed = parseYouTubePlayerResponse(
        resp.json<Record<string, unknown>>(),
        sourceUrl,
        id,
        isShort,
        profile.userAgent,
      );
      if (parsed) return parsed;
    } catch {
      // Try next client profile
    }
  }
  return null;
}

export function parseYouTubeOEmbed(
  oe: Record<string, unknown>,
  sourceUrl: string,
  id: string,
  isShort: boolean,
  cobaltVideo: MediaVideo | null,
  fallbackNotice?: string,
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
      : (fallbackNotice ??
        "YouTube 1080p uses split DASH streams (requires ffmpeg/Cobalt). Showing maxres thumbnail."),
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

  const oe = oembedResp.json<Record<string, unknown>>();
  if (cobaltVideo) {
    return parseYouTubeOEmbed(oe, url, info.id, info.isShort, cobaltVideo);
  }

  const innerTubePost = await tryFetchViaInnerTube(url, info.id, info.isShort);
  if (innerTubePost) {
    if (!innerTubePost.authorUrl && typeof oe.author_url === "string") {
      innerTubePost.authorUrl = oe.author_url;
    }
    return innerTubePost;
  }

  return parseYouTubeOEmbed(
    oe,
    url,
    info.id,
    info.isShort,
    null,
    "YouTube blocked direct video extraction from this server IP. Showing maxres thumbnail (configure COBALT_API_URL for fallback).",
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
