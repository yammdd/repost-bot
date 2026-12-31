/** Instagram extractor (Post/Reel/Carousel) via embed JSON + kkinstagram/vxinstagram OG fallback. */

import {
  BROWSER_HEADERS,
  cleanUrl,
  DISCORD_BOT_UA,
  decodeHtmlEntities,
  extractJsonAfter,
  extractMetaTags,
  safeFetch,
  stripHtmlTags,
} from "../http.js";
import {
  CrawlError,
  type DashVideoVariant,
  type FetchContext,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const IG_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "ddinstagram.com",
  "kkinstagram.com",
  "vxinstagram.com",
]);

const POST_RE = /^\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/(?<code>[A-Za-z0-9_-]+)/i;
const SHARE_RE = /^\/share\/(?:p|reel|reels)?\/?(?<code>[A-Za-z0-9_-]+)/i;

export function extractInstagramCode(
  rawUrl: string,
): { code: string; isReel: boolean; isShare: boolean } | null {
  try {
    const parsed = new URL(rawUrl);
    if (!IG_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const m = POST_RE.exec(parsed.pathname);
    if (m?.groups?.code) {
      return {
        code: m.groups.code,
        isReel: /\/reels?\//i.test(parsed.pathname),
        isShare: false,
      };
    }
    const sm = SHARE_RE.exec(parsed.pathname);
    if (sm?.groups?.code) {
      return {
        code: sm.groups.code,
        isReel: /\/reel/i.test(parsed.pathname),
        isShare: true,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function canHandleInstagram(rawUrl: string): boolean {
  return extractInstagramCode(rawUrl) !== null;
}

function unescapeIgJsonUrl(raw: string): string {
  return decodeHtmlEntities(raw.replace(/\\\//g, "/").replace(/\\u0026/g, "&"));
}

function pickBestInstagramVideo(node: Record<string, unknown>): MediaVideo | null {
  const versions = Array.isArray(node.video_versions) ? node.video_versions : [];
  const ranked = versions
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === "object"))
    .filter((v) => typeof v.url === "string" && (v.url as string).startsWith("http"))
    .map((v) => {
      const width = typeof v.width === "number" ? v.width : 0;
      const height = typeof v.height === "number" ? v.height : 0;
      return { url: v.url as string, width, height, area: width * height };
    })
    .sort((a, b) => b.area - a.area);

  const dims = (node.dimensions ?? {}) as Record<string, unknown>;
  const thumb = typeof node.display_url === "string" ? node.display_url : undefined;
  const duration =
    typeof node.video_duration === "number" && node.video_duration > 0
      ? Math.round(node.video_duration)
      : undefined;
  if (ranked.length > 0) {
    const best = ranked[0];
    const alts: DashVideoVariant[] = ranked
      .filter((v) => v.url !== best.url)
      .map((v) => ({ url: v.url, width: v.width || undefined, height: v.height || undefined }));
    if (typeof node.video_url === "string" && node.video_url !== best.url && !alts.some((a) => a.url === node.video_url)) {
      alts.push({ url: node.video_url });
    }
    return {
      url: best.url,
      fallbackUrl: alts[0]?.url,
      fallbackVariants: alts.length > 0 ? alts : undefined,
      width: best.width || (typeof dims.width === "number" ? dims.width : undefined),
      height: best.height || (typeof dims.height === "number" ? dims.height : undefined),
      duration,
      thumbnailUrl: thumb,
      mimeType: "video/mp4",
      hasAudio: true,
    };
  }
  if (typeof node.video_url === "string" && node.video_url.startsWith("http")) {
    return {
      url: node.video_url,
      width: typeof dims.width === "number" ? dims.width : undefined,
      height: typeof dims.height === "number" ? dims.height : undefined,
      duration,
      thumbnailUrl: thumb,
      mimeType: "video/mp4",
      hasAudio: true,
    };
  }
  return null;
}

export function parseInstagramEmbedHtml(
  html: string,
  sourceUrl: string,
  code: string,
): PostData | null {
  const gqlObj = extractJsonAfter(html, '"gql_data":');
  const media =
    (gqlObj as Record<string, unknown> | null)?.shortcode_media ??
    extractJsonAfter(html, '"shortcode_media":');

  if (media && typeof media === "object") {
    const m = media as Record<string, unknown>;
    const owner = (m.owner ?? {}) as Record<string, unknown>;
    const username = typeof owner.username === "string" ? owner.username : undefined;
    const fullName = typeof owner.full_name === "string" ? owner.full_name : username;
    const avatar =
      typeof owner.profile_pic_url === "string" ? owner.profile_pic_url : undefined;

    const captionEdges = ((m.edge_media_to_caption as Record<string, unknown> | undefined)
      ?.edges ?? []) as Array<Record<string, unknown>>;
    const textRaw = ((captionEdges[0]?.node as Record<string, unknown> | undefined)?.text ??
      "") as string;

    const images: MediaImage[] = [];
    const videos: MediaVideo[] = [];
    const sidecarEdges = ((m.edge_sidecar_to_children as Record<string, unknown> | undefined)
      ?.edges ?? []) as Array<Record<string, unknown>>;

    if (sidecarEdges.length > 0) {
      for (const edge of sidecarEdges) {
        const node = edge?.node as Record<string, unknown> | undefined;
        if (!node) continue;
        const vid = node.is_video === true || Array.isArray(node.video_versions)
          ? pickBestInstagramVideo(node)
          : null;
        if (vid) {
          videos.push(vid);
        } else if (typeof node.display_url === "string") {
          const dims = (node.dimensions ?? {}) as Record<string, unknown>;
          images.push({
            url: node.display_url,
            width: typeof dims.width === "number" ? dims.width : undefined,
            height: typeof dims.height === "number" ? dims.height : undefined,
          });
        }
      }
    } else if (m.is_video === true || Array.isArray(m.video_versions)) {
      const vid = pickBestInstagramVideo(m);
      if (vid) {
        videos.push(vid);
      } else if (typeof m.display_url === "string") {
        const dims = (m.dimensions ?? {}) as Record<string, unknown>;
        images.push({
          url: m.display_url,
          width: typeof dims.width === "number" ? dims.width : undefined,
          height: typeof dims.height === "number" ? dims.height : undefined,
        });
      }
    } else if (typeof m.display_url === "string") {
      const dims = (m.dimensions ?? {}) as Record<string, unknown>;
      images.push({
        url: m.display_url,
        width: typeof dims.width === "number" ? dims.width : undefined,
        height: typeof dims.height === "number" ? dims.height : undefined,
      });
    }

    if (images.length > 0 || videos.length > 0) {
      const likeCount = (m.edge_media_preview_like as Record<string, unknown> | undefined)?.count;
      const commentCount = (m.edge_media_to_comment as Record<string, unknown> | undefined)?.count;
      const permalink = `https://www.instagram.com/${m.is_video ? "reel" : "p"}/${code}/`;
      return {
        platform: "instagram",
        sourceUrl,
        finalUrl: permalink,
        permalinkUrl: permalink,
        postId: code,
        authorName: fullName,
        authorHandle: username ? `@${username}` : undefined,
        authorUrl: username ? `https://www.instagram.com/${username}/` : undefined,
        authorAvatar: avatar,
        createdAtUnix:
          typeof m.taken_at_timestamp === "number" ? m.taken_at_timestamp : undefined,
        text: textRaw.trim() || undefined,
        images,
        videos,
        totalMediaCount: images.length + videos.length,
        stats: {
          reactions: typeof likeCount === "number" ? likeCount : undefined,
          comments: typeof commentCount === "number" ? commentCount : undefined,
        },
        extractor: "instagram_embed_json",
      };
    }
  }

  // Fallback: direct video_url or display_url regex inside embed HTML
  const videoMatch = /"video_url":"(https:[^"]+)"/.exec(html);
  const imgMatch = /class="EmbeddedMediaImage"[^>]*src="([^"]+)"/i.exec(html);
  const captionMatch = /class="Caption"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const userMatch = /class="UsernameText"[^>]*>([^<]+)<\/span>/i.exec(html);

  const videos: MediaVideo[] = videoMatch
    ? [{
        url: unescapeIgJsonUrl(videoMatch[1]),
        thumbnailUrl: imgMatch ? decodeHtmlEntities(imgMatch[1]) : undefined,
        mimeType: "video/mp4",
        hasAudio: true,
      }]
    : [];
  const images: MediaImage[] =
    videos.length === 0 && imgMatch ? [{ url: decodeHtmlEntities(imgMatch[1]) }] : [];

  if (images.length === 0 && videos.length === 0) return null;
  const username = userMatch ? decodeHtmlEntities(userMatch[1]).trim() : undefined;
  return {
    platform: "instagram",
    sourceUrl,
    finalUrl: `https://www.instagram.com/p/${code}/`,
    permalinkUrl: `https://www.instagram.com/p/${code}/`,
    postId: code,
    authorName: username ?? "Instagram",
    authorHandle: username ? `@${username}` : undefined,
    authorUrl: username ? `https://www.instagram.com/${username}/` : undefined,
    text: captionMatch ? stripHtmlTags(captionMatch[1]) || undefined : undefined,
    images,
    videos,
    totalMediaCount: images.length + videos.length,
    stats: {},
    extractor: "instagram_embed_html",
  };
}

function parseInstagramOgTitle(rawTitle?: string): {
  authorName: string;
  authorHandle?: string;
  authorUrl?: string;
  caption?: string;
} {
  const title = rawTitle?.trim() ?? "";
  if (!title) return { authorName: "Instagram" };

  let m = /^(.+?)\s*\(@([A-Za-z0-9._]+)\)\s*(?:on|•)\s*Instagram(?::\s*["“]?([\s\S]*?)["”]?)?$/i.exec(title);
  if (m) {
    return {
      authorName: m[1].trim() || `@${m[2]}`,
      authorHandle: `@${m[2]}`,
      authorUrl: `https://www.instagram.com/${m[2]}/`,
      caption: m[3]?.trim() || undefined,
    };
  }

  m = /^@([A-Za-z0-9._]+)\s+on\s+Instagram(?::\s*["“]?([\s\S]*?)["”]?)?$/i.exec(title);
  if (m) {
    return {
      authorName: `@${m[1]}`,
      authorHandle: `@${m[1]}`,
      authorUrl: `https://www.instagram.com/${m[1]}/`,
      caption: m[2]?.trim() || undefined,
    };
  }

  m = /^(.+?)\s+on\s+Instagram(?::\s*["“]?([\s\S]*?)["”]?)?$/i.exec(title);
  if (m) {
    return {
      authorName: m[1].trim() || "Instagram",
      caption: m[2]?.trim() || undefined,
    };
  }

  if (title.length <= 80 && !title.includes("\n")) {
    return { authorName: title };
  }
  return { authorName: "Instagram", caption: title };
}

export function parseInstagramProxyOg(
  html: string,
  sourceUrl: string,
  code: string,
  extractor: string,
): PostData | null {
  const { first, all } = extractMetaTags(html);
  const ogVideo = first["og:video:secure_url"] ?? first["og:video"] ?? first["og:video:url"];
  const ogImages = (all["og:image"] ?? []).filter((u) => u.startsWith("http"));
  const parsedTitle = parseInstagramOgTitle(first["og:title"] ?? first["twitter:title"]);
  const desc = (first["og:description"] ?? first["description"] ?? "").trim();
  const titleCaption = parsedTitle.caption ?? "";
  const bestText =
    !desc || (/(?:\.{3}|…)\s*$/.test(desc) && titleCaption.length > desc.length)
      ? titleCaption || desc || undefined
      : desc;
  if (!ogVideo && ogImages.length === 0 && !bestText) return null;

  const videos: MediaVideo[] =
    ogVideo && ogVideo.startsWith("http")
      ? [{ url: ogVideo, thumbnailUrl: ogImages[0], mimeType: "video/mp4", hasAudio: true }]
      : [];
  const images: MediaImage[] = videos.length === 0 ? ogImages.map((u) => ({ url: u })) : [];

  return {
    platform: "instagram",
    sourceUrl,
    finalUrl: cleanUrl(`https://www.instagram.com/p/${code}/`),
    permalinkUrl: cleanUrl(`https://www.instagram.com/p/${code}/`),
    postId: code,
    authorName: parsedTitle.authorName,
    authorHandle: parsedTitle.authorHandle,
    authorUrl: parsedTitle.authorUrl,
    text: bestText,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: {},
    extractor,
  };
}

async function fetchInstagram(url: string, ctx: FetchContext): Promise<PostData> {
  let parsedInfo = extractInstagramCode(url);
  if (!parsedInfo) {
    throw new CrawlError(`Not a valid Instagram post/reel URL: ${url}`, "parse_failed");
  }

  // Resolve opaque /share/reel/<token> links to canonical shortcodes first.
  if (parsedInfo.isShare) {
    try {
      const head = await safeFetch(url, {
        method: "HEAD",
        headers: BROWSER_HEADERS,
        maxBytes: 1,
        timeoutMs: 6_000,
      });
      const resolved = extractInstagramCode(head.url);
      if (resolved && !resolved.isShare) {
        parsedInfo = resolved;
      }
    } catch {
      // Keep original code if redirect resolution fails
    }
  }

  const { code, isReel } = parsedInfo;

  // Tier 1: Direct Instagram embed/captioned endpoint (supports optional IG_COOKIE)
  try {
    const headers: Record<string, string> = { ...BROWSER_HEADERS };
    if (ctx.env.IG_COOKIE) headers.Cookie = ctx.env.IG_COOKIE;
    const resp = await safeFetch(
      `https://www.instagram.com/${isReel ? "reel" : "p"}/${code}/embed/captioned/`,
      { headers, maxBytes: 4_000_000, timeoutMs: 10_000 },
    );
    if (resp.status === 200) {
      const parsed = parseInstagramEmbedHtml(resp.text(), url, code);
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to proxy OG endpoints
  }

  // Tier 2: kkinstagram / vxinstagram OpenGraph proxy fallbacks
  const proxies: Array<[string, string]> = [
    [`https://kkinstagram.com/${isReel ? "reel" : "p"}/${code}/`, "kkinstagram_og_fallback"],
    [`https://vxinstagram.com/${isReel ? "reel" : "p"}/${code}/`, "vxinstagram_og_fallback"],
  ];

  for (const [proxyUrl, extractor] of proxies) {
    try {
      const resp = await safeFetch(proxyUrl, {
        headers: { "User-Agent": DISCORD_BOT_UA, Accept: "text/html" },
        maxBytes: 1_500_000,
        timeoutMs: 8_000,
      });
      if (resp.status === 200) {
        const parsed = parseInstagramProxyOg(resp.text(), url, code, extractor);
        if (parsed) return parsed;
      }
    } catch {
      // Try next proxy
    }
  }

  throw new CrawlError(
    "Could not extract Instagram post (Meta may be blocking this edge IP; set IG_COOKIE to improve reliability).",
    "login_required",
  );
}

export const instagramProvider: PlatformProvider = {
  name: "instagram",
  label: "Instagram",
  color: 0xe1306c,
  domainsSummary: "instagram.com/p|reel/*",
  supportsVideo: true,
  canHandle: canHandleInstagram,
  fetch: fetchInstagram,
};
