/** TikTok extractor via TikWM HD API (no watermark original/HD + slideshows) with SSR bitrateInfo fallback. */

import { BROWSER_HEADERS, cleanUrl, extractJsonAfter, safeFetch } from "../http.js";
import {
  CrawlError,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const TIKTOK_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
]);

export function canHandleTikTok(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!TIKTOK_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return parsed.pathname.length > 1;
  } catch {
    return false;
  }
}

function resolveTikWmUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("/")) return `https://www.tikwm.com${trimmed}`;
  return undefined;
}

export function parseTikWmResponse(
  payload: Record<string, unknown>,
  sourceUrl: string,
): PostData | null {
  if (payload.code !== 0 || !payload.data || typeof payload.data !== "object") {
    return null;
  }
  const d = payload.data as Record<string, unknown>;
  const author = (d.author ?? {}) as Record<string, unknown>;
  const handle = typeof author.unique_id === "string" ? author.unique_id : undefined;
  const videoId = d.id !== undefined ? String(d.id) : undefined;
  const permalink =
    handle && videoId
      ? `https://www.tiktok.com/@${handle}/video/${videoId}`
      : cleanUrl(sourceUrl);

  const images: MediaImage[] = [];
  const videos: MediaVideo[] = [];

  if (Array.isArray(d.images) && d.images.length > 0) {
    for (const img of d.images) {
      const imgUrl = resolveTikWmUrl(img);
      if (imgUrl) {
        images.push({ url: imgUrl });
      }
    }
  } else {
    const hdPlay = resolveTikWmUrl(d.hdplay);
    const play = resolveTikWmUrl(d.play);
    const chosen = hdPlay ?? play;
    const fallback = hdPlay && play && hdPlay !== play ? play : undefined;
    const hdSize = typeof d.hd_size === "number" && d.hd_size > 0 ? d.hd_size : undefined;
    const sdSize = typeof d.size === "number" && d.size > 0 ? d.size : undefined;
    if (chosen) {
      videos.push({
        url: chosen,
        fallbackUrl: fallback,
        fallbackVariants: fallback ? [{ url: fallback, contentLength: sdSize }] : undefined,
        width: typeof d.width === "number" ? d.width : undefined,
        height: typeof d.height === "number" ? d.height : undefined,
        duration: typeof d.duration === "number" ? d.duration : undefined,
        contentLength: hdPlay ? hdSize : sdSize,
        thumbnailUrl: resolveTikWmUrl(d.cover),
        mimeType: "video/mp4",
        hasAudio: true,
      });
    }
  }

  return {
    platform: "tiktok",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: videoId,
    authorName: typeof author.nickname === "string" ? author.nickname : handle,
    authorHandle: handle ? `@${handle}` : undefined,
    authorUrl: handle ? `https://www.tiktok.com/@${handle}` : undefined,
    authorAvatar: typeof author.avatar === "string" ? author.avatar : undefined,
    createdAtUnix: typeof d.create_time === "number" ? d.create_time : undefined,
    text: typeof d.title === "string" && d.title.trim() ? d.title.trim() : undefined,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: {
      reactions: typeof d.digg_count === "number" ? d.digg_count : undefined,
      comments: typeof d.comment_count === "number" ? d.comment_count : undefined,
      shares: typeof d.share_count === "number" ? d.share_count : undefined,
      views: typeof d.play_count === "number" ? d.play_count : undefined,
    },
    extractor: "tikwm_api",
  };
}

