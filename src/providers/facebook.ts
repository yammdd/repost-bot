/** Facebook extractor (public posts, photos, Reels & Watch HD MP4) via SSR JSON + OG fallback. */

import {
  BROWSER_HEADERS,
  cleanUrl,
  DISCORD_BOT_UA,
  decodeHtmlEntities,
  extractJsonScripts,
  extractMetaTags,
  getIn,
  safeFetch,
} from "../http.js";
import {
  CrawlError,
  type DashVideoVariant,
  type ExternalLink,
  type FetchContext,
  type MediaImage,
  type MediaVideo,
  type PlatformProvider,
  type PostData,
  type PostStats,
} from "../types.js";

const FB_HOSTS = new Set([
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "mbasic.facebook.com",
  "mobile.facebook.com",
  "web.facebook.com",
  "touch.facebook.com",
  "fb.watch",
]);

const POST_OR_VIDEO_PATTERNS = [
  "/share/",
  "/posts/",
  "/permalink/",
  "/permalink.php",
  "/story.php",
  "/photo",
  "/photo.php",
  "/reel/",
  "/reels/",
  "/videos/",
  "/watch",
];

const SJS_MARKERS = [
  "comet_sections",
  "creation_time",
  "all_subattachments",
  "photo_image",
  "browser_native_hd_url",
  "playable_url_quality_hd",
  "progressive_urls",
  "videoDeliveryResponseFragment",
  "all_video_dash_prefetch_representations",
  "dash_manifest_xml_string",
  "attached_story",
  "RelayPrefetchedStreamCache",
  "short_form_video_context",
  "video_owner",
  "creation_story",
  "video_view_count",
  "playable_duration_in_ms",
];

export function canHandleFacebook(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (!FB_HOSTS.has(host)) return false;
    if (host === "fb.watch") return parsed.pathname.length > 1;
    const path = parsed.pathname.toLowerCase();
    if (!path || path === "/") return false;
    return POST_OR_VIDEO_PATTERNS.some((p) => path.includes(p));
  } catch {
    return false;
  }
}

function normalizeFbUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (host !== "fb.watch" && host !== "www.facebook.com") {
    parsed.hostname = "www.facebook.com";
  }
  return parsed.toString();
}

function findStoryCandidates(
  obj: unknown,
  path = "",
): Array<{ score: number; story: Record<string, unknown> }> {
  const found: Array<{ score: number; story: Record<string, unknown> }> = [];
  if (!obj || typeof obj !== "object") return found;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      found.push(...findStoryCandidates(obj[i], `${path}[${i}]`));
    }
    return found;
  }

  const rec = obj as Record<string, unknown>;
  const cs = rec.comet_sections as Record<string, unknown> | undefined;
  if (cs && typeof cs === "object" && ("content" in cs || "context_layout" in cs || "timestamp" in cs)) {
    let score = 0;
    if (path.endsWith(".node_v2")) score += 100;
    else if (path.endsWith(".node") || path.endsWith(".hoisted_story")) score += 70;
    if (rec.post_id) score += 30;
    if (rec.creation_time || getIn(cs, "timestamp", "story", "creation_time")) score += 20;
    if (rec.permalink_url) score += 20;
    if (rec.actors) score += 15;
    if (getIn(cs, "content", "story")) score += 25;
    if (getIn(cs, "feedback")) score += 10;
    found.push({ score, story: rec });
    return found;
  }

  for (const [k, v] of Object.entries(rec)) {
    if (k === "comment_list_renderer" || k === "interesting_top_level_comments") continue;
    found.push(...findStoryCandidates(v, `${path}.${k}`));
  }
  return found;
}

function extractText(story: Record<string, unknown>): string | undefined {
  const cs = (story.comet_sections ?? {}) as Record<string, unknown>;
  const cstory = (getIn(cs, "content", "story") ?? {}) as Record<string, unknown>;
  const cstoryCs = (cstory.comet_sections ?? {}) as Record<string, unknown>;

  const candidates = [
    getIn(cstory, "message", "text"),
    getIn(cstoryCs, "message", "story", "message", "text"),
    getIn(cstoryCs, "message_container", "story", "message", "text"),
    getIn(story, "message", "text"),
  ]
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .map((t) => t.trim());

  if (candidates.length === 0) {
    const stack: unknown[] = [cstory];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || typeof cur !== "object") continue;
      if (Array.isArray(cur)) {
        stack.push(...cur);
        continue;
      }
      const r = cur as Record<string, unknown>;
      if (r.__typename === "TextWithEntities" && typeof r.text === "string" && r.text.trim()) {
        candidates.push(r.text.trim());
      } else {
        for (const [k, v] of Object.entries(r)) {
          if (k !== "attached_story" && k !== "feedback" && k !== "attachments") {
            stack.push(v);
          }
        }
      }
    }
  }

  if (candidates.length === 0) return undefined;
  return candidates.reduce((a, b) => (b.length > a.length ? b : a));
}

function extractTimestamp(story: Record<string, unknown>): number | undefined {
  for (const val of [
    story.creation_time,
    getIn(story, "comet_sections", "timestamp", "story", "creation_time"),
    getIn(story, "comet_sections", "content", "story", "creation_time"),
  ]) {
    if (typeof val === "number" && val > 1_000_000_000) return val;
  }
  const metadata = getIn(
    story,
    "comet_sections",
    "context_layout",
    "story",
    "comet_sections",
    "metadata",
  );
  if (Array.isArray(metadata)) {
    for (const item of metadata) {
      const ct = getIn(item, "story", "creation_time");
      if (typeof ct === "number" && ct > 1_000_000_000) return ct;
    }
  }
  return undefined;
}

function extractAuthor(story: Record<string, unknown>): {
  name?: string;
  url?: string;
  avatar?: string;
} {
  const actorLists = [
    getIn(
      story,
      "comet_sections",
      "context_layout",
      "story",
      "comet_sections",
      "actor_photo",
      "story",
      "actors",
    ),
    getIn(story, "comet_sections", "content", "story", "actors"),
    story.actors,
  ];

  let name: string | undefined;
  let url: string | undefined;
  let avatar: string | undefined;
  let actorId: string | undefined;

  for (const list of actorLists) {
    if (!Array.isArray(list) || list.length === 0) continue;
    const actor = list[0] as Record<string, unknown> | undefined;
    if (!actor || typeof actor !== "object") continue;
    if (!name && typeof actor.name === "string") name = actor.name;
    if (!url) {
      const u = actor.profile_url ?? actor.url;
      if (typeof u === "string" && u.startsWith("http")) url = u;
    }
    if (!actorId && actor.id) actorId = String(actor.id);
    if (!avatar) {
      const av = getIn(actor, "profile_picture", "uri");
      if (typeof av === "string" && av.startsWith("http")) avatar = av;
    }
  }

  if (!url && actorId && /^\d+$/.test(actorId)) {
    url = `https://www.facebook.com/profile.php?id=${actorId}`;
  }
  return { name, url, avatar };
}

