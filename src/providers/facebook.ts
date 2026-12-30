/** Facebook extractor (public posts, photos, Reels & Watch HD MP4) via SSR JSON + OG fallback. */

import {
  BROWSER_HEADERS,
  cleanUrl,
  decodeHtmlEntities,
  extractJsonScripts,
  extractMetaTags,
  getIn,
  safeFetch,
} from "../http.js";
import {
  CrawlError,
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
  "attached_story",
  "RelayPrefetchedStreamCache",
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

function extractBestVideo(media: Record<string, unknown>): MediaVideo | null {
  const hd =
    (typeof media.browser_native_hd_url === "string" ? media.browser_native_hd_url : undefined) ??
    (typeof media.playable_url_quality_hd === "string" ? media.playable_url_quality_hd : undefined) ??
    (typeof getIn(media, "videoDeliveryLegacyFields", "browser_native_hd_url") === "string"
      ? (getIn(media, "videoDeliveryLegacyFields", "browser_native_hd_url") as string)
      : undefined);
  const sd =
    (typeof media.browser_native_sd_url === "string" ? media.browser_native_sd_url : undefined) ??
    (typeof media.playable_url === "string" ? media.playable_url : undefined) ??
    (typeof getIn(media, "videoDeliveryLegacyFields", "browser_native_sd_url") === "string"
      ? (getIn(media, "videoDeliveryLegacyFields", "browser_native_sd_url") as string)
      : undefined);

  const chosen = hd ?? sd;
  if (!chosen || !chosen.startsWith("http")) return null;
  const thumb = getIn(media, "preferred_thumbnail", "image", "uri");
  return {
    url: chosen,
    fallbackUrl: hd && sd && hd !== sd ? sd : undefined,
    width: typeof media.width === "number" ? media.width : undefined,
    height: typeof media.height === "number" ? media.height : hd ? 1080 : undefined,
    duration:
      typeof media.playable_duration_in_ms === "number"
        ? Math.round(media.playable_duration_in_ms / 1000)
        : undefined,
    thumbnailUrl: typeof thumb === "string" ? thumb : undefined,
    mimeType: "video/mp4",
    hasAudio: true,
  };
}

function extractVideoUrlsFromRawHtml(rawHtml: string): { hd?: string; sd?: string } {
  const unescape = (s: string): string =>
    decodeHtmlEntities(s.replace(/\\\//g, "/").replace(/\\u0025/g, "%").replace(/\\u0026/g, "&"));
  const hdMatch = /"(?:browser_native_hd_url|playable_url_quality_hd)"\s*:\s*"(https:[^"]+)"/.exec(rawHtml);
  const sdMatch = /"(?:browser_native_sd_url|playable_url)"\s*:\s*"(https:[^"]+)"/.exec(rawHtml);
  return {
    hd: hdMatch ? unescape(hdMatch[1]) : undefined,
    sd: sdMatch ? unescape(sdMatch[1]) : undefined,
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

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const post = parseStoryNode(candidates[0].story, sourceUrl, finalUrl);
    if (post.videos.length === 0 && (rawVideos.hd || rawVideos.sd)) {
      post.videos.push({
        url: (rawVideos.hd ?? rawVideos.sd) as string,
        fallbackUrl: rawVideos.hd && rawVideos.sd ? rawVideos.sd : undefined,
        height: rawVideos.hd ? 1080 : undefined,
        mimeType: "video/mp4",
        hasAudio: true,
      });
    }
    return post;
  }

  const { first } = extractMetaTags(rawHtml);
  const ogVideo = first["og:video:secure_url"] ?? first["og:video"] ?? first["og:video:url"];
  const ogImage = first["og:image"];
  const desc = first["og:description"] ?? first.description;
  const title = first["og:title"];
  if (!desc && !ogImage && !ogVideo && !rawVideos.hd && !rawVideos.sd) return null;
  if ((title === "Facebook" || title === "Log into Facebook") && !desc && !ogVideo && !rawVideos.hd) {
    return null;
  }

  const videoUrl = rawVideos.hd ?? ogVideo ?? rawVideos.sd;
  const videos: MediaVideo[] =
    videoUrl && videoUrl.startsWith("http")
      ? [{ url: videoUrl, fallbackUrl: rawVideos.sd, mimeType: "video/mp4", hasAudio: true }]
      : [];
  const images: MediaImage[] =
    videos.length === 0 && ogImage && ogImage.startsWith("http") ? [{ url: ogImage }] : [];

  return {
    platform: "facebook",
    sourceUrl,
    finalUrl: cleanUrl(finalUrl),
    permalinkUrl: first["og:url"] ? cleanUrl(first["og:url"]) : undefined,
    authorName: title,
    text: desc,
    images,
    videos,
    totalMediaCount: images.length + videos.length || undefined,
    stats: {},
    extractor: "facebook_opengraph_fallback",
  };
}

async function fetchFacebook(url: string, ctx: FetchContext): Promise<PostData> {
  const norm = normalizeFbUrl(url);
  const headers: Record<string, string> = { ...BROWSER_HEADERS };
  if (ctx.env.FB_COOKIE) headers.Cookie = ctx.env.FB_COOKIE;

  const resp = await safeFetch(norm, { headers, maxBytes: 10_000_000 });
  if (resp.status !== 200) {
    throw new CrawlError(`Facebook returned HTTP ${resp.status}`, "http_error");
  }
  const finalPath = new URL(resp.url).pathname.toLowerCase();
  if (finalPath.includes("/login") || finalPath.includes("checkpoint")) {
    throw new CrawlError(
      "Facebook redirected to login/checkpoint (set FB_COOKIE for login-walled public posts).",
      "login_required",
    );
  }

  const post = parseFacebookHtml(resp.text(), url, resp.url);
  if (!post) {
    throw new CrawlError(
      "Could not extract Facebook post data (may be private or blocked on edge IP).",
      "parse_failed",
    );
  }
  return post;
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
