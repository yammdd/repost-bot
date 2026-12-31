/** Shared environment bindings, data models, and provider contracts. */

export interface Env {
  DISCORD_APP_ID: string;
  DISCORD_PUBLIC_KEY: string;
  PROXY_SIGNING_KEY?: string;
  ALLOWED_CHANNEL_IDS?: string;
  COBALT_API_URL?: string;
  FB_COOKIE?: string;
  IG_COOKIE?: string;
  DB?: D1Database;
  VAULT_MASTER_KEY?: string;
  DEFAULT_TARGET_LANGUAGE?: string;
  LLM_REQUEST_TIMEOUT_SECONDS?: string;
  SMOKE_TEST_TIMEOUT_SECONDS?: string;
  TRANSLATION_CACHE_TTL_SECONDS?: string;
  ALLOW_LOCAL_ENDPOINTS?: string;
}

export type CrawlErrorReason =
  | "not_found"
  | "login_required"
  | "rate_limited"
  | "ssrf_blocked"
  | "too_large"
  | "http_error"
  | "parse_failed"
  | "unsupported"
  | "invalid_url"
  | "error";

export class CrawlError extends Error {
  readonly reason: CrawlErrorReason;

  constructor(message: string, reason: CrawlErrorReason = "error") {
    super(message);
    this.name = "CrawlError";
    this.reason = reason;
  }
}

export interface MediaImage {
  url: string;
  width?: number;
  height?: number;
  alt?: string;
  headers?: Record<string, string>;
  mediaId?: string;
}

export interface DashVideoVariant {
  url: string;
  width?: number;
  height?: number;
  bitrate?: number;
  codecs?: string;
  contentLength?: number;
}

export interface MediaVideo {
  url: string;
  fallbackUrl?: string;
  fallbackVariants?: DashVideoVariant[];
  audioUrl?: string;
  dashVariants?: DashVideoVariant[];
  width?: number;
  height?: number;
  duration?: number;
  bitrate?: number;
  contentLength?: number;
  audioContentLength?: number;
  thumbnailUrl?: string;
  alt?: string;
  headers?: Record<string, string>;
  mimeType?: string;
  hasAudio?: boolean;
}

export interface ExternalLink {
  url: string;
  title?: string;
  source?: string;
}

export interface PostStats {
  reactions?: number;
  comments?: number;
  shares?: number;
  views?: number;
}

export interface PostData {
  platform: string;
  sourceUrl: string;
  finalUrl: string;
  permalinkUrl?: string;
  postId?: string;
  authorName?: string;
  authorHandle?: string;
  authorUrl?: string;
  authorAvatar?: string;
  groupName?: string;
  groupUrl?: string;
  createdAtUnix?: number;
  text?: string;
  communityNote?: string;
  images: MediaImage[];
  videos: MediaVideo[];
  totalMediaCount?: number;
  isNsfw?: boolean;
  externalLink?: ExternalLink;
  sharedPost?: PostData;
  stats: PostStats;
  notice?: string;
  extractor: string;
}

export interface FetchContext {
  env: Env;
  origin: string;
}

export interface PlatformProvider {
  readonly name: string;
  readonly label: string;
  readonly color: number;
  readonly domainsSummary: string;
  readonly supportsVideo: boolean;
  canHandle(url: string): boolean;
  fetch(url: string, ctx: FetchContext): Promise<PostData>;
}

export interface MatchedLink {
  provider: string;
  url: string;
  spoiler: boolean;
}