function extractBestImage(media: Record<string, unknown>): MediaImage | null {
  let bestScore = -1;
  let best: MediaImage | null = null;
  const keys = [
    ["viewer_image", 5],
    ["photo_image", 2],
    ["image", 1],
    ["large_share_image", 1],
    ["flexible_height_share_image", 1],
  ] as const;

  for (const [key, bonus] of keys) {
    const obj = media[key] as Record<string, unknown> | undefined;
    if (!obj || typeof obj !== "object") continue;
    const uri = obj.uri;
    if (typeof uri !== "string" || !uri.startsWith("http")) continue;
    const width = typeof obj.width === "number" ? obj.width : undefined;
    const height = typeof obj.height === "number" ? obj.height : undefined;
    const score = (width ?? 0) * (height ?? 0) * 10 + bonus;
    if (score > bestScore) {
      bestScore = score;
      best = {
        url: uri,
        width,
        height,
        alt: typeof media.accessibility_caption === "string" ? media.accessibility_caption : undefined,
        mediaId: media.id !== undefined ? String(media.id) : undefined,
      };
    }
  }
  return best;
}

const FB_HD_KEYS = [
  "browser_native_hd_url",
  "playable_url_quality_hd",
  "hd_src_no_ratelimit",
  "hd_src",
] as const;

const FB_SD_KEYS = [
  "browser_native_sd_url",
  "playable_url",
  "sd_src_no_ratelimit",
  "sd_src",
] as const;

function pushUniqueHttp(list: string[], value: unknown): void {
  if (typeof value === "string" && value.startsWith("http") && !list.includes(value)) {
    list.push(value);
  }
}

function collectVideoUrlsDeep(
  obj: unknown,
  out: { hd: string[]; sd: string[] },
  depth = 0,
): void {
  if (!obj || typeof obj !== "object" || depth > 12) return;
  if (Array.isArray(obj)) {
    for (const item of obj) collectVideoUrlsDeep(item, out, depth + 1);
    return;
  }

  const rec = obj as Record<string, unknown>;
  for (const k of FB_HD_KEYS) pushUniqueHttp(out.hd, rec[k]);
  for (const k of FB_SD_KEYS) pushUniqueHttp(out.sd, rec[k]);

  if (Array.isArray(rec.progressive_urls)) {
    for (const rawItem of rec.progressive_urls) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as Record<string, unknown>;
      const url =
        (typeof item.progressive_url === "string" ? item.progressive_url : undefined) ??
        (typeof item.url === "string" ? item.url : undefined);
      if (!url || !url.startsWith("http")) continue;
      const quality = String(getIn(item, "metadata", "quality") ?? item.quality ?? "").toUpperCase();
      if (quality === "HD") pushUniqueHttp(out.hd, url);
      else pushUniqueHttp(out.sd, url);
    }
  }

  for (const [k, v] of Object.entries(rec)) {
    if (k === "comment_list_renderer" || k === "interesting_top_level_comments") continue;
    if (v && typeof v === "object") {
      collectVideoUrlsDeep(v, out, depth + 1);
    }
  }
}

function upgradeSdVideosWithPageHd(
  videos: MediaVideo[],
  pageVideos: { hd: string[]; sd: string[] },
  pageHdSet: Set<string>,
): void {
  if (videos.length === 1 && !pageHdSet.has(videos[0].url) && pageVideos.hd.length > 0) {
    const prevSd = videos[0].url;
    videos[0] = {
      ...videos[0],
      url: pageVideos.hd[0],
      fallbackUrl: prevSd !== pageVideos.hd[0] ? prevSd : videos[0].fallbackUrl,
    };
  }
}

