/** Reddit extractor: JSON API (i.redd.it + galleries + crossposts) with rxddit muxed video fallback. */

import {
  API_HEADERS,
  cleanUrl,
  DISCORD_BOT_UA,
  decodeHtmlEntities,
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

const REDDIT_HOSTS = new Set([
  "reddit.com",
  "www.reddit.com",
  "old.reddit.com",
  "new.reddit.com",
  "m.reddit.com",
  "np.reddit.com",
  "redd.it",
  "rxddit.com",
  "vxreddit.com",
]);

const COMMENT_RE = /^\/(?:r\/[^/]+\/)?comments\/(?<id>[a-z0-9]+)/i;
const SHARE_RE = /^\/r\/[^/]+\/s\/[A-Za-z0-9]+/i;
const SHORT_RE = /^\/(?<id>[a-z0-9]{5,10})\/?$/i;

export function canHandleReddit(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (!REDDIT_HOSTS.has(host)) return false;
    if (host === "redd.it") return SHORT_RE.test(parsed.pathname);
    return COMMENT_RE.test(parsed.pathname) || SHARE_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function extractRedditPostId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "redd.it") {
      return SHORT_RE.exec(parsed.pathname)?.groups?.id ?? null;
    }
    return COMMENT_RE.exec(parsed.pathname)?.groups?.id ?? null;
  } catch {
    return null;
  }
}

function extractGalleryImages(post: Record<string, unknown>): MediaImage[] {
  const images: MediaImage[] = [];
  const gallery = post.gallery_data as Record<string, unknown> | undefined;
  const meta = post.media_metadata as Record<string, unknown> | undefined;
  if (!gallery || !meta || !Array.isArray(gallery.items)) return images;

  for (const item of gallery.items) {
    if (!item || typeof item !== "object") continue;
    const mediaId = String((item as Record<string, unknown>).media_id ?? "");
    const caption = (item as Record<string, unknown>).caption;
    const m = meta[mediaId] as Record<string, unknown> | undefined;
    if (!m || m.status !== "valid") continue;
    const s = m.s as Record<string, unknown> | undefined;
    const rawUrl =
      (typeof s?.u === "string" ? s.u : undefined) ??
      (typeof s?.gif === "string" ? s.gif : undefined);
    if (!rawUrl) continue;
    const url = decodeHtmlEntities(rawUrl);
    images.push({
      url,
      width: typeof s?.x === "number" ? s.x : undefined,
      height: typeof s?.y === "number" ? s.y : undefined,
      alt: typeof caption === "string" && caption.trim() ? caption.trim() : undefined,
      mediaId,
    });
  }
  return images;
}

export interface RedditDashStreams {
  videos: DashVideoVariant[];
  audioUrl?: string;
}

function parseXmlAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i");
  const m = re.exec(tag);
  return m?.[1] ? decodeHtmlEntities(m[1]) : undefined;
}

function parsePositiveInt(raw?: string): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function resolveRedditDashBaseUrl(fallbackOrDashUrl: string): string | null {
  try {
    const parsed = new URL(fallbackOrDashUrl);
    if (!parsed.hostname.toLowerCase().endsWith("redd.it")) return null;
    const idx = parsed.pathname.lastIndexOf("/");
    if (idx <= 0) return null;
    return `${parsed.origin}${parsed.pathname.slice(0, idx + 1)}`;
  } catch {
    return null;
  }
}

