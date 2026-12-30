/** Pixiv extractor via Ajax API (original full-res images + Referer) with Phixiv fallback. */

import { API_HEADERS, parseIsoToUnix, safeFetch, stripHtmlTags } from "../http.js";
import {
  CrawlError,
  type MediaImage,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const PIXIV_HOSTS = new Set(["pixiv.net", "www.pixiv.net", "touch.pixiv.net", "phixiv.net", "www.phixiv.net"]);
const ARTWORK_RE = /^\/(?:[a-z]{2}\/)?artworks\/(?<id>\d+)/i;
const PIXIV_REFERER_HEADERS = { Referer: "https://www.pixiv.net/" };

export function extractPixivId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!PIXIV_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const m = ARTWORK_RE.exec(parsed.pathname);
    if (m?.groups?.id) return m.groups.id;
    if (parsed.pathname.toLowerCase().includes("member_illust.php")) {
      const id = parsed.searchParams.get("illust_id");
      if (id && /^\d+$/.test(id)) return id;
    }
  } catch {
    return null;
  }
  return null;
}

export function canHandlePixiv(rawUrl: string): boolean {
  return extractPixivId(rawUrl) !== null;
}

export function parsePixivAjaxPayload(
  info: Record<string, unknown>,
  pages: Array<Record<string, unknown>> | null,
  sourceUrl: string,
  illustId: string,
): PostData {
  const images: MediaImage[] = [];
  if (pages && pages.length > 0) {
    for (const page of pages) {
      const urls = (page.urls ?? {}) as Record<string, unknown>;
      const orig =
        (typeof urls.original === "string" ? urls.original : undefined) ??
        (typeof urls.regular === "string" ? urls.regular : undefined);
      if (orig && orig.startsWith("http")) {
        images.push({
          url: orig,
          width: typeof page.width === "number" ? page.width : undefined,
          height: typeof page.height === "number" ? page.height : undefined,
          headers: PIXIV_REFERER_HEADERS,
        });
      }
    }
  } else {
    const urls = (info.urls ?? {}) as Record<string, unknown>;
    const orig =
      (typeof urls.original === "string" ? urls.original : undefined) ??
      (typeof urls.regular === "string" ? urls.regular : undefined);
    if (orig && orig.startsWith("http")) {
      images.push({
        url: orig,
        width: typeof info.width === "number" ? info.width : undefined,
        height: typeof info.height === "number" ? info.height : undefined,
        headers: PIXIV_REFERER_HEADERS,
      });
    }
  }

  const title = typeof info.title === "string" ? info.title.trim() : "";
  const descRaw = typeof info.description === "string" ? info.description : "";
  const desc = descRaw ? stripHtmlTags(descRaw) : "";
  const text = [title ? `**${title}**` : "", desc].filter(Boolean).join("\n\n") || undefined;

  const userId = info.userId !== undefined ? String(info.userId) : undefined;
  const userName = typeof info.userName === "string" ? info.userName : undefined;
  const userAccount = typeof info.userAccount === "string" ? info.userAccount : undefined;
  const xRestrict = typeof info.xRestrict === "number" ? info.xRestrict : 0;
  const illustType = typeof info.illustType === "number" ? info.illustType : 0;
  const pageCount = typeof info.pageCount === "number" ? info.pageCount : images.length;

  return {
    platform: "pixiv",
    sourceUrl,
    finalUrl: `https://www.pixiv.net/artworks/${illustId}`,
    permalinkUrl: `https://www.pixiv.net/artworks/${illustId}`,
    postId: illustId,
    authorName: userName ?? userAccount,
    authorHandle: userAccount ? `@${userAccount}` : undefined,
    authorUrl: userId ? `https://www.pixiv.net/users/${userId}` : undefined,
    createdAtUnix: parseIsoToUnix(
      typeof info.createDate === "string" ? info.createDate : undefined,
    ),
    text,
    images,
    videos: [],
    totalMediaCount: pageCount || images.length || undefined,
    isNsfw: xRestrict > 0,
    notice:
      illustType === 2
        ? "Animated Ugoira artwork: showing original cover frame (conversion requires ffmpeg)."
        : undefined,
    stats: {
      reactions: typeof info.likeCount === "number" ? info.likeCount : undefined,
      comments: typeof info.commentCount === "number" ? info.commentCount : undefined,
      shares: typeof info.bookmarkCount === "number" ? info.bookmarkCount : undefined,
      views: typeof info.viewCount === "number" ? info.viewCount : undefined,
    },
    extractor: "pixiv_ajax_api",
  };
}