function decodeFbBase64Json(raw: string): Record<string, unknown> | null {
  try {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const bin = atob(padded);
    const parsed = JSON.parse(bin) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseFbEfg(url?: string): Record<string, unknown> | null {
  if (!url) return null;
  try {
    const efg = new URL(url).searchParams.get("efg");
    return efg ? decodeFbBase64Json(efg) : null;
  } catch {
    return null;
  }
}

function parseFbProgressiveWidth(url?: string): number | undefined {
  const efg = parseFbEfg(url);
  const tag = typeof efg?.vencode_tag === "string" ? efg.vencode_tag : undefined;
  if (!tag) return undefined;
  const m = /\.C\d+\.(\d+)\./i.exec(tag);
  if (!m) return undefined;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function extractTargetVideoId(finalUrl: string, postId?: string): string | undefined {
  if (postId && /^\d+$/.test(postId)) return postId;
  try {
    const parsed = new URL(finalUrl);
    const pathMatch = /\/(?:reel|reels|videos)\/(\d+)/i.exec(parsed.pathname);
    if (pathMatch?.[1]) return pathMatch[1];
    const vParam = parsed.searchParams.get("v");
    if (vParam && /^\d+$/.test(vParam)) return vParam;
  } catch {
    // Ignore malformed URLs
  }
  return undefined;
}

function codecCompatibilityRank(codecs?: string): number {
  const c = (codecs ?? "").toLowerCase();
  if (c.startsWith("avc1") || c.startsWith("avc3")) return 3;
  if (c.startsWith("vp09") || c.startsWith("vp9")) return 2;
  if (c.startsWith("av01")) return 1;
  return 0;
}

interface RawDashRep {
  url: string;
  videoId?: string;
  mimeType?: string;
  codecs?: string;
  width?: number;
  height?: number;
  bitrate?: number;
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

function extractDashRepsFromMpd(xml: string, out: RawDashRep[]): void {
  const repRe = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
  let m: RegExpExecArray | null;
  while ((m = repRe.exec(xml)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const baseMatch = /<BaseURL\b[^>]*>([\s\S]*?)<\/BaseURL>/i.exec(body);
    if (!baseMatch?.[1]) continue;
    const url = decodeHtmlEntities(baseMatch[1].trim());
    if (!url.startsWith("http")) continue;
    const efg = parseFbEfg(url);
    const efgVid = efg?.video_id !== undefined ? String(efg.video_id) : undefined;
    out.push({
      url,
      videoId: efgVid,
      mimeType: parseXmlAttr(attrs, "mimeType"),
      codecs: parseXmlAttr(attrs, "codecs"),
      width: parsePositiveInt(parseXmlAttr(attrs, "width")),
      height: parsePositiveInt(parseXmlAttr(attrs, "height")),
      bitrate: parsePositiveInt(parseXmlAttr(attrs, "bandwidth")),
    });
  }
}

function collectDashRepsDeep(obj: unknown, out: RawDashRep[], depth = 0): void {
  if (!obj || typeof obj !== "object" || depth > 20) return;
  if (Array.isArray(obj)) {
    for (const item of obj) collectDashRepsDeep(item, out, depth + 1);
    return;
  }

  const rec = obj as Record<string, unknown>;
  if (typeof rec.base_url === "string" && rec.base_url.startsWith("http") && rec.base_url.includes(".mp4")) {
    const efg = parseFbEfg(rec.base_url);
    const efgVid = efg?.video_id !== undefined ? String(efg.video_id) : undefined;
    out.push({
      url: rec.base_url,
      videoId: efgVid,
      mimeType: typeof rec.mime_type === "string" ? rec.mime_type : undefined,
      codecs: typeof rec.codecs === "string" ? rec.codecs : undefined,
      width: typeof rec.width === "number" && rec.width > 0 ? rec.width : undefined,
      height: typeof rec.height === "number" && rec.height > 0 ? rec.height : undefined,
      bitrate: typeof rec.bandwidth === "number" && rec.bandwidth > 0 ? rec.bandwidth : undefined,
    });
  }

  for (const [k, v] of Object.entries(rec)) {
    if (k === "comment_list_renderer" || k === "interesting_top_level_comments") continue;
    if (typeof v === "string" && (k === "dash_manifest_xml_string" || k === "dash_manifest") && v.includes("<MPD")) {
      extractDashRepsFromMpd(v, out);
    } else if (v && typeof v === "object") {
      collectDashRepsDeep(v, out, depth + 1);
    }
  }
}

function extractDashStreams(
  payloads: unknown[],
  rawHtml: string,
  targetVideoId?: string,
  focusNode?: unknown,
): { videos: DashVideoVariant[]; audioUrl?: string } {
  const focusReps: RawDashRep[] = [];
  if (focusNode) collectDashRepsDeep(focusNode, focusReps);

  const pageReps: RawDashRep[] = [];
  for (const p of payloads) collectDashRepsDeep(p, pageReps);

  if (focusReps.length === 0 && pageReps.length === 0 && rawHtml.includes("<MPD")) {
    const mpdRe = /"(?:dash_manifest_xml_string|dash_manifest)"\s*:\s*"((?:[^"\\]|\\.)+)"/g;
    let m: RegExpExecArray | null;
    while ((m = mpdRe.exec(rawHtml)) !== null) {
      try {
        const decoded = JSON.parse(`"${m[1]}"`) as string;
        if (decoded.includes("<MPD")) extractDashRepsFromMpd(decoded, pageReps);
      } catch {
        // Ignore malformed escaped manifest strings
      }
    }
  }

  const allReps = focusReps.length > 0 ? [...focusReps, ...pageReps] : pageReps;
  if (allReps.length === 0) return { videos: [] };

  let scopedReps = allReps;
  if (targetVideoId) {
    const matching = allReps.filter((r) => r.videoId === targetVideoId);
    if (matching.length > 0) scopedReps = matching;
  }

  const videoMap = new Map<string, DashVideoVariant>();
  const audioReps: RawDashRep[] = [];

  for (const rep of scopedReps) {
    const mime = (rep.mimeType ?? "").toLowerCase();
    const isAudio = mime.startsWith("audio/") || (rep.codecs ?? "").toLowerCase().startsWith("mp4a");
    const isVideo = mime.startsWith("video/") || (!isAudio && (rep.width ?? 0) > 0 && (rep.height ?? 0) > 0);
    if (isAudio) {
      audioReps.push(rep);
    } else if (isVideo) {
      const key = rep.url.split("?")[0];
      const existing = videoMap.get(key);
      if (
        !existing ||
        (!existing.width && rep.width) ||
        (!existing.bitrate && rep.bitrate) ||
        (!existing.codecs && rep.codecs)
      ) {
        videoMap.set(key, {
          url: rep.url,
          width: rep.width ?? existing?.width,
          height: rep.height ?? existing?.height,
          bitrate: rep.bitrate ?? existing?.bitrate,
          codecs: rep.codecs ?? existing?.codecs,
        });
      }
    }
  }

  const videos = [...videoMap.values()].sort((a, b) => {
    const areaA = (a.width ?? 0) * (a.height ?? 0);
    const areaB = (b.width ?? 0) * (b.height ?? 0);
    if (areaB !== areaA) return areaB - areaA;
    const codecDiff = codecCompatibilityRank(b.codecs) - codecCompatibilityRank(a.codecs);
    if (codecDiff !== 0) return codecDiff;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  });

  audioReps.sort((a, b) => {
    const mp4aA = (a.codecs ?? "").toLowerCase().startsWith("mp4a") ? 1 : 0;
    const mp4aB = (b.codecs ?? "").toLowerCase().startsWith("mp4a") ? 1 : 0;
    if (mp4aB !== mp4aA) return mp4aB - mp4aA;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  });

  return {
    videos,
    audioUrl: audioReps[0]?.url,
  };
}

function applyDashUpgrade(
  videos: MediaVideo[],
  dash: { videos: DashVideoVariant[]; audioUrl?: string },
  duration?: number,
  thumbnailUrl?: string,
): void {
  if (dash.videos.length === 0 || !dash.audioUrl) return;
  const top = dash.videos[0];
  if (videos.length === 0) {
    videos.push({
      url: top.url,
      audioUrl: dash.audioUrl,
      dashVariants: dash.videos,
      width: top.width,
      height: top.height,
      bitrate: top.bitrate,
      duration,
      thumbnailUrl,
      mimeType: "video/mp4",
      hasAudio: true,
    });
    return;
  }

  if (videos.length === 1) {
    const current = videos[0];
    const progWidth = parseFbProgressiveWidth(current.url) ?? current.width;
    const dashWidth = top.width ?? 0;
    const dashLong = Math.max(top.width ?? 0, top.height ?? 0);
    const shouldUpgrade =
      progWidth !== undefined ? dashWidth > progWidth : dashLong > 900;
    if (shouldUpgrade) {
      videos[0] = {
        ...current,
        url: top.url,
        fallbackUrl: current.url,
        audioUrl: dash.audioUrl,
        dashVariants: dash.videos,
        width: top.width ?? current.width,
        height: top.height ?? current.height,
        bitrate: top.bitrate ?? current.bitrate,
        duration: current.duration ?? duration,
        thumbnailUrl: current.thumbnailUrl ?? thumbnailUrl,
        mimeType: "video/mp4",
        hasAudio: true,
      };
    } else if (!current.thumbnailUrl && thumbnailUrl) {
      videos[0] = { ...current, thumbnailUrl };
    }
  }
}

function extractDurationSeconds(payloads: unknown[], focusNode?: unknown): number | undefined {
  let found: number | undefined;
  const walk = (obj: unknown, depth = 0): void => {
    if (found !== undefined || !obj || typeof obj !== "object" || depth > 16) return;
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item, depth + 1);
      return;
    }
    const rec = obj as Record<string, unknown>;
    if (typeof rec.playable_duration_in_ms === "number" && rec.playable_duration_in_ms > 0) {
      found = Math.round(rec.playable_duration_in_ms / 1000);
      return;
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k === "comment_list_renderer" || k === "interesting_top_level_comments") continue;
      if (v && typeof v === "object") walk(v, depth + 1);
    }
  };
  if (focusNode) walk(focusNode);
  if (found === undefined) {
    for (const p of payloads) walk(p);
  }
  return found;
}