export function parseRedditDashMpd(xml: string, baseUrl: string): RedditDashStreams {
  const videoMap = new Map<string, DashVideoVariant>();
  const audioCandidates: Array<{ url: string; bitrate: number }> = [];

  const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let adaptMatch: RegExpExecArray | null;
  while ((adaptMatch = adaptRe.exec(xml)) !== null) {
    const adaptAttrs = adaptMatch[1];
    const adaptBody = adaptMatch[2];
    const adaptMime = (parseXmlAttr(adaptAttrs, "mimeType") ?? "").toLowerCase();
    const adaptContent = (parseXmlAttr(adaptAttrs, "contentType") ?? "").toLowerCase();

    const repRe = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let repMatch: RegExpExecArray | null;
    while ((repMatch = repRe.exec(adaptBody)) !== null) {
      const attrs = repMatch[1];
      const body = repMatch[2];
      const baseMatch = /<BaseURL\b[^>]*>([\s\S]*?)<\/BaseURL>/i.exec(body);
      if (!baseMatch?.[1]) continue;
      const rawRef = decodeHtmlEntities(baseMatch[1].trim());
      let resolvedUrl: string;
      try {
        resolvedUrl = new URL(rawRef, baseUrl).toString();
      } catch {
        continue;
      }
      if (!resolvedUrl.startsWith("http")) continue;

      const mime = (parseXmlAttr(attrs, "mimeType") ?? adaptMime).toLowerCase();
      const codecs = parseXmlAttr(attrs, "codecs");
      const width = parsePositiveInt(parseXmlAttr(attrs, "width"));
      const height = parsePositiveInt(parseXmlAttr(attrs, "height"));
      const bitrate = parsePositiveInt(parseXmlAttr(attrs, "bandwidth")) ?? 0;

      const isAudio =
        adaptContent === "audio" ||
        mime.startsWith("audio/") ||
        (codecs ?? "").toLowerCase().startsWith("mp4a") ||
        /DASH_AUDIO/i.test(rawRef);
      if (isAudio) {
        audioCandidates.push({ url: resolvedUrl, bitrate });
      } else {
        const key = resolvedUrl.split("?")[0];
        if (!videoMap.has(key)) {
          videoMap.set(key, {
            url: resolvedUrl,
            width,
            height,
            bitrate: bitrate || undefined,
            codecs,
          });
        }
      }
    }
  }

  const videos = [...videoMap.values()].sort((a, b) => {
    const areaDiff = (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0);
    if (areaDiff !== 0) return areaDiff;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  });
  audioCandidates.sort((a, b) => b.bitrate - a.bitrate);

  return {
    videos,
    audioUrl: audioCandidates[0]?.url,
  };
}

async function fetchRedditDashStreams(redditVideo: Record<string, unknown>): Promise<RedditDashStreams | undefined> {
  const dashUrl =
    typeof redditVideo.dash_url === "string"
      ? decodeHtmlEntities(redditVideo.dash_url)
      : undefined;
  const fallbackRaw =
    typeof redditVideo.fallback_url === "string"
      ? decodeHtmlEntities(redditVideo.fallback_url)
      : undefined;
  const baseUrl =
    (dashUrl ? resolveRedditDashBaseUrl(dashUrl) : null) ??
    (fallbackRaw ? resolveRedditDashBaseUrl(fallbackRaw) : null);
  const mpdUrl = dashUrl ?? (baseUrl ? `${baseUrl}DASHPlaylist.mpd` : undefined);
  if (!mpdUrl || !baseUrl) return undefined;

  try {
    const resp = await safeFetch(mpdUrl, {
      headers: API_HEADERS,
      maxBytes: 512_000,
      timeoutMs: 6_000,
    });
    if (resp.status === 200) {
      const parsed = parseRedditDashMpd(resp.text(), baseUrl);
      if (parsed.videos.length > 0 && parsed.audioUrl) return parsed;
    }
  } catch {
    // Fall back to rxddit / video-only fallback_url
  }
  return undefined;
}

function extractRedditThumbnail(post: Record<string, unknown>): string | undefined {
  const previewImages = (post.preview as Record<string, unknown> | undefined)?.images;
  if (Array.isArray(previewImages) && previewImages[0] && typeof previewImages[0] === "object") {
    const srcUrl = ((previewImages[0] as Record<string, unknown>).source as Record<string, unknown> | undefined)
      ?.url;
    if (typeof srcUrl === "string" && srcUrl.startsWith("http")) {
      return decodeHtmlEntities(srcUrl);
    }
  }
  if (typeof post.thumbnail === "string" && post.thumbnail.startsWith("http")) {
    return decodeHtmlEntities(post.thumbnail);
  }
  return undefined;
}