export function parseTikTokHtmlFallback(html: string, sourceUrl: string, finalUrl: string): PostData | null {
  const rehydration = extractJsonAfter(html, 'id="__UNIVERSAL_DATA_FOR_REHYDRATION__"');
  if (rehydration && typeof rehydration === "object") {
    const scope = (rehydration as Record<string, unknown>).__DEFAULT_SCOPE__ as
      | Record<string, unknown>
      | undefined;
    const item = ((scope?.["webapp.video-detail"] as Record<string, unknown> | undefined)
      ?.itemInfo as Record<string, unknown> | undefined)?.itemStruct as
      | Record<string, unknown>
      | undefined;
    if (item) {
      const author = (item.author ?? {}) as Record<string, unknown>;
      const video = (item.video ?? {}) as Record<string, unknown>;
      const stats = (item.stats ?? {}) as Record<string, unknown>;
      const imagePost = item.imagePost as Record<string, unknown> | undefined;
      const images: MediaImage[] = [];
      if (imagePost && Array.isArray(imagePost.images)) {
        for (const entry of imagePost.images) {
          const urls = ((entry as Record<string, unknown>)?.imageURL as Record<string, unknown> | undefined)
            ?.urlList;
          if (Array.isArray(urls) && typeof urls[0] === "string") {
            images.push({ url: urls[0] });
          }
        }
      }
      const videos: MediaVideo[] = [];
      if (images.length === 0) {
        const ssrThumb =
          (typeof video.originCover === "string" && video.originCover.startsWith("http")
            ? video.originCover
            : undefined) ??
          (typeof video.cover === "string" && video.cover.startsWith("http")
            ? video.cover
            : undefined);
        const bitrateInfo = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : [];
        const ranked = bitrateInfo
          .map((raw) => {
            if (!raw || typeof raw !== "object") return null;
            const entry = raw as Record<string, unknown>;
            const playAddrObj = (entry.PlayAddr ?? {}) as Record<string, unknown>;
            const urlList = Array.isArray(playAddrObj.UrlList) ? playAddrObj.UrlList : [];
            const url = urlList.find((u): u is string => typeof u === "string" && u.startsWith("http"));
            if (!url) return null;
            const width = typeof playAddrObj.Width === "number" ? playAddrObj.Width : 0;
            const height = typeof playAddrObj.Height === "number" ? playAddrObj.Height : 0;
            const bitrate = typeof entry.Bitrate === "number" ? entry.Bitrate : 0;
            const codec = String(entry.CodecType ?? "").toLowerCase();
            const isAvc = codec.includes("h264") || codec.includes("avc") ? 1 : 0;
            return { url, width, height, area: width * height, bitrate, isAvc };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) => b.area - a.area || b.isAvc - a.isAvc || b.bitrate - a.bitrate);

        if (ranked.length > 0) {
          const best = ranked[0];
          const alts = ranked.filter((r) => r.url !== best.url);
          videos.push({
            url: best.url,
            fallbackUrl: alts[0]?.url,
            fallbackVariants:
              alts.length > 0
                ? alts.map((r) => ({
                    url: r.url,
                    width: r.width || undefined,
                    height: r.height || undefined,
                    bitrate: r.bitrate || undefined,
                  }))
                : undefined,
            width: best.width || undefined,
            height: best.height || undefined,
            bitrate: best.bitrate || undefined,
            duration: typeof video.duration === "number" ? video.duration : undefined,
            thumbnailUrl: ssrThumb,
            headers: { Referer: "https://www.tiktok.com/" },
            mimeType: "video/mp4",
            hasAudio: true,
          });
        } else {
          const playAddr = typeof video.playAddr === "string" ? video.playAddr : undefined;
          if (playAddr && playAddr.startsWith("http")) {
            videos.push({
              url: playAddr,
              width: typeof video.width === "number" ? video.width : undefined,
              height: typeof video.height === "number" ? video.height : undefined,
              duration: typeof video.duration === "number" ? video.duration : undefined,
              thumbnailUrl: ssrThumb,
              headers: { Referer: "https://www.tiktok.com/" },
              mimeType: "video/mp4",
              hasAudio: true,
            });
          }
        }
      }
      const handle = typeof author.uniqueId === "string" ? author.uniqueId : undefined;
      return {
        platform: "tiktok",
        sourceUrl,
        finalUrl: cleanUrl(finalUrl),
        permalinkUrl: cleanUrl(finalUrl),
        postId: typeof item.id === "string" ? item.id : undefined,
        authorName: typeof author.nickname === "string" ? author.nickname : handle,
        authorHandle: handle ? `@${handle}` : undefined,
        authorUrl: handle ? `https://www.tiktok.com/@${handle}` : undefined,
        authorAvatar: typeof author.avatarLarger === "string" ? author.avatarLarger : undefined,
        createdAtUnix: item.createTime ? Number(item.createTime) || undefined : undefined,
        text: typeof item.desc === "string" && item.desc.trim() ? item.desc.trim() : undefined,
        images,
        videos,
        totalMediaCount: images.length + videos.length || undefined,
        stats: {
          reactions: typeof stats.diggCount === "number" ? stats.diggCount : undefined,
          comments: typeof stats.commentCount === "number" ? stats.commentCount : undefined,
          shares: typeof stats.shareCount === "number" ? stats.shareCount : undefined,
          views: typeof stats.playCount === "number" ? stats.playCount : undefined,
        },
        extractor: "tiktok_ssr_html",
      };
    }
  }
  return null;
}

async function fetchTikTok(url: string): Promise<PostData> {
  try {
    const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`;
    const resp = await safeFetch(apiUrl, {
      headers: {
        "User-Agent": BROWSER_HEADERS["User-Agent"],
        Accept: "application/json",
      },
      maxBytes: 2_000_000,
    });
    if (resp.status === 200) {
      const payload = resp.json<Record<string, unknown>>();
      const parsed = parseTikWmResponse(payload, url);
      if (parsed && (parsed.images.length > 0 || parsed.videos.length > 0 || parsed.text)) {
        return parsed;
      }
    }
  } catch {
    // Fall through to HTML fallback
  }

  const htmlResp = await safeFetch(url, {
    headers: BROWSER_HEADERS,
    maxBytes: 6_000_000,
  });
  if (htmlResp.status === 200) {
    const parsed = parseTikTokHtmlFallback(htmlResp.text(), url, htmlResp.url);
    if (parsed) return parsed;
  }

  // Last-resort official oEmbed metadata
  const oembedResp = await safeFetch(
    `https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`,
    { headers: { Accept: "application/json" }, maxBytes: 500_000 },
  );
  if (oembedResp.status === 200) {
    const oe = oembedResp.json<Record<string, unknown>>();
    const thumb = typeof oe.thumbnail_url === "string" ? oe.thumbnail_url : undefined;
    const handle = typeof oe.author_unique_id === "string" ? oe.author_unique_id : undefined;
    return {
      platform: "tiktok",
      sourceUrl: url,
      finalUrl: cleanUrl(url),
      permalinkUrl: cleanUrl(url),
      authorName: typeof oe.author_name === "string" ? oe.author_name : handle,
      authorHandle: handle ? `@${handle}` : undefined,
      authorUrl: typeof oe.author_url === "string" ? oe.author_url : undefined,
      text: typeof oe.title === "string" ? oe.title : undefined,
      images: thumb ? [{ url: thumb }] : [],
      videos: [],
      stats: {},
      extractor: "tiktok_oembed_fallback",
    };
  }

  throw new CrawlError("Could not extract TikTok post.", "parse_failed");
}

export const tiktokProvider: PlatformProvider = {
  name: "tiktok",
  label: "TikTok",
  color: 0xff0050,
  domainsSummary: "tiktok.com, vm/vt.tiktok.com",
  supportsVideo: true,
  canHandle: canHandleTikTok,
  fetch: fetchTikTok,
};