function extractBestVideo(media: Record<string, unknown>): MediaVideo | null {
  const collected = { hd: [] as string[], sd: [] as string[] };
  collectVideoUrlsDeep(media, collected);

  const hd = collected.hd[0];
  const sd = collected.sd[0];
  const chosen = hd ?? sd;
  if (!chosen) return null;
  const thumb = getIn(media, "preferred_thumbnail", "image", "uri");
  return {
    url: chosen,
    fallbackUrl: hd && sd && hd !== sd ? sd : undefined,
    width: typeof media.width === "number" ? media.width : undefined,
    height: typeof media.height === "number" ? media.height : undefined,
    duration:
      typeof media.playable_duration_in_ms === "number"
        ? Math.round(media.playable_duration_in_ms / 1000)
        : undefined,
    thumbnailUrl: typeof thumb === "string" ? thumb : undefined,
    mimeType: "video/mp4",
    hasAudio: true,
  };
}

function extractProgressiveFromRawHtml(rawHtml: string, quality: "HD" | "SD"): string | undefined {
  const after = new RegExp(
    `"progressive_url"\\s*:\\s*"(https:[^"]+)"[^}]{0,220}?"quality"\\s*:\\s*"${quality}"`,
    "i",
  ).exec(rawHtml);
  if (after?.[1]) return after[1];
  const before = new RegExp(
    `"quality"\\s*:\\s*"${quality}"[^}]{0,120}(?:\\}\\s*,|,)[^}]{0,220}?"progressive_url"\\s*:\\s*"(https:[^"]+)"`,
    "i",
  ).exec(rawHtml);
  return before?.[1];
}

function extractVideoUrlsFromRawHtml(rawHtml: string): { hd?: string; sd?: string } {
  const unescape = (s: string): string =>
    decodeHtmlEntities(s.replace(/\\\//g, "/").replace(/\\u0025/g, "%").replace(/\\u0026/g, "&"));

  const hdMatch = /"(?:browser_native_hd_url|playable_url_quality_hd|hd_src_no_ratelimit|hd_src)"\s*:\s*"(https:[^"]+)"/.exec(rawHtml);
  const sdMatch = /"(?:browser_native_sd_url|playable_url|sd_src_no_ratelimit|sd_src)"\s*:\s*"(https:[^"]+)"/.exec(rawHtml);

  const rawHd = extractProgressiveFromRawHtml(rawHtml, "HD") ?? hdMatch?.[1];
  const rawSd = extractProgressiveFromRawHtml(rawHtml, "SD") ?? sdMatch?.[1];
  return {
    hd: rawHd ? unescape(rawHd) : undefined,
    sd: rawSd ? unescape(rawSd) : undefined,
  };
}

function extractAttachments(story: Record<string, unknown>): {
  images: MediaImage[];
  videos: MediaVideo[];
  totalCount?: number;
  externalLink?: ExternalLink;
} {
  const cstory = (getIn(story, "comet_sections", "content", "story") ?? {}) as Record<string, unknown>;
  const attachments = (cstory.attachments ?? story.attachments ?? []) as unknown[];
  const images: MediaImage[] = [];
  const videos: MediaVideo[] = [];
  const seenImg = new Set<string>();
  const seenVid = new Set<string>();
  let totalCount: number | undefined;
  let externalLink: ExternalLink | undefined;

  const pushImg = (img: MediaImage | null): void => {
    if (!img) return;
    const key = img.mediaId ? `id:${img.mediaId}` : img.url.split("?")[0];
    if (seenImg.has(key)) return;
    seenImg.add(key);
    images.push(img);
  };
  const pushVid = (vid: MediaVideo | null): void => {
    if (!vid) return;
    const key = vid.url.split("?")[0];
    if (seenVid.has(key)) return;
    seenVid.add(key);
    videos.push(vid);
  };

  for (const rawAtt of attachments) {
    if (!rawAtt || typeof rawAtt !== "object") continue;
    const att = rawAtt as Record<string, unknown>;
    const styleList = Array.isArray(att.style_list) ? att.style_list : [];
    const inner = (getIn(att, "styles", "attachment") ?? {}) as Record<string, unknown>;
    const target = (att.target ?? {}) as Record<string, unknown>;

    const sub = (inner.all_subattachments ?? att.all_subattachments) as Record<string, unknown> | undefined;
    if (sub && typeof sub === "object") {
      if (typeof sub.count === "number" && sub.count > 0) {
        totalCount = Math.max(totalCount ?? 0, sub.count);
      }
      const nodes = Array.isArray(sub.nodes) ? sub.nodes : [];
      for (const n of nodes) {
        const media = (n as Record<string, unknown> | undefined)?.media as Record<string, unknown> | undefined;
        if (!media) continue;
        if (media.__typename === "Video" || media.is_playable === true) {
          pushVid(extractBestVideo(media));
        } else {
          pushImg(extractBestImage(media));
        }
      }
    }

    for (const cand of [inner.media, att.media]) {
      if (!cand || typeof cand !== "object") continue;
      const media = cand as Record<string, unknown>;
      if (media.__typename === "Video" || media.is_playable === true) {
        pushVid(extractBestVideo(media));
      } else if (
        media.__typename === "Photo" ||
        media.__typename === "GenericAttachmentMedia" ||
        media.__typename === "Image"
      ) {
        pushImg(extractBestImage(media));
      }
    }

    if (!externalLink && (styleList.includes("share") || target.__typename === "ExternalUrl")) {
      let extUrl =
        getIn(inner, "story_attachment_link_renderer", "attachment", "web_link", "url") ??
        getIn(inner, "story_attachment_link_renderer", "attachment", "url") ??
        inner.url ??
        target.url ??
        att.url;
      if (typeof extUrl === "string" && extUrl.startsWith("http")) {
        if (extUrl.includes("l.facebook.com/l.php")) {
          const u = new URL(extUrl).searchParams.get("u");
          if (u) extUrl = u;
        }
        externalLink = {
          url: cleanUrl(extUrl as string),
          title:
            (getIn(inner, "title_with_entities", "text") as string | undefined) ??
            (typeof inner.title === "string" ? inner.title : undefined),
          source: getIn(inner, "source", "text") as string | undefined,
        };
      }
    }
  }

  return {
    images,
    videos,
    totalCount: totalCount ?? (images.length + videos.length || undefined),
    externalLink,
  };
}

