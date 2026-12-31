/** HMAC-SHA256 signed zero-copy media stream proxy for heavy 1080p videos & protected CDNs. */

import { BROWSER_HEADERS, isSafePublicUrl } from "./http.js";
import type { Env } from "./types.js";

const DEFAULT_PROXY_TTL_SECONDS = 60 * 60 * 24; // 24 hours

const ALLOWED_PROXY_SUFFIXES: readonly string[] = [
  "twimg.com",
  "pximg.net",
  "bsky.app",
  "bsky.network",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "tiktokcdn-in.com",
  "tiktokv.com",
  "tiktokv.us",
  "tikwm.com",
  "muscdn.com",
  "byteoversea.com",
  "ttwstatic.com",
  "fbcdn.net",
  "cdninstagram.com",
  "redd.it",
  "redditmedia.com",
  "twitchcdn.net",
  "twitch.tv",
  "tumblr.com",
  "ytimg.com",
  "googlevideo.com",
  "rxddit.com",
  "kkinstagram.com",
  "vxinstagram.com",
  "fixthreads.net",
  "phixiv.net",
  "fxtwitter.com",
  "vxtwitter.com",
  "akamaihd.net",
];

const ALLOWED_REFERER_SUFFIXES: readonly string[] = [
  "pixiv.net",
  "tiktok.com",
  "instagram.com",
  "facebook.com",
  "threads.com",
  "threads.net",
  "twitch.tv",
  "tumblr.com",
  "reddit.com",
  "x.com",
  "twitter.com",
  "bsky.app",
];

const HOP_BY_HOP_SAFE_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "etag",
  "last-modified",
] as const;

export function base64UrlEncode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function matchesSuffix(host: string, suffixes: readonly string[]): boolean {
  const lower = host.toLowerCase().replace(/\.+$/, "");
  return suffixes.some((s) => lower === s || lower.endsWith(`.${s}`));
}

/** Check whether a URL is allowed to be streamed through `/m/*`. */
export function isAllowedProxyUrl(rawUrl: string, env?: Partial<Env>): boolean {
  if (!isSafePublicUrl(rawUrl)) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (matchesSuffix(host, ALLOWED_PROXY_SUFFIXES)) return true;

  // Allow Bluesky self-hosted PDS blob endpoint signed by our Worker
  if (
    parsed.pathname === "/xrpc/com.atproto.sync.getBlob" &&
    parsed.searchParams.has("did") &&
    parsed.searchParams.has("cid")
  ) {
    return true;
  }

  // Allow user-configured Cobalt instance host
  if (env?.COBALT_API_URL) {
    try {
      const cobaltHost = new URL(env.COBALT_API_URL).hostname.toLowerCase();
      if (host === cobaltHost) return true;
    } catch {
      // Ignore malformed COBALT_API_URL
    }
  }

  return false;
}

function isAllowedReferer(rawReferer: string): boolean {
  if (!isSafePublicUrl(rawReferer)) return false;
  try {
    return matchesSuffix(new URL(rawReferer).hostname, ALLOWED_REFERER_SUFFIXES);
  } catch {
    return false;
  }
}

export async function resolveProxySecret(env: Env): Promise<string> {
  if (env.PROXY_SIGNING_KEY && env.PROXY_SIGNING_KEY.trim().length > 0) {
    return env.PROXY_SIGNING_KEY.trim();
  }
  const seed = new TextEncoder().encode(
    `repost-bot:proxy-v1:${env.DISCORD_PUBLIC_KEY || "dev-fallback"}`,
  );
  const digest = await crypto.subtle.digest("SHA-256", seed);
  return bytesToHex(new Uint8Array(digest));
}

