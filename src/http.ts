/** SSRF-safe HTTP helpers, URL hygiene, and lightweight HTML/JSON scanners. */

import { CrawlError } from "./types.js";

export const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Upgrade-Insecure-Requests": "1",
};

export const IMAGE_HEADERS: Record<string, string> = {
  "User-Agent": BROWSER_HEADERS["User-Agent"],
  Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
};

export const API_HEADERS: Record<string, string> = {
  "User-Agent": "repost-bot/2.0 (+https://github.com/yammdd/repost-bot)",
  Accept: "application/json",
};

export const DISCORD_BOT_UA =
  "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)";

const TRACKING_PARAMS = new Set([
  "fbclid",
  "rdid",
  "share_url",
  "mibextid",
  "__cft__[0]",
  "__tn__",
  "igsh",
  "igshid",
  "xmt",
  "slof",
  "ref",
  "ref_src",
  "ref_url",
  "s",
  "t",
  "si",
  "feature",
  "_r",
  "_t",
  "is_from_webapp",
  "sender_device",
]);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && octets[2] === 0) return true;
  if (a === 192 && b === 0 && octets[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function parseIpv4Literal(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isPrivateIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  // IPv4-mapped IPv6 ::ffff:a.b.c.d or ::ffff:XXXX:XXXX
  if (host.startsWith("::ffff:")) {
    const rest = host.slice(7);
    const v4 = parseIpv4Literal(rest);
    if (v4) return isPrivateIpv4(v4);
    const hexParts = rest.split(":");
    if (hexParts.length === 2 && hexParts.every((h) => /^[0-9a-f]{1,4}$/.test(h))) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return isPrivateIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
    }
  }
  const firstHextet = host.split(":")[0];
  if (firstHextet && /^[0-9a-f]{1,4}$/.test(firstHextet)) {
    const val = parseInt(firstHextet, 16);
    if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((val & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  }
  return false;
}

/** Strict syntactic SSRF guard allowing only public http(s) URLs. */
export function isSafePublicUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!host || BLOCKED_HOSTNAMES.has(host)) return false;
  if (
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    host.endsWith(".home.arpa")
  ) {
    return false;
  }

  if (host.startsWith("[") || host.includes(":")) {
    return !isPrivateIpv6(host);
  }

  const v4 = parseIpv4Literal(host);
  if (v4) {
    return !isPrivateIpv4(v4);
  }

  // Reject single-label intranet hostnames and decimal/hex IP literals
  if (!host.includes(".") || /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return false;
  }
  return true;
}

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  method?: string;
  body?: string | Uint8Array;
  maxRedirects?: number;
  maxBytes?: number;
  timeoutMs?: number;
}

export interface SafeResponse {
  status: number;
  url: string;
  headers: Headers;
  bytes: Uint8Array;
  text(): string;
  json<T = unknown>(): T;
}

async function readStreamWithLimit(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const cl = response.headers.get("content-length");
  if (cl && /^\d+$/.test(cl) && Number(cl) > maxBytes) {
    throw new CrawlError(
      `Response exceeds max size (${maxBytes} bytes).`,
      "too_large",
    );
  }

  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new CrawlError(
          `Response stream exceeded max size (${maxBytes} bytes).`,
          "too_large",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Fetch with hop-by-hop SSRF redirect validation, timeout, and streaming byte cap.
 */
export async function safeFetch(
  url: string,
  options: SafeFetchOptions = {},
): Promise<SafeResponse> {
  const {
    headers = {},
    method = "GET",
    body,
    maxRedirects = 6,
    maxBytes = 8_000_000,
    timeoutMs = 12_000,
  } = options;

  let current = url;
  let currentMethod = method.toUpperCase();
  let currentBody = body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isSafePublicUrl(current)) {
      throw new CrawlError(
        `Blocked unsafe or non-public URL: ${current}`,
        "ssrf_blocked",
      );
    }

    const resp = await fetch(current, {
      method: currentMethod,
      headers,
      body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : currentBody,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (
      resp.status === 301 ||
      resp.status === 302 ||
      resp.status === 303 ||
      resp.status === 307 ||
      resp.status === 308
    ) {
      const location = resp.headers.get("location");
      if (!location) {
        const bytes = await readStreamWithLimit(resp, maxBytes);
        return buildSafeResponse(resp.status, current, resp.headers, bytes);
      }
      const nextUrl = new URL(location, current).toString();
      if (!isSafePublicUrl(nextUrl)) {
        throw new CrawlError(
          `Blocked unsafe redirect target: ${nextUrl}`,
          "ssrf_blocked",
        );
      }
      if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && currentMethod === "POST")) {
        currentMethod = "GET";
        currentBody = undefined;
      }
      current = nextUrl;
      continue;
    }

    const bytes =
      currentMethod === "HEAD"
        ? new Uint8Array(0)
        : await readStreamWithLimit(resp, maxBytes);
    return buildSafeResponse(resp.status, current, resp.headers, bytes);
  }

  throw new CrawlError(`Too many redirects fetching ${url}`, "http_error");
}

