/** Twitch Clips extractor via public GraphQL (highest resolution / 4K60 MP4 + signed token). */

import { cleanUrl, extractMetaTags, parseIsoToUnix, safeFetch } from "../http.js";
import {
  CrawlError,
  type DashVideoVariant,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
} from "../types.js";

const TWITCH_GQL_ENDPOINT = "https://gql.twitch.tv/gql";
const TWITCH_PUBLIC_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const VIDEO_ACCESS_TOKEN_CLIP_HASH =
  "36b89d2507fce29e5ca551df756d27c1cfe079e2609642b4390aa4c35796eb11";

const CLIPS_HOST_RE = /^\/(?<slug>[A-Za-z0-9_-]+)/;
const CHANNEL_CLIP_RE = /^\/[^/]+\/clip\/(?<slug>[A-Za-z0-9_-]+)/i;

export function extractTwitchClipSlug(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "clips.twitch.tv") {
      const m = CLIPS_HOST_RE.exec(parsed.pathname);
      return m?.groups?.slug ?? null;
    }
    if (host === "twitch.tv" || host === "www.twitch.tv" || host === "m.twitch.tv") {
      const m = CHANNEL_CLIP_RE.exec(parsed.pathname);
      return m?.groups?.slug ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function canHandleTwitch(rawUrl: string): boolean {
  return extractTwitchClipSlug(rawUrl) !== null;
}

interface TwitchQuality {
  quality?: string;
  frameRate?: number;
  sourceURL?: string;
}

export function pickTwitchVideoSource(
  qualities: TwitchQuality[] | undefined,
  token: string,
  sig: string,
): { url: string; fallbackUrl?: string; fallbackVariants?: DashVideoVariant[]; height?: number } | null {
  const valid = (qualities ?? []).filter(
    (q): q is TwitchQuality & { sourceURL: string } =>
      typeof q?.sourceURL === "string" && q.sourceURL.startsWith("http"),
  );
  if (valid.length === 0) return null;

  const ranked = valid
    .map((q) => ({
      sourceURL: q.sourceURL,
      height: parseInt(String(q.quality ?? "0"), 10) || 0,
      fps: typeof q.frameRate === "number" ? q.frameRate : 30,
    }))
    .sort((a, b) => b.height - a.height || b.fps - a.fps);

  const sign = (sourceURL: string): string => {
    const sep = sourceURL.includes("?") ? "&" : "?";
    return `${sourceURL}${sep}sig=${encodeURIComponent(sig)}&token=${encodeURIComponent(token)}`;
  };
  const chosen = ranked[0];
  const alts: DashVideoVariant[] = ranked
    .filter((q) => q.sourceURL !== chosen.sourceURL)
    .map((q) => ({ url: sign(q.sourceURL), height: q.height || undefined }));
  return {
    url: sign(chosen.sourceURL),
    fallbackUrl: alts[0]?.url,
    fallbackVariants: alts.length > 0 ? alts : undefined,
    height: chosen.height || undefined,
  };
}

export function parseTwitchGqlResponse(
  clip: Record<string, unknown>,
  tokenClip: Record<string, unknown> | undefined,
  sourceUrl: string,
): PostData | null {
  const slug = typeof clip.slug === "string" ? clip.slug : undefined;
  const broadcaster = (clip.broadcaster ?? {}) as Record<string, unknown>;
  const game = (clip.game ?? {}) as Record<string, unknown>;
  const login = typeof broadcaster.login === "string" ? broadcaster.login : undefined;

  const accessToken = (tokenClip?.playbackAccessToken ?? {}) as Record<string, unknown>;
  const sig = typeof accessToken.signature === "string" ? accessToken.signature : "";
  const token = typeof accessToken.value === "string" ? accessToken.value : "";
  const qualities = Array.isArray(tokenClip?.videoQualities)
    ? (tokenClip.videoQualities as TwitchQuality[])
    : [];

  const videos: MediaVideo[] = [];
  const picked = sig && token ? pickTwitchVideoSource(qualities, token, sig) : null;
  if (picked) {
    videos.push({
      url: picked.url,
      fallbackUrl: picked.fallbackUrl,
      fallbackVariants: picked.fallbackVariants,
      height: picked.height,
      duration: typeof clip.durationSeconds === "number" ? clip.durationSeconds : undefined,
      thumbnailUrl: typeof clip.thumbnailURL === "string" ? clip.thumbnailURL : undefined,
      mimeType: "video/mp4",
      hasAudio: true,
    });
  } else if (typeof clip.thumbnailURL === "string") {
    const derived = clip.thumbnailURL.replace(/-preview-\d+x\d+\.jpg.*$/i, ".mp4");
    if (derived.endsWith(".mp4")) {
      videos.push({
        url: derived,
        duration: typeof clip.durationSeconds === "number" ? clip.durationSeconds : undefined,
        thumbnailUrl: clip.thumbnailURL,
        mimeType: "video/mp4",
        hasAudio: true,
      });
    }
  }

  const permalink =
    (typeof clip.url === "string" ? cleanUrl(clip.url) : undefined) ??
    (slug ? `https://clips.twitch.tv/${slug}` : cleanUrl(sourceUrl));
  const title = typeof clip.title === "string" ? clip.title.trim() : "";
  const gameName = typeof game.name === "string" ? game.name.trim() : "";

  return {
    platform: "twitch",
    sourceUrl,
    finalUrl: permalink,
    permalinkUrl: permalink,
    postId: slug,
    authorName:
      (typeof broadcaster.displayName === "string" ? broadcaster.displayName : undefined) ?? login,
    authorHandle: login ? `@${login}` : undefined,
    authorUrl: login ? `https://www.twitch.tv/${login}` : undefined,
    authorAvatar:
      typeof broadcaster.profileImageURL === "string" ? broadcaster.profileImageURL : undefined,
    createdAtUnix: parseIsoToUnix(typeof clip.createdAt === "string" ? clip.createdAt : undefined),
    text: [title, gameName ? `-# Playing ${gameName}` : ""].filter(Boolean).join("\n") || undefined,
    images: [],
    videos,
    totalMediaCount: videos.length || undefined,
    stats: {
      views: typeof clip.viewCount === "number" ? clip.viewCount : undefined,
    },
    extractor: "twitch_gql",
  };
}

async function fetchTwitch(url: string): Promise<PostData> {
  const slug = extractTwitchClipSlug(url);
  if (!slug) {
    throw new CrawlError(`Not a valid Twitch clip URL: ${url}`, "parse_failed");
  }

  try {
    const gqlBody = JSON.stringify([
      {
        query:
          "query($slug:ID!){clip(slug:$slug){slug url title createdAt viewCount durationSeconds thumbnailURL broadcaster{login displayName profileImageURL(width:300)} game{name}}}",
        variables: { slug },
      },
      {
        operationName: "VideoAccessToken_Clip",
        variables: { slug },
        extensions: {
          persistedQuery: {
            version: 1,
            sha256Hash: VIDEO_ACCESS_TOKEN_CLIP_HASH,
          },
        },
      },
    ]);

    const resp = await safeFetch(TWITCH_GQL_ENDPOINT, {
      method: "POST",
      headers: {
        "Client-ID": TWITCH_PUBLIC_CLIENT_ID,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: gqlBody,
      maxBytes: 1_000_000,
    });

    if (resp.status === 200) {
      const arr = resp.json<Array<Record<string, unknown>>>();
      const clip = (arr[0]?.data as Record<string, unknown> | undefined)?.clip as
        | Record<string, unknown>
        | undefined;
      const tokenClip = (arr[1]?.data as Record<string, unknown> | undefined)?.clip as
        | Record<string, unknown>
        | undefined;
      if (clip) {
        const parsed = parseTwitchGqlResponse(clip, tokenClip, url);
        if (parsed) return parsed;
      } else if (arr[0]?.data) {
        throw new CrawlError("Twitch clip not found.", "not_found");
      }
    }
  } catch (err) {
    if (err instanceof CrawlError && err.reason === "not_found") throw err;
  }

  // OpenGraph fallback
  const htmlResp = await safeFetch(`https://clips.twitch.tv/${slug}`, {
    maxBytes: 2_000_000,
  });
  if (htmlResp.status === 200) {
    const { first } = extractMetaTags(htmlResp.text());
    const ogImage = first["og:image"];
    const derivedMp4 = ogImage?.replace(/-preview-\d+x\d+\.jpg.*$/i, ".mp4");
    const videos: MediaVideo[] =
      derivedMp4 && derivedMp4.endsWith(".mp4")
        ? [{ url: derivedMp4, thumbnailUrl: ogImage, mimeType: "video/mp4", hasAudio: true }]
        : [];
    return {
      platform: "twitch",
      sourceUrl: url,
      finalUrl: `https://clips.twitch.tv/${slug}`,
      permalinkUrl: `https://clips.twitch.tv/${slug}`,
      postId: slug,
      authorName: "Twitch Clip",
      text: first["og:title"] || first["og:description"],
      images: videos.length === 0 && ogImage ? [{ url: ogImage }] : [],
      videos,
      stats: {},
      extractor: "twitch_opengraph_fallback",
    };
  }

  throw new CrawlError("Could not extract Twitch clip.", "parse_failed");
}

export const twitchProvider: PlatformProvider = {
  name: "twitch",
  label: "Twitch",
  color: 0x9146ff,
  domainsSummary: "clips.twitch.tv, twitch.tv/*/clip/*",
  supportsVideo: true,
  canHandle: canHandleTwitch,
  fetch: fetchTwitch,
};