async function computeHmacHex(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

export interface SignProxyOptions {
  origin: string;
  targetUrl: string;
  filename: string;
  referer?: string;
  ttlSeconds?: number;
  secret: string;
  nowUnix?: number;
}

export async function signProxyUrl(opts: SignProxyOptions): Promise<string> {
  const cleanFilename = opts.filename.replace(/[^A-Za-z0-9._-]/g, "_") || "media.mp4";
  const u = base64UrlEncode(opts.targetUrl);
  const r = opts.referer ? base64UrlEncode(opts.referer) : "";
  const exp = String((opts.nowUnix ?? Math.floor(Date.now() / 1000)) + (opts.ttlSeconds ?? DEFAULT_PROXY_TTL_SECONDS));
  const canonical = `${cleanFilename}|${u}|${r}|${exp}`;
  const sig = await computeHmacHex(canonical, opts.secret);

  const url = new URL(`/m/${encodeURIComponent(cleanFilename)}`, opts.origin);
  url.searchParams.set("u", u);
  if (r) url.searchParams.set("r", r);
  url.searchParams.set("exp", exp);
  url.searchParams.set("sig", sig);
  return url.toString();
}

export async function handleMediaProxy(
  request: Request,
  env: Env,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }

  const reqUrl = new URL(request.url);
  if (!reqUrl.pathname.startsWith("/m/")) {
    return new Response("Not found", { status: 404 });
  }

  const filename = decodeURIComponent(reqUrl.pathname.slice(3));
  const u = reqUrl.searchParams.get("u") ?? "";
  const r = reqUrl.searchParams.get("r") ?? "";
  const exp = reqUrl.searchParams.get("exp") ?? "";
  const sig = (reqUrl.searchParams.get("sig") ?? "").toLowerCase();

  if (!filename || !u || !exp || !/^\d+$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) {
    return new Response("Invalid proxy parameters", { status: 400 });
  }

  const nowUnix = Math.floor(Date.now() / 1000);
  if (Number(exp) < nowUnix) {
    return new Response("Proxy link expired", { status: 410 });
  }

  const secret = await resolveProxySecret(env);
  const expectedSig = await computeHmacHex(`${filename}|${u}|${r}|${exp}`, secret);
  if (!timingSafeEqualHex(sig, expectedSig)) {
    return new Response("Invalid signature", { status: 403 });
  }

  const targetUrl = base64UrlDecode(u);
  if (!targetUrl || !isAllowedProxyUrl(targetUrl, env)) {
    return new Response("Target URL not allowed", { status: 403 });
  }

  const upstreamHeaders = new Headers({
    "User-Agent": BROWSER_HEADERS["User-Agent"],
    Accept: "*/*",
  });

  if (r) {
    const referer = base64UrlDecode(r);
    if (referer && isAllowedReferer(referer)) {
      upstreamHeaders.set("Referer", referer);
    }
  }

  const range = request.headers.get("range");
  if (range) upstreamHeaders.set("Range", range);
  const ifRange = request.headers.get("if-range");
  if (ifRange) upstreamHeaders.set("If-Range", ifRange);

  let current = targetUrl;
  let upstream: Response | null = null;
  let headFallbackTotalBytes: string | null = null;
  for (let hop = 0; hop <= 4; hop++) {
    if (!isSafePublicUrl(current)) {
      return new Response("Blocked unsafe upstream redirect", { status: 403 });
    }
    const resp = await fetch(current, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 3600, "400-599": 0 } },
    } as RequestInit);

    if (
      resp.status === 301 ||
      resp.status === 302 ||
      resp.status === 303 ||
      resp.status === 307 ||
      resp.status === 308
    ) {
      const location = resp.headers.get("location");
      if (!location) {
        upstream = resp;
        break;
      }
      current = new URL(location, current).toString();
      continue;
    }

    if (
      request.method === "HEAD" &&
      (resp.status === 403 || resp.status === 405 || resp.status === 501 || resp.status === 503)
    ) {
      const rangeHeaders = new Headers(upstreamHeaders);
      rangeHeaders.set("Range", "bytes=0-0");
      const retryResp = await fetch(current, {
        method: "GET",
        headers: rangeHeaders,
        redirect: "manual",
        signal: AbortSignal.timeout(25_000),
      });
      await retryResp.body?.cancel().catch(() => {});
      if (retryResp.status === 206 || retryResp.status === 200) {
        const cr = retryResp.headers.get("content-range") ?? "";
        const m = /\/(\d+)$/.exec(cr.trim());
        headFallbackTotalBytes = m?.[1] ?? retryResp.headers.get("content-length");
        const synthHeaders = new Headers();
        for (const h of ["content-type", "etag", "last-modified"] as const) {
          const v = retryResp.headers.get(h);
          if (v) synthHeaders.set(h, v);
        }
        if (headFallbackTotalBytes) synthHeaders.set("content-length", headFallbackTotalBytes);
        upstream = new Response(null, { status: 200, headers: synthHeaders });
        break;
      }
    }

    upstream = resp;
    break;
  }

  if (!upstream) {
    return new Response("Too many upstream redirects", { status: 502 });
  }

  const outHeaders = new Headers();
  for (const h of HOP_BY_HOP_SAFE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  if (!outHeaders.has("content-type")) {
    outHeaders.set(
      "content-type",
      filename.endsWith(".mp4") ? "video/mp4" : "application/octet-stream",
    );
  }
  outHeaders.set("accept-ranges", "bytes");
  outHeaders.set("cache-control", "public, max-age=3600");
  outHeaders.set("x-content-type-options", "nosniff");
  outHeaders.set("content-disposition", `inline; filename="${filename.replace(/"/g, "")}"`);

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  });
}