function buildSafeResponse(
  status: number,
  url: string,
  headers: Headers,
  bytes: Uint8Array,
): SafeResponse {
  let cachedText: string | undefined;
  return {
    status,
    url,
    headers,
    bytes,
    text(): string {
      if (cachedText === undefined) {
        cachedText = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(bytes);
      }
      return cachedText;
    },
    json<T = unknown>(): T {
      return JSON.parse(this.text()) as T;
    },
  };
}

export interface HeadResult {
  status: number;
  url: string;
  contentLength: number | null;
  contentType: string;
  acceptRanges: boolean;
}

/** SSRF-safe HEAD probe following safe redirects to check media size before buffering. */
export async function safeHead(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 8_000,
): Promise<HeadResult> {
  const resp = await safeFetch(url, {
    method: "HEAD",
    headers,
    timeoutMs,
    maxBytes: 1,
  });
  const cl = resp.headers.get("content-length");
  return {
    status: resp.status,
    url: resp.url,
    contentLength: cl && /^\d+$/.test(cl) ? Number(cl) : null,
    contentType: resp.headers.get("content-type") ?? "",
    acceptRanges: (resp.headers.get("accept-ranges") ?? "").toLowerCase().includes("bytes"),
  };
}

/** Strip common tracking query parameters and URL fragment while keeping essential IDs. */
export function cleanUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower) || lower.startsWith("utm_")) {
      parsed.searchParams.delete(key);
    }
  }
  return parsed.toString();
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (m, ent: string) => {
    switch (ent) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return " ";
      default:
        if (ent.startsWith("#x") || ent.startsWith("#X")) {
          const code = parseInt(ent.slice(2), 16);
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : m;
        }
        if (ent.startsWith("#")) {
          const code = parseInt(ent.slice(1), 10);
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : m;
        }
        return m;
    }
  });
}

export function stripHtmlTags(input: string): string {
  const withBreaks = input
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p\s*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withBreaks)
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseTagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tag)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
}

/** Lightweight <meta> tag extractor (avoids DOM parsing overhead inside Workers). */
export function extractMetaTags(html: string): {
  first: Record<string, string>;
  all: Record<string, string[]>;
} {
  const first: Record<string, string> = {};
  const all: Record<string, string[]> = {};
  const metaRe = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[0]);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    const content = attrs.content;
    if (!key || content === undefined || content === "") continue;
    if (first[key] === undefined) {
      first[key] = content;
    }
    if (!all[key]) all[key] = [];
    all[key].push(content);
  }
  return { first, all };
}

/** Fast indexOf-based extractor for `<script type="application/json">` blocks. */
export function extractJsonScripts(
  html: string,
  markers: readonly string[] = [],
): unknown[] {
  const results: unknown[] = [];
  const lower = html.toLowerCase();
  let pos = 0;

  while (pos < html.length) {
    const start = lower.indexOf("<script", pos);
    if (start === -1) break;
    const tagEnd = html.indexOf(">", start);
    if (tagEnd === -1) break;
    const openTag = lower.slice(start, tagEnd + 1);
    const close = lower.indexOf("</script", tagEnd + 1);
    if (close === -1) break;

    if (openTag.includes("application/json")) {
      const raw = html.slice(tagEnd + 1, close).trim();
      if (
        raw.length >= 2 &&
        (markers.length === 0 || markers.some((m) => raw.includes(m)))
      ) {
        try {
          results.push(JSON.parse(raw));
        } catch {
          // Skip malformed script JSON blocks
        }
      }
    }
    pos = close + 9;
  }

  return results;
}

/** Extract a balanced JSON object starting right after `prefix` inside HTML/JS text. */
export function extractJsonAfter(source: string, marker: string): unknown | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf("{", idx + marker.length);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function getIn(obj: unknown, ...keys: string[]): unknown {
  let cur: unknown = obj;
  for (const k of keys) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function parseXmlAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i");
  const m = re.exec(tag);
  return m?.[1] ? decodeHtmlEntities(m[1]) : undefined;
}

export function parsePositiveInt(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.trunc(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined;
  }
  return undefined;
}

export function parseIsoToUnix(iso: string | undefined | null): number | undefined {
  if (!iso || typeof iso !== "string") return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  return Math.floor(ms / 1000);
}
