/** Dual-mode HQ image & 1080p video preparer (Discord attachments + signed stream proxy). */

import { IMAGE_HEADERS, isSafePublicUrl, safeFetch, safeHead } from "./http.js";
import { muxMp4Streams } from "./mp4-muxer.js";
import { isAllowedProxyUrl, resolveProxySecret, signProxyUrl } from "./proxy.js";
import {
  CrawlError,
  type DashVideoVariant,
  type FetchContext,
  type MediaImage,
  type MediaVideo,
  type PostData,
} from "./types.js";

export const MAX_GALLERY_ITEMS = 10;
export const MAX_SINGLE_FILE_BYTES = 19 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = Math.floor(19.5 * 1024 * 1024);
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const DISCORD_BASE_UPLOAD_SAFE_BYTES = Math.floor(9.4 * 1024 * 1024);

export interface UploadedFile {
  name: string;
  data: Uint8Array;
  contentType: string;
  description?: string;
}

export interface GalleryEntry {
  kind: "image" | "video";
  mediaUrl: string;
  alt?: string;
  spoiler?: boolean;
  isProxied: boolean;
  originalUrl: string;
}

export interface PreparedMedia {
  gallery: GalleryEntry[];
  files: UploadedFile[];
  avatarUrl: string | null;
  hdVideoLinks: Array<{ label: string; url: string }>;
  totalSourceCount: number;
  overflowNote: string | null;
  proxyFallbacks: Record<string, string>;
}

export function detectImageFormat(bytes: Uint8Array): { ext: string; mime: string } | null {
  if (bytes.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { ext: ".png", mime: "image/png" };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: ".jpg", mime: "image/jpeg" };
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return { ext: ".gif", mime: "image/gif" };
  }
  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: ".webp", mime: "image/webp" };
  }
  // AVIF: ....ftypavif / ftypavis
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === "avif" || brand === "avis") {
      return { ext: ".avif", mime: "image/avif" };
    }
  }
  return null;
}

export function detectVideoFormat(bytes: Uint8Array): { ext: string; mime: string } | null {
  if (bytes.byteLength < 12) return null;
  // MP4 / MOV: bytes 4..7 == "ftyp"
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (brand === "qt  ") {
      return { ext: ".mov", mime: "video/quicktime" };
    }
    if (brand === "avif" || brand === "avis") {
      return null;
    }
    return { ext: ".mp4", mime: "video/mp4" };
  }
  // WebM / Matroska: 1A 45 DF A3
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return { ext: ".webm", mime: "video/webm" };
  }
  return null;
}

function refererFromHeaders(headers?: Record<string, string>): string | undefined {
  if (!headers) return undefined;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "referer" && v) return v;
  }
  return undefined;
}

function pickMediaSource(post: PostData): {
  images: MediaImage[];
  videos: MediaVideo[];
  totalCount: number;
} {
  if (post.videos.length > 0 || post.images.length > 0) {
    return {
      images: post.images,
      videos: post.videos,
      totalCount: post.totalMediaCount ?? post.videos.length + post.images.length,
    };
  }
  if (post.sharedPost && (post.sharedPost.videos.length > 0 || post.sharedPost.images.length > 0)) {
    return {
      images: post.sharedPost.images,
      videos: post.sharedPost.videos,
      totalCount:
        post.sharedPost.totalMediaCount ??
        post.sharedPost.videos.length + post.sharedPost.images.length,
    };
  }
  return { images: [], videos: [], totalCount: 0 };
}

async function buildSignedOrDirectUrl(
  targetUrl: string,
  filename: string,
  ctx: FetchContext,
  secret: string,
  referer?: string,
): Promise<{ url: string; isProxied: boolean }> {
  if (ctx.origin && isAllowedProxyUrl(targetUrl, ctx.env)) {
    const proxied = await signProxyUrl({
      origin: ctx.origin,
      targetUrl,
      filename,
      referer,
      secret,
    });
    return { url: proxied, isProxied: true };
  }
  return { url: targetUrl, isProxied: false };
}