export function parseRedditPostData(
  post: Record<string, unknown>,
  sourceUrl: string,
  muxedVideoUrl?: string,
  depth = 0,
  dashStreams?: RedditDashStreams,
): PostData {
  const id = typeof post.id === "string" ? post.id : undefined;
  const subreddit = typeof post.subreddit === "string" ? post.subreddit : undefined;
  const author = typeof post.author === "string" ? post.author : undefined;
  const title = typeof post.title === "string" ? post.title.trim() : "";
  const selftext = typeof post.selftext === "string" ? post.selftext.trim() : "";
  const permalinkPath = typeof post.permalink === "string" ? post.permalink : undefined;
  const permalink = permalinkPath
    ? `https://www.reddit.com${permalinkPath}`
    : cleanUrl(sourceUrl);

  const images: MediaImage[] = [];
  const videos: MediaVideo[] = [];
  let externalLink: ExternalLink | undefined;
  let notice: string | undefined;

  if (post.is_gallery === true) {
    images.push(...extractGalleryImages(post));
  }

  const secureMedia = (post.secure_media ?? post.media) as Record<string, unknown> | undefined;
  const redditVideo = secureMedia?.reddit_video as Record<string, unknown> | undefined;
  if (post.is_video === true || redditVideo) {
    const fallbackRaw =
      typeof redditVideo?.fallback_url === "string"
        ? decodeHtmlEntities(redditVideo.fallback_url)
        : undefined;
    const width = typeof redditVideo?.width === "number" ? redditVideo.width : undefined;
    const height = typeof redditVideo?.height === "number" ? redditVideo.height : undefined;
    const duration = typeof redditVideo?.duration === "number" ? redditVideo.duration : undefined;
    const thumbnailUrl = extractRedditThumbnail(post);

    if (dashStreams && dashStreams.videos.length > 0 && dashStreams.audioUrl) {
      const top = dashStreams.videos[0];
      videos.push({
        url: top.url,
        audioUrl: dashStreams.audioUrl,
        dashVariants: dashStreams.videos,
        fallbackUrl: muxedVideoUrl && muxedVideoUrl.startsWith("http") ? muxedVideoUrl : undefined,
        width: top.width ?? width,
        height: top.height ?? height,
        bitrate: top.bitrate,
        duration,
        thumbnailUrl,
        mimeType: "video/mp4",
        hasAudio: true,
      });
    } else if (muxedVideoUrl && muxedVideoUrl.startsWith("http")) {
      videos.push({
        url: muxedVideoUrl,
        fallbackUrl: fallbackRaw,
        width,
        height,
        duration,
        thumbnailUrl,
        mimeType: "video/mp4",
        hasAudio: true,
      });
    } else if (fallbackRaw) {
      videos.push({
        url: fallbackRaw,
        width,
        height,
        duration,
        thumbnailUrl,
        mimeType: "video/mp4",
        hasAudio: false,
      });
      notice = "Reddit source serves split DASH audio; video plays muted if mux proxy is unavailable.";
    }
  } else if (typeof post.url_overridden_by_dest === "string") {
    const dest = decodeHtmlEntities(post.url_overridden_by_dest);
    if (images.length === 0 && /\.(?:jpe?g|png|gif|webp)(?:\?|$)/i.test(dest)) {
      images.push({ url: dest });
    } else if (images.length === 0 && dest.includes("i.redd.it/")) {
      images.push({ url: dest });
    } else if (images.length === 0 && /\.(?:mp4)(?:\?|$)/i.test(dest)) {
      videos.push({ url: dest, mimeType: "video/mp4", hasAudio: true });
    } else if (
      dest.startsWith("http") &&
      !dest.includes("reddit.com/gallery/") &&
      !dest.includes("v.redd.it/")
    ) {
      externalLink = { url: cleanUrl(dest), title: typeof post.domain === "string" ? post.domain : undefined };
    }
  }

  let sharedPost: PostData | undefined;
  const crossposts = Array.isArray(post.crosspost_parent_list) ? post.crosspost_parent_list : [];
  if (depth === 0 && crossposts.length > 0 && typeof crossposts[0] === "object" && crossposts[0]) {
    sharedPost = parseRedditPostData(
      crossposts[0] as Record<string, unknown>,
      sourceUrl,
      muxedVideoUrl,
      1,
      dashStreams,
    );
  }

  const text = [title ? `**${title}**` : "", selftext].filter(Boolean).join("\n\n") || undefined;

  return {
    platform: "reddit",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: id,
    authorName: author ? `u/${author}` : "Reddit user",
    authorUrl: author && author !== "[deleted]" ? `https://www.reddit.com/user/${author}` : undefined,
    groupName: subreddit ? `r/${subreddit}` : undefined,
    groupUrl: subreddit ? `https://www.reddit.com/r/${subreddit}` : undefined,
    createdAtUnix: typeof post.created_utc === "number" ? Math.floor(post.created_utc) : undefined,
    text,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    isNsfw: post.over_18 === true || post.spoiler === true,
    externalLink,
    sharedPost,
    stats: {
      reactions: typeof post.score === "number" ? post.score : undefined,
      comments: typeof post.num_comments === "number" ? post.num_comments : undefined,
    },
    notice,
    extractor: "reddit_json_api",
  };
}