function extractStats(story: Record<string, unknown>): PostStats {
  const fbSection = getIn(story, "comet_sections", "feedback");
  if (!fbSection || typeof fbSection !== "object") return {};

  let summary: Record<string, unknown> | undefined;
  const stack: unknown[] = [fbSection];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (Array.isArray(cur)) {
      stack.push(...cur);
      continue;
    }
    const r = cur as Record<string, unknown>;
    if ("comet_ufi_summary_and_actions_renderer" in r) {
      const cand = getIn(r, "comet_ufi_summary_and_actions_renderer", "feedback");
      if (cand && typeof cand === "object") {
        summary = cand as Record<string, unknown>;
        break;
      }
    }
    for (const [k, v] of Object.entries(r)) {
      if (k !== "comment_list_renderer" && k !== "interesting_top_level_comments") {
        stack.push(v);
      }
    }
  }
  if (!summary) return {};

  const reactions =
    getIn(summary, "reaction_count", "count") ??
    getIn(summary, "if_viewer_cannot_see_seen_by_member_list", "reaction_count", "count");
  const comments =
    getIn(summary, "comment_rendering_instance", "comments", "total_count") ??
    getIn(
      summary,
      "comments_count_summary_renderer",
      "feedback",
      "comment_rendering_instance",
      "comments",
      "total_count",
    );
  const shares = getIn(summary, "share_count", "count");

  return {
    reactions: typeof reactions === "number" ? reactions : undefined,
    comments: typeof comments === "number" ? comments : undefined,
    shares: typeof shares === "number" ? shares : undefined,
  };
}

function parseStoryNode(
  story: Record<string, unknown>,
  sourceUrl: string,
  finalUrl: string,
  depth = 0,
): PostData {
  const author = extractAuthor(story);
  const grpRaw = (getIn(story, "comet_sections", "content", "story", "target_group") ??
    story.target_group ??
    story.to) as Record<string, unknown> | undefined;
  const isGroup = grpRaw?.__typename === "Group";
  const att = extractAttachments(story);
  const permalink =
    (typeof story.permalink_url === "string" ? story.permalink_url : undefined) ??
    (getIn(story, "comet_sections", "timestamp", "story", "url") as string | undefined) ??
    (getIn(story, "comet_sections", "content", "story", "wwwURL") as string | undefined);

  let sharedPost: PostData | undefined;
  if (depth === 0) {
    const attached = (getIn(story, "comet_sections", "content", "story", "attached_story") ??
      story.attached_story) as Record<string, unknown> | undefined;
    if (
      attached &&
      typeof attached === "object" &&
      (attached.actors || attached.message || attached.attachments || attached.comet_sections)
    ) {
      sharedPost = parseStoryNode(attached, sourceUrl, finalUrl, 1);
    }
  }

  return {
    platform: "facebook",
    sourceUrl,
    finalUrl: cleanUrl(finalUrl),
    permalinkUrl: permalink ? cleanUrl(permalink) : undefined,
    postId: story.post_id !== undefined ? String(story.post_id) : undefined,
    authorName: author.name,
    authorUrl: author.url ? cleanUrl(author.url) : undefined,
    authorAvatar: author.avatar,
    groupName: isGroup && typeof grpRaw?.name === "string" ? grpRaw.name : undefined,
    groupUrl: isGroup && typeof grpRaw?.url === "string" ? cleanUrl(grpRaw.url) : undefined,
    createdAtUnix: extractTimestamp(story),
    text: extractText(story),
    images: att.images,
    videos: att.videos,
    totalMediaCount: att.totalCount,
    externalLink: att.externalLink,
    sharedPost,
    stats: extractStats(story),
    extractor: "facebook_comet_sjs",
  };
}

function parseCompactMetricCount(raw: string): number | undefined {
  const m = /^\s*([\d.,]+)\s*([KMB])?\s*$/i.exec(raw);
  if (!m) return undefined;
  const suffix = (m[2] ?? "").toUpperCase();
  const numStr = suffix ? m[1].replace(/,/g, "") : m[1].replace(/[.,]/g, "");
  const val = Number(numStr);
  if (!Number.isFinite(val)) return undefined;
  const mult = suffix === "B" ? 1_000_000_000 : suffix === "M" ? 1_000_000 : suffix === "K" ? 1_000 : 1;
  return Math.round(val * mult);
}

function parseStatsSegment(segment: string): PostStats | null {
  const pieces = segment.split(/[·•,]/).map((s) => s.trim()).filter(Boolean);
  if (pieces.length === 0) return null;
  const stats: PostStats = {};
  let matched = 0;

  for (const piece of pieces) {
    const m = /^([\d.,]+\s*[KMB]?)\s+(views?|reactions?|likes?|comments?|shares?)$/i.exec(piece);
    if (!m) return null;
    const count = parseCompactMetricCount(m[1]);
    if (count === undefined) return null;
    const unit = m[2].toLowerCase();
    if (unit.startsWith("view")) stats.views = count;
    else if (unit.startsWith("reaction") || unit.startsWith("like")) stats.reactions = count;
    else if (unit.startsWith("comment")) stats.comments = count;
    else if (unit.startsWith("share")) stats.shares = count;
    matched++;
  }
  return matched > 0 ? stats : null;
}