function prioritizeDashVariants(
  variants: DashVideoVariant[],
  durationSec: number | undefined,
  videoCapBase: number,
  videoCapMax: number,
): DashVideoVariant[] {
  const safe = variants.filter((c) => isSafePublicUrl(c.url));
  if (safe.length === 0) return [];

  const estimateBytes = (c: DashVideoVariant): number | undefined => {
    if (!durationSec || durationSec <= 0 || !c.bitrate || c.bitrate <= 0) return undefined;
    return Math.ceil(((c.bitrate * durationSec) / 8) * 1.08);
  };

  const isHdOrTop = (c: DashVideoVariant, topArea: number): boolean => {
    const area = (c.width ?? 0) * (c.height ?? 0);
    if (topArea > 0 && area === topArea) return true;
    const shortSide = c.width && c.height ? Math.min(c.width, c.height) : 0;
    const longSide = c.width && c.height ? Math.max(c.width, c.height) : 0;
    return shortSide >= 720 || longSide >= 1280;
  };

  const topArea = safe.reduce((max, c) => Math.max(max, (c.width ?? 0) * (c.height ?? 0)), 0);
  const fitsBase: DashVideoVariant[] = [];
  const fitsMaxOnly: DashVideoVariant[] = [];
  const unknownOrOversized: DashVideoVariant[] = [];

  for (const c of safe) {
    const est = estimateBytes(c);
    if (est !== undefined && est <= videoCapBase) fitsBase.push(c);
    else if (est !== undefined && est <= videoCapMax) fitsMaxOnly.push(c);
    else unknownOrOversized.push(c);
  }

  const hasHdInBase = fitsBase.some((c) => isHdOrTop(c, topArea));
  const ordered = hasHdInBase
    ? [...fitsBase, ...fitsMaxOnly, ...unknownOrOversized]
    : [...fitsMaxOnly, ...fitsBase, ...unknownOrOversized];

  return ordered.slice(0, 3);
}