export function parseRxdditOgHtml(html: string, sourceUrl: string, postId?: string): PostData | null {
  const { first, all } = extractMetaTags(html);
  const ogVideo = first["og:video:secure_url"] ?? first["og:video"] ?? first["og:video:url"];
  const ogImages = (all["og:image"] ?? []).filter((u) => u.startsWith("http"));
  const title = first["og:title"] ?? first["twitter:title"];
  const desc = first["og:description"] ?? first["description"];
  if (!ogVideo && ogImages.length === 0 && !desc) return null;

  const videos: MediaVideo[] = ogVideo && ogVideo.startsWith("http")
    ? [{ url: ogVideo, thumbnailUrl: ogImages[0], mimeType: "video/mp4", hasAudio: true }]
    : [];
  const images: MediaImage[] =
    videos.length === 0 ? ogImages.map((u) => ({ url: u })) : [];

  return {
    platform: "reddit",
    sourceUrl,
    finalUrl: postId ? `https://www.reddit.com/comments/${postId}` : cleanUrl(sourceUrl),
    permalinkUrl: postId ? `https://www.reddit.com/comments/${postId}` : cleanUrl(sourceUrl),
    postId,
    authorName: first["og:site_name"] || "Reddit",
    text: [title ? `**${title}**` : "", desc ?? ""].filter(Boolean).join("\n\n") || undefined,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: {},
    extractor: "rxddit_og_fallback",
  };
}

async function fetchRxdditOgVideo(postId: string): Promise<string | undefined> {
  try {
    const resp = await safeFetch(`https://rxddit.com/comments/${postId}`, {
      headers: { "User-Agent": DISCORD_BOT_UA, Accept: "text/html" },
      maxBytes: 1_000_000,
      timeoutMs: 8_000,
    });
    if (resp.status === 200) {
      const { first } = extractMetaTags(resp.text());
      const v = first["og:video:secure_url"] ?? first["og:video"] ?? first["og:video:url"];
      if (v && v.startsWith("http")) return v;
    }
  } catch {
    // Fallback to DASH video-only URL
  }
  return undefined;
}

async function fetchReddit(url: string): Promise<PostData> {
  let postId = extractRedditPostId(url);
  if (!postId && SHARE_RE.test(new URL(url).pathname)) {
    const resolved = await safeFetch(url, {
      method: "HEAD",
      headers: API_HEADERS,
      maxBytes: 1,
      timeoutMs: 8_000,
    }).catch(() => null);
    if (resolved) postId = extractRedditPostId(resolved.url);
  }
  if (!postId) {
    throw new CrawlError("Could not resolve Reddit post ID.", "parse_failed");
  }

  try {
    const resp = await safeFetch(
      `https://www.reddit.com/comments/${postId}.json?raw_json=1`,
      {
        headers: API_HEADERS,
        maxBytes: 3_000_000,
        timeoutMs: 10_000,
      },
    );
    if (resp.status === 404) {
      throw new CrawlError("Reddit post not found.", "not_found");
    }
    if (resp.status === 200) {
      const listings = resp.json<Array<Record<string, unknown>>>();
      const children = (listings[0]?.data as Record<string, unknown> | undefined)?.children;
      const post = Array.isArray(children)
        ? ((children[0] as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined)
        : undefined;
      if (post) {
        const directMedia = (post.secure_media ?? post.media) as Record<string, unknown> | undefined;
        const crossposts = Array.isArray(post.crosspost_parent_list) ? post.crosspost_parent_list : [];
        const crosspost =
          crossposts.length > 0 && typeof crossposts[0] === "object" && crossposts[0]
            ? (crossposts[0] as Record<string, unknown>)
            : undefined;
        const crossMedia = (crosspost?.secure_media ?? crosspost?.media) as
          | Record<string, unknown>
          | undefined;
        const redditVideo = (directMedia?.reddit_video ?? crossMedia?.reddit_video) as
          | Record<string, unknown>
          | undefined;

        let muxed: string | undefined;
        let dashStreams: RedditDashStreams | undefined;
        if (post.is_video === true || crosspost?.is_video === true || redditVideo) {
          [dashStreams, muxed] = await Promise.all([
            redditVideo ? fetchRedditDashStreams(redditVideo) : Promise.resolve(undefined),
            fetchRxdditOgVideo(postId),
          ]);
        }
        return parseRedditPostData(post, url, muxed, 0, dashStreams);
      }
    }
  } catch (err) {
    if (err instanceof CrawlError && err.reason === "not_found") throw err;
  }

  // Fallback to rxddit OpenGraph (bypasses Reddit 403 on cloud edge IPs)
  const rxResp = await safeFetch(`https://rxddit.com/comments/${postId}`, {
    headers: { "User-Agent": DISCORD_BOT_UA, Accept: "text/html" },
    maxBytes: 1_500_000,
    timeoutMs: 10_000,
  });
  if (rxResp.status === 200) {
    const parsed = parseRxdditOgHtml(rxResp.text(), url, postId);
    if (parsed) return parsed;
  }

  throw new CrawlError("Could not extract Reddit post.", "parse_failed");
}

export const redditProvider: PlatformProvider = {
  name: "reddit",
  label: "Reddit",
  color: 0xff4500,
  domainsSummary: "reddit.com, redd.it",
  supportsVideo: true,
  canHandle: canHandleReddit,
  fetch: fetchReddit,
};
