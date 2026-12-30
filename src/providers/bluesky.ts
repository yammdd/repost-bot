/** Bluesky extractor via AT Protocol public API + direct PDS MP4 blob retrieval. */

import { API_HEADERS, cleanUrl, parseIsoToUnix, safeFetch } from "../http.js";
import {
  CrawlError,
  type ExternalLink,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const BSKY_HOSTS = new Set(["bsky.app", "www.bsky.app"]);
const POST_RE = /^\/profile\/(?<actor>[^/]+)\/post\/(?<rkey>[A-Za-z0-9]+)/i;
const NSFW_LABELS = new Set(["porn", "sexual", "nudity", "graphic-media", "gore"]);

export function canHandleBluesky(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!BSKY_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return POST_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function extractPdsEndpoint(didDoc: Record<string, unknown>): string | null {
  const services = Array.isArray(didDoc.service) ? didDoc.service : [];
  for (const svc of services) {
    if (!svc || typeof svc !== "object") continue;
    const s = svc as Record<string, unknown>;
    if (
      (s.id === "#atproto_pds" || s.type === "AtprotoPersonalDataServer") &&
      typeof s.serviceEndpoint === "string" &&
      s.serviceEndpoint.startsWith("https://")
    ) {
      return s.serviceEndpoint.replace(/\/+$/, "");
    }
  }
  return null;
}

async function resolveDidToPds(did: string): Promise<string | null> {
  try {
    if (did.startsWith("did:plc:")) {
      const resp = await safeFetch(`https://plc.directory/${encodeURIComponent(did)}`, {
        headers: API_HEADERS,
        maxBytes: 200_000,
        timeoutMs: 6_000,
      });
      if (resp.status === 200) {
        return extractPdsEndpoint(resp.json<Record<string, unknown>>());
      }
    } else if (did.startsWith("did:web:")) {
      const host = did.slice(8);
      if (host && host.includes(".") && !host.includes("/")) {
        const resp = await safeFetch(`https://${host}/.well-known/did.json`, {
          headers: API_HEADERS,
          maxBytes: 200_000,
          timeoutMs: 6_000,
        });
        if (resp.status === 200) {
          return extractPdsEndpoint(resp.json<Record<string, unknown>>());
        }
      }
    }
  } catch {
    // Non-fatal; caller falls back to thumbnail
  }
  return null;
}

function findVideoBlobCid(recordEmbed: unknown): string | null {
  if (!recordEmbed || typeof recordEmbed !== "object") return null;
  const e = recordEmbed as Record<string, unknown>;
  if (e.$type === "app.bsky.embed.video") {
    const vid = e.video as Record<string, unknown> | undefined;
    const ref = vid?.ref as Record<string, unknown> | undefined;
    if (typeof ref?.$link === "string") return ref.$link;
  }
  if (e.$type === "app.bsky.embed.recordWithMedia") {
    return findVideoBlobCid(e.media);
  }
  return null;
}

function hasNsfwLabel(labels: unknown): boolean {
  if (!Array.isArray(labels)) return false;
  return labels.some((l) => {
    const val = typeof l === "object" && l ? String((l as Record<string, unknown>).val ?? "") : "";
    return NSFW_LABELS.has(val.toLowerCase());
  });
}

function extractEmbed(
  embed: unknown,
  sourceUrl: string,
  depth = 0,
): {
  images: MediaImage[];
  videoThumb?: string;
  videoDims?: { width?: number; height?: number };
  videoAlt?: string;
  externalLink?: ExternalLink;
  sharedPost?: PostData;
} {
  const images: MediaImage[] = [];
  let videoThumb: string | undefined;
  let videoDims: { width?: number; height?: number } | undefined;
  let videoAlt: string | undefined;
  let externalLink: ExternalLink | undefined;
  let sharedPost: PostData | undefined;

  if (!embed || typeof embed !== "object") {
    return { images };
  }
  const e = embed as Record<string, unknown>;
  const etype = typeof e.$type === "string" ? e.$type : "";

  if (etype === "app.bsky.embed.images#view" && Array.isArray(e.images)) {
    for (const img of e.images) {
      if (!img || typeof img !== "object") continue;
      const obj = img as Record<string, unknown>;
      if (typeof obj.fullsize === "string") {
        const aspect = (obj.aspectRatio ?? {}) as Record<string, unknown>;
        images.push({
          url: obj.fullsize,
          width: typeof aspect.width === "number" ? aspect.width : undefined,
          height: typeof aspect.height === "number" ? aspect.height : undefined,
          alt: typeof obj.alt === "string" ? obj.alt : undefined,
        });
      }
    }
  } else if (etype === "app.bsky.embed.video#view") {
    videoThumb = typeof e.thumbnail === "string" ? e.thumbnail : undefined;
    videoAlt = typeof e.alt === "string" ? e.alt : undefined;
    const aspect = (e.aspectRatio ?? {}) as Record<string, unknown>;
    videoDims = {
      width: typeof aspect.width === "number" ? aspect.width : undefined,
      height: typeof aspect.height === "number" ? aspect.height : undefined,
    };
  } else if (etype === "app.bsky.embed.external#view") {
    const ext = (e.external ?? {}) as Record<string, unknown>;
    if (typeof ext.uri === "string" && ext.uri.startsWith("http")) {
      externalLink = {
        url: cleanUrl(ext.uri),
        title: typeof ext.title === "string" ? ext.title : undefined,
      };
      if (typeof ext.thumb === "string" && ext.thumb.startsWith("http")) {
        images.push({ url: ext.thumb });
      }
    }
  } else if (etype === "app.bsky.embed.record#view" && depth === 0) {
    const rec = e.record as Record<string, unknown> | undefined;
    if (rec?.$type === "app.bsky.embed.record#viewRecord") {
      sharedPost = parseViewRecord(rec, sourceUrl);
    }
  } else if (etype === "app.bsky.embed.recordWithMedia#view") {
    const media = extractEmbed(e.media, sourceUrl, depth);
    images.push(...media.images);
    videoThumb = media.videoThumb;
    videoDims = media.videoDims;
    videoAlt = media.videoAlt;
    externalLink = media.externalLink;
    if (depth === 0) {
      const rec = (e.record as Record<string, unknown> | undefined)?.record as
        | Record<string, unknown>
        | undefined;
      if (rec?.$type === "app.bsky.embed.record#viewRecord") {
        sharedPost = parseViewRecord(rec, sourceUrl);
      }
    }
  }

  return { images, videoThumb, videoDims, videoAlt, externalLink, sharedPost };
}

function parseViewRecord(rec: Record<string, unknown>, sourceUrl: string): PostData {
  const author = (rec.author ?? {}) as Record<string, unknown>;
  const handle = typeof author.handle === "string" ? author.handle : undefined;
  const val = (rec.value ?? {}) as Record<string, unknown>;
  const embeds = Array.isArray(rec.embeds) ? rec.embeds : [];
  const imgs: MediaImage[] = [];
  for (const emb of embeds) {
    imgs.push(...extractEmbed(emb, sourceUrl, 1).images);
  }
  return {
    platform: "bluesky",
    sourceUrl,
    finalUrl: sourceUrl,
    authorName: (typeof author.displayName === "string" ? author.displayName : undefined) ?? handle,
    authorHandle: handle ? `@${handle}` : undefined,
    authorUrl: handle ? `https://bsky.app/profile/${handle}` : undefined,
    authorAvatar: typeof author.avatar === "string" ? author.avatar : undefined,
    createdAtUnix: parseIsoToUnix(
      (typeof val.createdAt === "string" ? val.createdAt : undefined) ??
        (typeof rec.indexedAt === "string" ? rec.indexedAt : undefined),
    ),
    text: typeof val.text === "string" && val.text.trim() ? val.text.trim() : undefined,
    images: imgs,
    videos: [],
    totalMediaCount: imgs.length || undefined,
    stats: {},
    extractor: "bsky_public_api",
  };
}

export async function parseBlueskyPost(
  post: Record<string, unknown>,
  sourceUrl: string,
  fallbackActor: string,
  rkey: string,
  resolvePds: (did: string) => Promise<string | null> = resolveDidToPds,
): Promise<PostData> {
  const author = (post.author ?? {}) as Record<string, unknown>;
  const handle = typeof author.handle === "string" ? author.handle : fallbackActor;
  const did = typeof author.did === "string" ? author.did : undefined;
  const record = (post.record ?? {}) as Record<string, unknown>;

  const extracted = extractEmbed(post.embed, sourceUrl);
  const videos: MediaVideo[] = [];

  const videoCid = findVideoBlobCid(record.embed);
  if (videoCid && did) {
    const pds = await resolvePds(did);
    if (pds) {
      videos.push({
        url: `${pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(videoCid)}`,
        width: extracted.videoDims?.width,
        height: extracted.videoDims?.height,
        thumbnailUrl: extracted.videoThumb,
        alt: extracted.videoAlt,
        mimeType: "video/mp4",
        hasAudio: true,
      });
    } else if (extracted.videoThumb) {
      extracted.images.push({ url: extracted.videoThumb, alt: extracted.videoAlt });
    }
  } else if (extracted.videoThumb) {
    extracted.images.push({ url: extracted.videoThumb, alt: extracted.videoAlt });
  }

  const reposts = typeof post.repostCount === "number" ? post.repostCount : undefined;
  const quotes = typeof post.quoteCount === "number" ? post.quoteCount : undefined;
  const shares =
    reposts !== undefined || quotes !== undefined ? (reposts ?? 0) + (quotes ?? 0) : undefined;
  const permalink = `https://bsky.app/profile/${handle}/post/${rkey}`;

  return {
    platform: "bluesky",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: rkey,
    authorName: (typeof author.displayName === "string" ? author.displayName : undefined) ?? handle,
    authorHandle: `@${handle}`,
    authorUrl: `https://bsky.app/profile/${handle}`,
    authorAvatar: typeof author.avatar === "string" ? author.avatar : undefined,
    createdAtUnix: parseIsoToUnix(
      (typeof record.createdAt === "string" ? record.createdAt : undefined) ??
        (typeof post.indexedAt === "string" ? post.indexedAt : undefined),
    ),
    text: typeof record.text === "string" && record.text.trim() ? record.text.trim() : undefined,
    images: extracted.images,
    videos,
    totalMediaCount: extracted.images.length + videos.length || undefined,
    isNsfw: hasNsfwLabel(post.labels),
    externalLink: extracted.externalLink,
    sharedPost: extracted.sharedPost,
    stats: {
      reactions: typeof post.likeCount === "number" ? post.likeCount : undefined,
      comments: typeof post.replyCount === "number" ? post.replyCount : undefined,
      shares,
    },
    extractor: "bsky_public_api",
  };
}

async function fetchBluesky(url: string): Promise<PostData> {
  const match = POST_RE.exec(new URL(url).pathname);
  if (!match?.groups) {
    throw new CrawlError(`Not a valid Bluesky post URL: ${url}`, "parse_failed");
  }
  const { actor, rkey } = match.groups;
  const atUri = `at://${actor}/app.bsky.feed.post/${rkey}`;
  const apiUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=0&parentHeight=0`;

  const resp = await safeFetch(apiUrl, { headers: API_HEADERS, maxBytes: 2_000_000 });
  if (resp.status === 400 || resp.status === 404) {
    throw new CrawlError("Bluesky post not found or unavailable.", "not_found");
  }
  if (resp.status !== 200) {
    throw new CrawlError(`Bluesky API returned HTTP ${resp.status}`, "http_error");
  }

  const payload = resp.json<Record<string, unknown>>();
  const post = (payload.thread as Record<string, unknown> | undefined)?.post;
  if (!post || typeof post !== "object") {
    throw new CrawlError("Bluesky payload missing post node.", "parse_failed");
  }

  return await parseBlueskyPost(post as Record<string, unknown>, url, actor, rkey);
}

export const blueskyProvider: PlatformProvider = {
  name: "bluesky",
  label: "Bluesky",
  color: 0x0085ff,
  domainsSummary: "bsky.app",
  supportsVideo: true,
  canHandle: canHandleBluesky,
  fetch: fetchBluesky,
};