export function parsePhixivPayload(
  info: Record<string, unknown>,
  sourceUrl: string,
  illustId: string,
): PostData | null {
  const imageUrls = Array.isArray(info.image_proxy_urls) ? info.image_proxy_urls : [];
  const images: MediaImage[] = imageUrls
    .filter((u): u is string => typeof u === "string" && u.startsWith("http"))
    .map((u) => ({ url: u }));

  const title = typeof info.title === "string" ? info.title.trim() : "";
  const desc = typeof info.description === "string" ? stripHtmlTags(info.description) : "";
  if (!title && images.length === 0) return null;

  const authorName = typeof info.author_name === "string" ? info.author_name : undefined;
  const authorId = info.author_id !== undefined ? String(info.author_id) : undefined;
  return {
    platform: "pixiv",
    sourceUrl,
    finalUrl: `https://www.pixiv.net/artworks/${illustId}`,
    permalinkUrl: `https://www.pixiv.net/artworks/${illustId}`,
    postId: illustId,
    authorName,
    authorUrl: authorId ? `https://www.pixiv.net/users/${authorId}` : undefined,
    createdAtUnix: parseIsoToUnix(
      typeof info.create_date === "string" ? info.create_date : undefined,
    ),
    text: [title ? `**${title}**` : "", desc].filter(Boolean).join("\n\n") || undefined,
    images,
    videos: [],
    totalMediaCount: images.length || undefined,
    isNsfw: info.x_restrict === 1 || info.x_restrict === 2 || Boolean(info.ai_generated && false),
    stats: {
      reactions: typeof info.like_count === "number" ? info.like_count : undefined,
      comments: typeof info.comment_count === "number" ? info.comment_count : undefined,
      shares: typeof info.bookmark_count === "number" ? info.bookmark_count : undefined,
      views: typeof info.view_count === "number" ? info.view_count : undefined,
    },
    extractor: "phixiv_api_fallback",
  };
}

async function fetchPixiv(url: string): Promise<PostData> {
  const illustId = extractPixivId(url);
  if (!illustId) {
    throw new CrawlError(`Not a valid Pixiv artwork URL: ${url}`, "parse_failed");
  }

  try {
    const infoResp = await safeFetch(`https://www.pixiv.net/ajax/illust/${illustId}`, {
      headers: { ...API_HEADERS, ...PIXIV_REFERER_HEADERS },
      maxBytes: 2_000_000,
    });
    if (infoResp.status === 404) {
      throw new CrawlError("Pixiv artwork not found.", "not_found");
    }
    if (infoResp.status === 200) {
      const json = infoResp.json<Record<string, unknown>>();
      if (!json.error && json.body && typeof json.body === "object") {
        const info = json.body as Record<string, unknown>;
        let pages: Array<Record<string, unknown>> | null = null;
        const pageCount = typeof info.pageCount === "number" ? info.pageCount : 1;
        if (pageCount > 1 && info.illustType !== 2) {
          try {
            const pagesResp = await safeFetch(
              `https://www.pixiv.net/ajax/illust/${illustId}/pages`,
              {
                headers: { ...API_HEADERS, ...PIXIV_REFERER_HEADERS },
                maxBytes: 2_000_000,
              },
            );
            if (pagesResp.status === 200) {
              const pJson = pagesResp.json<Record<string, unknown>>();
              if (!pJson.error && Array.isArray(pJson.body)) {
                pages = pJson.body as Array<Record<string, unknown>>;
              }
            }
          } catch {
            // Fall back to cover image from info payload
          }
        }
        return parsePixivAjaxPayload(info, pages, url, illustId);
      }
    }
  } catch (err) {
    if (err instanceof CrawlError && err.reason === "not_found") throw err;
  }

  // Fallback to Phixiv API if Pixiv challenges Cloudflare edge IPs
  const phResp = await safeFetch(`https://www.phixiv.net/api/info?id=${illustId}`, {
    headers: API_HEADERS,
    maxBytes: 1_500_000,
  });
  if (phResp.status === 200) {
    const phJson = phResp.json<Record<string, unknown>>();
    const parsed = parsePhixivPayload(phJson, url, illustId);
    if (parsed) return parsed;
  }

  throw new CrawlError("Could not extract Pixiv artwork.", "parse_failed");
}

export const pixivProvider: PlatformProvider = {
  name: "pixiv",
  label: "Pixiv",
  color: 0x0096fa,
  domainsSummary: "pixiv.net/artworks/*",
  supportsVideo: false,
  canHandle: canHandlePixiv,
  fetch: fetchPixiv,
};