function formatHashtagRun(text: string): string {
  const m = /^(.*?)\s*((?:#[^\s#]+\s*)+)$/s.exec(text);
  if (!m) return text;
  const before = m[1].trimEnd();
  const tags = m[2].trim();
  if (!before) return tags;
  return `${before}\n\n${tags}`;
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function findOffsetAfterCollapsedPrefix(source: string, prefixCollapsed: string): number {
  let si = 0;
  let pi = 0;
  while (si < source.length && /\s/.test(source[si])) si++;
  while (si < source.length && pi < prefixCollapsed.length) {
    if (/\s/.test(prefixCollapsed[pi])) {
      if (!/\s/.test(source[si])) return -1;
      while (si < source.length && /\s/.test(source[si])) si++;
      pi++;
      continue;
    }
    if (source[si] !== prefixCollapsed[pi]) return -1;
    si++;
    pi++;
  }
  return pi === prefixCollapsed.length ? si : -1;
}

function mergeFacebookOgCaption(titleCaption?: string, desc?: string): string | undefined {
  const cleanTitle = titleCaption?.trim() || "";
  const cleanDesc = desc?.trim() || "";
  if (!cleanDesc) return cleanTitle ? formatHashtagRun(cleanTitle) : undefined;
  if (!cleanTitle) return cleanDesc;

  const isTruncated = /(?:\.{3}|…)\s*$/.test(cleanDesc);
  if (isTruncated) {
    const descWithoutEllipsis = cleanDesc.replace(/(?:\.{3}|…)\s*$/, "").trimEnd();
    const prefixCollapsed = collapseWs(descWithoutEllipsis);
    const titleCollapsed = collapseWs(cleanTitle);
    if (prefixCollapsed && titleCollapsed.startsWith(prefixCollapsed)) {
      const cut = findOffsetAfterCollapsedPrefix(cleanTitle, prefixCollapsed);
      if (cut !== -1) {
        const rawTail = cleanTitle.slice(cut);
        if (!rawTail.trim()) return descWithoutEllipsis;
        const formattedTail = formatHashtagRun(rawTail.trimStart());
        const endsWithPunct = /[.!?…🎶😭😂❤️🖤✅❌]\s*$/u.test(descWithoutEllipsis);
        const tailStartsWithTag = formattedTail.startsWith("#");
        const tailStartsNewSentence = /^[A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝĂĐĨŨƠƯẠ-Ỹ]/.test(formattedTail);
        const joiner =
          tailStartsWithTag || (!endsWithPunct && tailStartsNewSentence) ? "\n\n" : " ";
        return `${descWithoutEllipsis}${joiner}${formattedTail}`;
      }
    }
  }

  if (!cleanDesc.includes("\n") && cleanTitle.length > cleanDesc.length) {
    return formatHashtagRun(cleanTitle);
  }
  return cleanDesc;
}

export function parseFacebookOgMetadata(
  rawTitle?: string,
  rawDesc?: string,
): { authorName: string; text?: string; stats: PostStats } {
  let stats: PostStats = {};
  let authorName = "Facebook";
  let titleCaption: string | undefined;

  const parts = (rawTitle ?? "")
    .split(/\s+\|\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length > 0 && parts[parts.length - 1].toLowerCase() === "facebook") {
    parts.pop();
  }

  if (parts.length > 0) {
    const parsedStats = parseStatsSegment(parts[0]);
    if (parsedStats) {
      stats = parsedStats;
      parts.shift();
    }
  }

  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (last.length <= 80 && !last.includes("#")) {
      authorName = last;
      parts.pop();
    }
    titleCaption = parts.join(" | ").trim() || undefined;
  } else if (parts.length === 1) {
    const only = parts[0];
    if (
      only.length <= 60 &&
      !only.includes("#") &&
      collapseWs(only) !== collapseWs(rawDesc ?? "")
    ) {
      authorName = only;
    } else {
      titleCaption = only;
    }
  }

  const text = mergeFacebookOgCaption(titleCaption, rawDesc);
  return { authorName, text, stats };
}

function findReelCandidates(
  obj: unknown,
): Array<{ score: number; node: Record<string, unknown> }> {
  const found: Array<{ score: number; node: Record<string, unknown> }> = [];
  if (!obj || typeof obj !== "object") return found;
  if (Array.isArray(obj)) {
    for (const item of obj) found.push(...findReelCandidates(item));
    return found;
  }

  const rec = obj as Record<string, unknown>;
  const hasSfvc = Boolean(rec.short_form_video_context && typeof rec.short_form_video_context === "object");
  const hasCreationStory = Boolean(rec.creation_story && typeof rec.creation_story === "object");
  const hasVideoFields = Boolean(
    rec.video_owner ||
      rec.browser_native_hd_url ||
      rec.playable_url_quality_hd ||
      rec.videoDeliveryLegacyFields,
  );

  if (hasSfvc) {
    found.push({ score: 100, node: rec });
    return found;
  }
  if (hasCreationStory && hasVideoFields) {
    found.push({ score: 60, node: rec });
    return found;
  }

  for (const [k, v] of Object.entries(rec)) {
    if (k === "comment_list_renderer" || k === "interesting_top_level_comments") continue;
    found.push(...findReelCandidates(v));
  }
  return found;
}

function extractAvatarFromRawHtml(rawHtml: string): string | undefined {
  const m = /"profile_picture"\s*:\s*\{\s*"uri"\s*:\s*"(https:[^"]+)"/.exec(rawHtml);
  if (!m) return undefined;
  const candidate = decodeHtmlEntities(m[1].replace(/\\\//g, "/").replace(/\\u0026/g, "&"));
  return /scontent|fbcdn\.net/i.test(candidate) ? candidate : undefined;
}

function extractThumbnailFromRawHtml(rawHtml: string): string | undefined {
  const thumbMatch =
    /"preferred_thumbnail"\s*:\s*\{\s*"image"\s*:\s*\{\s*"uri"\s*:\s*"(https:[^"]+)"/.exec(rawHtml);
  if (thumbMatch?.[1]) {
    const candidate = decodeHtmlEntities(
      thumbMatch[1].replace(/\\\//g, "/").replace(/\\u0026/g, "&"),
    );
    if (candidate.startsWith("http")) return candidate;
  }
  const { first } = extractMetaTags(rawHtml);
  const ogImage = first["og:image"];
  if (!ogImage || !ogImage.startsWith("http")) return undefined;
  const isProfilePic =
    /\/t39\.30808-1\//i.test(ogImage) && (first["twitter:card"] ?? "").toLowerCase() === "summary";
  return isProfilePic ? undefined : ogImage;
}

function parseReelNode(
  node: Record<string, unknown>,
  rawHtml: string,
  sourceUrl: string,
  finalUrl: string,
  rawVideos: { hd?: string; sd?: string },
): PostData {
  const sfvc = (node.short_form_video_context ?? node) as Record<string, unknown>;
  const creationStory = (sfvc.creation_story ?? node.creation_story ?? {}) as Record<string, unknown>;
  const playbackVideo = sfvc.playback_video as Record<string, unknown> | undefined;
  const video = (playbackVideo ?? sfvc.video ?? node.video ?? node) as Record<string, unknown>;
  const actors = creationStory.actors as unknown[] | undefined;
  const firstActor =
    Array.isArray(actors) && actors[0] && typeof actors[0] === "object"
      ? (actors[0] as Record<string, unknown>)
      : undefined;
  const videoOwner = ((sfvc.video_owner ?? video.owner ?? firstActor) ?? {}) as Record<string, unknown>;

  const textCandidates = [
    getIn(creationStory, "message", "text"),
    getIn(video, "message", "text"),
    getIn(video, "savable_description", "text"),
    getIn(node, "message", "text"),
    getIn(creationStory, "comet_sections", "content", "story", "message", "text"),
  ]
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .map((t) => t.trim());
  const text =
    textCandidates.length > 0
      ? textCandidates.reduce((a, b) => (b.length > a.length ? b : a))
      : undefined;

  const ownerId = videoOwner.id !== undefined ? String(videoOwner.id) : undefined;
  const authorName = typeof videoOwner.name === "string" ? videoOwner.name : undefined;
  const authorUrlRaw = videoOwner.profile_url ?? videoOwner.url;
  const authorUrl =
    typeof authorUrlRaw === "string" && authorUrlRaw.startsWith("http")
      ? cleanUrl(authorUrlRaw)
      : ownerId && /^\d+$/.test(ownerId)
        ? `https://www.facebook.com/profile.php?id=${ownerId}`
        : undefined;
  const avatarUri = getIn(videoOwner, "profile_picture", "uri");
  const authorAvatar =
    typeof avatarUri === "string" && avatarUri.startsWith("http")
      ? avatarUri
      : extractAvatarFromRawHtml(rawHtml);

  const createdRaw = [
    creationStory.creation_time,
    video.publish_time,
    video.created_time,
    sfvc.creation_time,
  ].find((v) => typeof v === "number" && v > 1_000_000_000) as number | undefined;

  const fbObj = (sfvc.feedback ?? video.feedback ?? creationStory.feedback ?? node.feedback) as
    | Record<string, unknown>
    | undefined;
  const reactions =
    getIn(fbObj, "reaction_count", "count") ??
    getIn(fbObj, "unified_reactors", "count") ??
    getIn(fbObj, "likers", "count");
  const comments =
    getIn(fbObj, "comment_rendering_instance", "comments", "total_count") ??
    getIn(fbObj, "total_comment_count") ??
    getIn(fbObj, "comment_count", "total_count");
  const shares = getIn(fbObj, "share_count", "count") ?? getIn(fbObj, "reshares", "count");
  const views = sfvc.video_view_count ?? video.video_view_count ?? video.play_count ?? sfvc.play_count;

  const videos: MediaVideo[] = [];
  const htmlThumb = extractThumbnailFromRawHtml(rawHtml);
  const extractedVid =
    (playbackVideo ? extractBestVideo(playbackVideo) : null) ??
    extractBestVideo(video) ??
    extractBestVideo(sfvc);
  if (extractedVid) {
    if (!extractedVid.thumbnailUrl && htmlThumb) {
      extractedVid.thumbnailUrl = htmlThumb;
    }
    videos.push(extractedVid);
  } else if (rawVideos.hd || rawVideos.sd) {
    videos.push({
      url: (rawVideos.hd ?? rawVideos.sd) as string,
      fallbackUrl: rawVideos.hd && rawVideos.sd ? rawVideos.sd : undefined,
      thumbnailUrl: htmlThumb,
      mimeType: "video/mp4",
      hasAudio: true,
    });
  }

  const permalink =
    (typeof creationStory.permalink_url === "string" ? creationStory.permalink_url : undefined) ??
    (typeof video.permalink_url === "string" ? video.permalink_url : undefined) ??
    finalUrl;
  const postId =
    creationStory.post_id !== undefined
      ? String(creationStory.post_id)
      : video.id !== undefined
        ? String(video.id)
        : undefined;

  return {
    platform: "facebook",
    sourceUrl,
    finalUrl: cleanUrl(finalUrl),
    permalinkUrl: cleanUrl(permalink),
    postId,
    authorName: authorName ?? "Facebook",
    authorUrl,
    authorAvatar,
    createdAtUnix: createdRaw,
    text,
    images: [],
    videos,
    totalMediaCount: videos.length || undefined,
    stats: {
      reactions: typeof reactions === "number" ? reactions : undefined,
      comments: typeof comments === "number" ? comments : undefined,
      shares: typeof shares === "number" ? shares : undefined,
      views: typeof views === "number" ? views : undefined,
    },
    extractor: "facebook_reel_sjs",
  };
}

const RESERVED_FB_AUTHOR_PATHS = new Set([
  "share",
  "story.php",
  "permalink.php",
  "groups",
  "watch",
  "reel",
  "reels",
  "photo",
  "photo.php",
  "videos",
  "login",
]);

function deriveAuthorUrlFromOgUrl(ogUrl?: string): string | undefined {
  if (!ogUrl) return undefined;
  try {
    const parsed = new URL(ogUrl);
    if (!FB_HOSTS.has(parsed.hostname.toLowerCase())) return undefined;
    const m = /^\/([A-Za-z0-9._-]+)\/posts\//i.exec(parsed.pathname);
    if (!m) return undefined;
    const slug = m[1];
    if (RESERVED_FB_AUTHOR_PATHS.has(slug.toLowerCase())) return undefined;
    return `https://www.facebook.com/${slug}`;
  } catch {
    return undefined;
  }
}

function isShareOrShortFbUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === "fb.watch" || parsed.pathname.toLowerCase().includes("/share/");
  } catch {
    return false;
  }
}

export function parseFacebookHtml(
  rawHtml: string,
  sourceUrl: string,
  finalUrl: string,
): PostData | null {
  const payloads = extractJsonScripts(rawHtml, SJS_MARKERS);
  const candidates: Array<{ score: number; story: Record<string, unknown> }> = [];
  for (const p of payloads) {
    candidates.push(...findStoryCandidates(p));
  }

  const rawVideos = extractVideoUrlsFromRawHtml(rawHtml);
  const pageVideos = { hd: [] as string[], sd: [] as string[] };
  for (const p of payloads) {
    collectVideoUrlsDeep(p, pageVideos);
  }
  if (rawVideos.hd) pushUniqueHttp(pageVideos.hd, rawVideos.hd);
  if (rawVideos.sd) pushUniqueHttp(pageVideos.sd, rawVideos.sd);
  const pageHdSet = new Set(pageVideos.hd);
  const mergedRawVideos = { hd: pageVideos.hd[0], sd: pageVideos.sd[0] };

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const post = parseStoryNode(candidates[0].story, sourceUrl, finalUrl);
    const htmlThumb = extractThumbnailFromRawHtml(rawHtml);
    if (post.videos.length === 0 && (mergedRawVideos.hd || mergedRawVideos.sd)) {
      post.videos.push({
        url: (mergedRawVideos.hd ?? mergedRawVideos.sd) as string,
        fallbackUrl: mergedRawVideos.hd && mergedRawVideos.sd ? mergedRawVideos.sd : undefined,
        thumbnailUrl: htmlThumb,
        mimeType: "video/mp4",
        hasAudio: true,
      });
    } else {
      upgradeSdVideosWithPageHd(post.videos, pageVideos, pageHdSet);
      for (const v of post.videos) {
        if (!v.thumbnailUrl && htmlThumb) v.thumbnailUrl = htmlThumb;
      }
    }
    const targetVideoId = extractTargetVideoId(finalUrl, post.postId);
    const dash = extractDashStreams(payloads, rawHtml, targetVideoId, candidates[0].story);
    applyDashUpgrade(post.videos, dash, extractDurationSeconds(payloads, candidates[0].story), htmlThumb);
    return post;
  }

  const reelCandidates: Array<{ score: number; node: Record<string, unknown> }> = [];
  for (const p of payloads) {
    reelCandidates.push(...findReelCandidates(p));
  }
  if (reelCandidates.length > 0) {
    reelCandidates.sort((a, b) => b.score - a.score);
    const reel = parseReelNode(reelCandidates[0].node, rawHtml, sourceUrl, finalUrl, mergedRawVideos);
    upgradeSdVideosWithPageHd(reel.videos, pageVideos, pageHdSet);
    const targetVideoId = extractTargetVideoId(finalUrl, reel.postId);
    const dash = extractDashStreams(payloads, rawHtml, targetVideoId, reelCandidates[0].node);
    const htmlThumb = extractThumbnailFromRawHtml(rawHtml);
    applyDashUpgrade(reel.videos, dash, extractDurationSeconds(payloads, reelCandidates[0].node), htmlThumb);
    if (reel.text || reel.videos.length > 0) {
      return reel;
    }
  }

  const { first } = extractMetaTags(rawHtml);
  const ogVideo = first["og:video:secure_url"] ?? first["og:video"] ?? first["og:video:url"];
  const ogImage = first["og:image"];
  const desc = first["og:description"] ?? first.description;
  const title = first["og:title"];
  const targetVideoId = extractTargetVideoId(first["og:url"] ?? finalUrl);
  const ogDash = extractDashStreams(payloads, rawHtml, targetVideoId);
  if (!desc && !ogImage && !ogVideo && !mergedRawVideos.hd && !mergedRawVideos.sd && ogDash.videos.length === 0) return null;
  if ((title === "Facebook" || title === "Log into Facebook") && !desc && !ogVideo && !mergedRawVideos.hd && ogDash.videos.length === 0) {
    return null;
  }

  const ogMeta = parseFacebookOgMetadata(title, desc);
  const ogImageAlt = first["og:image:alt"];
  const isProfilePic = Boolean(
    ogImage &&
      (ogImageAlt === ogMeta.authorName ||
        (/\/t39\.30808-1\//i.test(ogImage) && (first["twitter:card"] ?? "").toLowerCase() === "summary")),
  );
  const htmlAvatar = extractAvatarFromRawHtml(rawHtml);
  const authorAvatar = isProfilePic ? (htmlAvatar ?? ogImage) : htmlAvatar;
  const nonProfileOgImage = ogImage && ogImage.startsWith("http") && !isProfilePic ? ogImage : undefined;
  const videoUrl = mergedRawVideos.hd ?? ogVideo ?? mergedRawVideos.sd;
  const videos: MediaVideo[] =
    videoUrl && videoUrl.startsWith("http")
      ? [{
          url: videoUrl,
          fallbackUrl: mergedRawVideos.sd !== videoUrl ? mergedRawVideos.sd : undefined,
          thumbnailUrl: nonProfileOgImage,
          mimeType: "video/mp4",
          hasAudio: true,
        }]
      : [];
  applyDashUpgrade(videos, ogDash, extractDurationSeconds(payloads), nonProfileOgImage);
  const images: MediaImage[] =
    videos.length === 0 && nonProfileOgImage ? [{ url: nonProfileOgImage }] : [];

  return {
    platform: "facebook",
    sourceUrl,
    finalUrl: cleanUrl(finalUrl),
    permalinkUrl: first["og:url"] ? cleanUrl(first["og:url"]) : undefined,
    authorName: ogMeta.authorName,
    authorUrl: deriveAuthorUrlFromOgUrl(first["og:url"]),
    authorAvatar,
    text: ogMeta.text,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: ogMeta.stats,
    extractor: "facebook_opengraph_fallback",
  };
}

async function fetchWithBrowser(
  targetUrl: string,
  sourceUrl: string,
  ctx: FetchContext,
): Promise<{ post: PostData | null; hitLogin: boolean }> {
  const headers: Record<string, string> = { ...BROWSER_HEADERS };
  if (ctx.env.FB_COOKIE) headers.Cookie = ctx.env.FB_COOKIE;

  try {
    const resp = await safeFetch(targetUrl, { headers, maxBytes: 10_000_000 });
    if (resp.status !== 200) {
      return { post: null, hitLogin: false };
    }
    const finalPath = new URL(resp.url).pathname.toLowerCase();
    if (finalPath.includes("/login") || finalPath.includes("checkpoint")) {
      return { post: null, hitLogin: true };
    }
    return { post: parseFacebookHtml(resp.text(), sourceUrl, resp.url), hitLogin: false };
  } catch {
    return { post: null, hitLogin: false };
  }
}

async function fetchWithDiscordBot(
  targetUrl: string,
  sourceUrl: string,
): Promise<{ post: PostData | null; canonicalUrl?: string; hitLogin: boolean }> {
  try {
    const resp = await safeFetch(targetUrl, {
      headers: { "User-Agent": DISCORD_BOT_UA, Accept: "text/html" },
      maxBytes: 2_000_000,
      timeoutMs: 10_000,
    });
    if (resp.status !== 200) {
      return { post: null, hitLogin: false };
    }
    const finalPath = new URL(resp.url).pathname.toLowerCase();
    if (finalPath.includes("/login") || finalPath.includes("checkpoint")) {
      return { post: null, hitLogin: true };
    }
    const html = resp.text();
    const { first } = extractMetaTags(html);
    const ogUrl = first["og:url"];
    const canonicalUrl =
      ogUrl &&
      ogUrl.startsWith("http") &&
      canHandleFacebook(ogUrl) &&
      !isShareOrShortFbUrl(ogUrl) &&
      !ogUrl.toLowerCase().includes("/login")
        ? ogUrl
        : undefined;
    const post = parseFacebookHtml(html, sourceUrl, resp.url);
    return { post, canonicalUrl, hitLogin: false };
  } catch {
    return { post: null, hitLogin: false };
  }
}

async function fetchFacebook(url: string, ctx: FetchContext): Promise<PostData> {
  const norm = normalizeFbUrl(url);
  let sawLogin = false;

  if (isShareOrShortFbUrl(norm)) {
    const botRes = await fetchWithDiscordBot(norm, url);
    sawLogin = sawLogin || botRes.hitLogin;

    if (botRes.canonicalUrl) {
      const ssrRes = await fetchWithBrowser(botRes.canonicalUrl, url, ctx);
      sawLogin = sawLogin || ssrRes.hitLogin;
      if (ssrRes.post) {
        if (!ssrRes.post.authorAvatar && botRes.post?.authorAvatar) {
          ssrRes.post.authorAvatar = botRes.post.authorAvatar;
        }
        return ssrRes.post;
      }
    }

    if (botRes.post) {
      return botRes.post;
    }

    const fallbackBrowser = await fetchWithBrowser(norm, url, ctx);
    sawLogin = sawLogin || fallbackBrowser.hitLogin;
    if (fallbackBrowser.post) {
      return fallbackBrowser.post;
    }
  } else {
    const browserRes = await fetchWithBrowser(norm, url, ctx);
    sawLogin = sawLogin || browserRes.hitLogin;
    if (browserRes.post) {
      return browserRes.post;
    }

    const botRes = await fetchWithDiscordBot(norm, url);
    sawLogin = sawLogin || botRes.hitLogin;
    if (botRes.post) {
      return botRes.post;
    }
  }

  if (sawLogin) {
    throw new CrawlError(
      "Facebook redirected to login/checkpoint (set FB_COOKIE for login-walled public posts).",
      "login_required",
    );
  }
  throw new CrawlError(
    "Could not extract Facebook post data (may be private or blocked on edge IP).",
    "parse_failed",
  );
}

export const facebookProvider: PlatformProvider = {
  name: "facebook",
  label: "Facebook",
  color: 0x1877f2,
  domainsSummary: "facebook.com, fb.watch",
  supportsVideo: true,
  canHandle: canHandleFacebook,
  fetch: fetchFacebook,
};