export async function preparePostMedia(
  post: PostData,
  ctx: FetchContext,
  options: { attachmentSizeLimit?: number; spoiler?: boolean; deadlineMs?: number } = {},
): Promise<PreparedMedia> {
  const { images, videos, totalCount } = pickMediaSource(post);
  const serverLimit = options.attachmentSizeLimit ?? MAX_TOTAL_ATTACHMENT_BYTES + 1_000_000;
  const budgetBytes = Math.max(
    1_000_000,
    Math.min(MAX_TOTAL_ATTACHMENT_BYTES, serverLimit - 1_000_000),
  );
  const singleCap = Math.min(MAX_SINGLE_FILE_BYTES, budgetBytes);
  const secret = await resolveProxySecret(ctx.env);
  const capTimeout = (defaultMs: number): number => {
    if (!options.deadlineMs) return defaultMs;
    return Math.min(defaultMs, options.deadlineMs - Date.now());
  };

  const files: UploadedFile[] = [];
  const gallery: GalleryEntry[] = [];
  const hdVideoLinks: Array<{ label: string; url: string }> = [];
  const proxyFallbacks: Record<string, string> = {};
  let usedBytes = 0;

  // Ordered items: videos first so playable clips stand prominently, up to 10 total.
  const ordered: Array<{ kind: "video"; item: MediaVideo } | { kind: "image"; item: MediaImage }> = [
    ...videos.map((item) => ({ kind: "video" as const, item })),
    ...images.map((item) => ({ kind: "image" as const, item })),
  ].slice(0, MAX_GALLERY_ITEMS);

  let videoIdx = 0;
  let imageIdx = 0;

  for (const entry of ordered) {
    if (entry.kind === "video") {
      videoIdx++;
      const v = entry.item;
      const stem = `vid_${videoIdx}`;
      const referer = refererFromHeaders(v.headers);
      const reqHeaders: Record<string, string> = {
        "User-Agent": IMAGE_HEADERS["User-Agent"],
        Accept: "video/*,*/*;q=0.8",
        ...(v.headers ?? {}),
      };

      const remaining = budgetBytes - usedBytes;
      let attached = false;
      const fallbackUrl = v.fallbackUrl && isSafePublicUrl(v.fallbackUrl) ? v.fallbackUrl : undefined;

      const tryAttachVideo = async (
        videoUrl: string,
      ): Promise<"attached" | "too_large" | "timeout" | "failed"> => {
        if (!isSafePublicUrl(videoUrl)) return "failed";
        const probeCap = Math.min(singleCap, remaining);
        if (probeCap < 100_000) return "too_large";
        if (capTimeout(18_000) < 2_000) return "timeout";

        // Fast HEAD probe avoids downloading huge 1080p/4K videos into Worker memory
        const headTimeout = capTimeout(5_000);
        if (headTimeout >= 1_500) {
          try {
            const head = await safeHead(videoUrl, reqHeaders, headTimeout);
            if (head.status >= 200 && head.status < 300 && head.contentLength !== null) {
              if (head.contentLength > probeCap) {
                return "too_large";
              }
            }
          } catch (err) {
            if (err instanceof CrawlError && err.reason === "too_large") return "too_large";
            // Ignore HEAD failures (many CDNs reject HEAD); proceed to streaming GET with hard cap
          }
        }

        const getTimeout = capTimeout(18_000);
        if (getTimeout < 2_000) return "timeout";

        try {
          const resp = await safeFetch(videoUrl, {
            headers: reqHeaders,
            maxBytes: probeCap,
            timeoutMs: getTimeout,
          });
          if (resp.status !== 200 || resp.bytes.byteLength === 0) return "failed";
          const fmt = detectVideoFormat(resp.bytes);
          if (!fmt) return "failed";

          const filename = `${stem}${fmt.ext}`;
          const attachmentUrl = `attachment://${filename}`;
          files.push({
            name: filename,
            data: resp.bytes,
            contentType: fmt.mime,
            description: v.alt?.slice(0, 1024),
          });
          usedBytes += resp.bytes.byteLength;

          const proxyFallback = await buildSignedOrDirectUrl(videoUrl, filename, ctx, secret, referer);
          proxyFallbacks[attachmentUrl] = proxyFallback.url;

          gallery.push({
            kind: "video",
            mediaUrl: attachmentUrl,
            alt: v.alt?.slice(0, 1024),
            spoiler: options.spoiler,
            isProxied: false,
            originalUrl: videoUrl,
          });
          return "attached";
        } catch (err) {
          if (err instanceof CrawlError && err.reason === "too_large") return "too_large";
          if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) {
            return "timeout";
          }
          return "failed";
        }
      };

      const tryAttachDashMuxedVideo = async (): Promise<"attached" | "failed"> => {
        if (!v.audioUrl || !isSafePublicUrl(v.audioUrl)) return "failed";
        const probeCap = Math.min(singleCap, remaining);
        if (probeCap < 300_000) return "failed";
        const audioCap = Math.min(4 * 1024 * 1024, probeCap - 200_000);
        if (audioCap < 50_000) return "failed";

        // Fast HEAD probe avoids pulling 4 MB of audio from long mixes that cannot fit in 19.5 MiB.
        const audioHeadTimeout = capTimeout(4_000);
        if (audioHeadTimeout >= 1_500) {
          try {
            const head = await safeHead(v.audioUrl, reqHeaders, audioHeadTimeout);
            if (head.status >= 200 && head.status < 300 && head.contentLength !== null) {
              if (head.contentLength > audioCap) return "failed";
            }
          } catch (err) {
            if (err instanceof CrawlError && err.reason === "too_large") return "failed";
          }
        }

        const audioTimeout = capTimeout(12_000);
        if (audioTimeout < 2_500) return "failed";

        let audioBytes: Uint8Array;
        try {
          const audioResp = await safeFetch(v.audioUrl, {
            headers: reqHeaders,
            maxBytes: audioCap,
            timeoutMs: audioTimeout,
          });
          if (audioResp.status !== 200 || !detectVideoFormat(audioResp.bytes)) return "failed";
          audioBytes = audioResp.bytes;
        } catch {
          return "failed";
        }

        const overheadReserve = 65_536;
        const videoCapMax = probeCap - audioBytes.byteLength - overheadReserve;
        if (videoCapMax < 100_000) return "failed";
        const videoCapBase = Math.min(
          videoCapMax,
          DISCORD_BASE_UPLOAD_SAFE_BYTES - audioBytes.byteLength - overheadReserve,
        );

        const rawCandidates: DashVideoVariant[] =
          v.dashVariants && v.dashVariants.length > 0
            ? v.dashVariants
            : [{ url: v.url, width: v.width, height: v.height, bitrate: v.bitrate }];
        const candidates = prioritizeDashVariants(
          rawCandidates,
          v.duration,
          videoCapBase,
          videoCapMax,
        );

        for (const cand of candidates) {
          const headTimeout = capTimeout(5_000);
          if (headTimeout < 2_000) break;
          try {
            const head = await safeHead(cand.url, reqHeaders, headTimeout);
            if (head.status >= 200 && head.status < 300 && head.contentLength !== null) {
              if (head.contentLength > videoCapMax) continue;
            }
          } catch (err) {
            if (err instanceof CrawlError && err.reason === "too_large") continue;
          }

          const vidTimeout = capTimeout(18_000);
          if (vidTimeout < 2_000) break;
          try {
            const vidResp = await safeFetch(cand.url, {
              headers: reqHeaders,
              maxBytes: videoCapMax,
              timeoutMs: vidTimeout,
            });
            if (vidResp.status !== 200 || vidResp.bytes.byteLength === 0) continue;
            if (!detectVideoFormat(vidResp.bytes)) continue;

            const muxed = muxMp4Streams(vidResp.bytes, audioBytes);
            if (muxed.byteLength > probeCap || !detectVideoFormat(muxed)) continue;

            const filename = `${stem}.mp4`;
            const attachmentUrl = `attachment://${filename}`;
            files.push({
              name: filename,
              data: muxed,
              contentType: "video/mp4",
              description: v.alt?.slice(0, 1024),
            });
            usedBytes += muxed.byteLength;

            // Keep proxy fallback pointing to a muxed URL with audio.
            const proxyFallback = await buildSignedOrDirectUrl(
              fallbackUrl ?? cand.url,
              filename,
              ctx,
              secret,
              referer,
            );
            proxyFallbacks[attachmentUrl] = proxyFallback.url;

            gallery.push({
              kind: "video",
              mediaUrl: attachmentUrl,
              alt: v.alt?.slice(0, 1024),
              spoiler: options.spoiler,
              isProxied: false,
              originalUrl: cand.url,
            });
            return "attached";
          } catch {
            // Try next DASH representation or fall back to progressive HD.
          }
        }
        return "failed";
      };

      const res: "attached" | "too_large" | "timeout" | "failed" = v.audioUrl
        ? await tryAttachDashMuxedVideo()
        : await tryAttachVideo(v.url);
      if (res === "attached") {
        attached = true;
      } else if (res === "failed" && fallbackUrl) {
        // Only fall back on genuine HTTP/format failures — never downgrade on size/timeout.
        const fbRes = await tryAttachVideo(fallbackUrl);
        if (fbRes === "attached") attached = true;
      }

      if (!attached) {
        const usedFallback = res === "failed" && Boolean(fallbackUrl);
        const proxyTarget = usedFallback && fallbackUrl ? fallbackUrl : v.url;
        if (isSafePublicUrl(proxyTarget)) {
          const filename = `${stem}.mp4`;
          const target = await buildSignedOrDirectUrl(proxyTarget, filename, ctx, secret, referer);
          gallery.push({
            kind: "video",
            mediaUrl: target.url,
            alt: v.alt?.slice(0, 1024),
            spoiler: options.spoiler,
            isProxied: target.isProxied,
            originalUrl: proxyTarget,
          });
          let baseLabel = "Original Video";
          if (!usedFallback) {
            const shortSide = v.width && v.height ? Math.min(v.width, v.height) : v.height;
            if (shortSide && shortSide >= 2160) baseLabel = `4K Video (${shortSide}p)`;
            else if (shortSide && shortSide >= 1440) baseLabel = `2K Video (${shortSide}p)`;
            else if (shortSide && shortSide >= 720) baseLabel = `HD Video (${shortSide}p)`;
            else if (shortSide && shortSide > 0) baseLabel = `Video (${shortSide}p)`;
          }
          const label =
            videos.length > 1
              ? baseLabel.replace("Video", `Video ${videoIdx}`)
              : baseLabel;
          hdVideoLinks.push({ label, url: target.url });
        }
      }
      continue;
    }

    // Image handling: keep original bytes untouched whenever budget allows
    imageIdx++;
    const img = entry.item;
    if (!isSafePublicUrl(img.url)) continue;
    const stem = `img_${imageIdx}`;
    const referer = refererFromHeaders(img.headers);
    const reqHeaders: Record<string, string> = {
      ...IMAGE_HEADERS,
      ...(img.headers ?? {}),
    };

    const remaining = budgetBytes - usedBytes;
    const imgCap = Math.min(singleCap, remaining);
    let attached = false;

    const imgTimeout = capTimeout(12_000);
    if (imgCap >= 10_000 && files.length < MAX_GALLERY_ITEMS && imgTimeout >= 1_500) {
      try {
        const resp = await safeFetch(img.url, {
          headers: reqHeaders,
          maxBytes: imgCap,
          timeoutMs: imgTimeout,
        });
        const ctype = (resp.headers.get("content-type") ?? "").toLowerCase();
        if (resp.status === 200 && resp.bytes.byteLength > 0 && !ctype.includes("text/html")) {
          const fmt = detectImageFormat(resp.bytes);
          if (fmt) {
            const filename = `${stem}${fmt.ext}`;
            const attachmentUrl = `attachment://${filename}`;
            files.push({
              name: filename,
              data: resp.bytes,
              contentType: fmt.mime,
              description: img.alt?.slice(0, 1024),
            });
            usedBytes += resp.bytes.byteLength;

            const proxyFallback = await buildSignedOrDirectUrl(img.url, filename, ctx, secret, referer);
            proxyFallbacks[attachmentUrl] = proxyFallback.url;

            gallery.push({
              kind: "image",
              mediaUrl: attachmentUrl,
              alt: img.alt?.slice(0, 1024),
              spoiler: options.spoiler,
              isProxied: false,
              originalUrl: img.url,
            });
            attached = true;
          }
        }
      } catch {
        // Fall through to signed proxy URL below
      }
    }

    if (!attached) {
      const filename = `${stem}.jpg`;
      const target = await buildSignedOrDirectUrl(img.url, filename, ctx, secret, referer);
      gallery.push({
        kind: "image",
        mediaUrl: target.url,
        alt: img.alt?.slice(0, 1024),
        spoiler: options.spoiler,
        isProxied: target.isProxied,
        originalUrl: img.url,
      });
    }
  }

  // Download avatar only if attachment slot and budget remain
  let avatarUrl: string | null = null;
  if (post.authorAvatar && isSafePublicUrl(post.authorAvatar)) {
    const remaining = budgetBytes - usedBytes;
    const isPixivAvatar = post.authorAvatar.includes("pximg.net");
    const avatarTimeout = capTimeout(6_000);
    if (files.length < MAX_GALLERY_ITEMS && remaining > 50_000 && avatarTimeout >= 1_500) {
      try {
        const resp = await safeFetch(post.authorAvatar, {
          headers: isPixivAvatar
            ? { ...IMAGE_HEADERS, Referer: "https://www.pixiv.net/" }
            : IMAGE_HEADERS,
          maxBytes: Math.min(MAX_AVATAR_BYTES, remaining),
          timeoutMs: avatarTimeout,
        });
        if (resp.status === 200 && resp.bytes.byteLength > 0) {
          const fmt = detectImageFormat(resp.bytes);
          if (fmt) {
            const filename = `avatar${fmt.ext}`;
            const attachmentUrl = `attachment://${filename}`;
            files.push({
              name: filename,
              data: resp.bytes,
              contentType: fmt.mime,
            });
            usedBytes += resp.bytes.byteLength;
            avatarUrl = attachmentUrl;
            const fallbackTarget = await buildSignedOrDirectUrl(
              post.authorAvatar,
              filename,
              ctx,
              secret,
              isPixivAvatar ? "https://www.pixiv.net/" : undefined,
            );
            proxyFallbacks[attachmentUrl] = fallbackTarget.url;
          }
        }
      } catch {
        // Fallback to URL below
      }
    }
    if (!avatarUrl) {
      if (isPixivAvatar) {
        const target = await buildSignedOrDirectUrl(
          post.authorAvatar,
          "avatar.jpg",
          ctx,
          secret,
          "https://www.pixiv.net/",
        );
        avatarUrl = target.url;
      } else {
        avatarUrl = post.authorAvatar;
      }
    }
  }

  const overflowNote =
    gallery.length > 0 && totalCount > gallery.length
      ? `-# Showing ${gallery.length} of ${totalCount} media items. Open the original post to view all.`
      : null;

  return {
    gallery,
    files,
    avatarUrl,
    hdVideoLinks,
    totalSourceCount: totalCount,
    overflowNote,
    proxyFallbacks,
  };
}
