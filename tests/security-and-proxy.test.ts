import { describe, expect, it, vi } from "vitest";
import { verifyDiscordSignature } from "../src/discord.js";
import { cleanUrl, extractJsonScripts, extractMetaTags, isSafePublicUrl } from "../src/http.js";
import { detectImageFormat, detectVideoFormat } from "../src/media.js";
import {
  handleMediaProxy,
  isAllowedProxyUrl,
  resolveProxySecret,
  signProxyUrl,
} from "../src/proxy.js";
import type { Env } from "../src/types.js";

const TEST_ENV: Env = {
  DISCORD_APP_ID: "1234567890",
  DISCORD_PUBLIC_KEY: "00".repeat(32),
  PROXY_SIGNING_KEY: "super-secret-proxy-signing-key-test",
};

function bytesToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("Ed25519 Discord signature verification", () => {
  it("accepts valid signatures and rejects tampered body or headers", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const rawPub = (await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer;
    const pubHex = bytesToHex(rawPub);
    const timestamp = "1735555555";
    const body = '{"type":1}';
    const sigBuf = await crypto.subtle.sign(
      { name: "Ed25519" },
      keyPair.privateKey,
      new TextEncoder().encode(timestamp + body),
    );
    const sigHex = bytesToHex(sigBuf);

    expect(await verifyDiscordSignature(body, sigHex, timestamp, pubHex)).toBe(true);
    expect(await verifyDiscordSignature('{"type":2}', sigHex, timestamp, pubHex)).toBe(false);
    expect(await verifyDiscordSignature(body, sigHex, "1735555556", pubHex)).toBe(false);
    expect(await verifyDiscordSignature(body, null, timestamp, pubHex)).toBe(false);
    expect(await verifyDiscordSignature(body, "zz", timestamp, pubHex)).toBe(false);
  });
});

describe("SSRF guard and URL hygiene", () => {
  it("allows public URLs and blocks loopback/private/link-local/metadata/intranet URLs", () => {
    expect(isSafePublicUrl("https://video.twimg.com/ext_tw_video/1/vid.mp4")).toBe(true);
    expect(isSafePublicUrl("https://8.8.8.8/file.png")).toBe(true);

    const blocked = [
      "http://127.0.0.1/admin",
      "http://localhost:8787/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/secret",
      "http://172.16.5.4/internal",
      "http://192.168.1.1/router",
      "http://100.64.0.1/cgnat",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[fc00::1]/",
      "http://[fe80::1]/",
      "http://metadata.google.internal/",
      "http://intranet/file",
      "http://2130706433/",
      "http://user:pass@example.com/",
      "file:///etc/passwd",
      "ftp://example.com/a.jpg",
    ];
    for (const url of blocked) {
      expect(isSafePublicUrl(url), `should block ${url}`).toBe(false);
    }
  });

  it("strips tracking query parameters while preserving post IDs", () => {
    expect(
      cleanUrl("https://www.facebook.com/photo/?fbid=123&set=a.456&fbclid=TRACK&utm_source=x#frag"),
    ).toBe("https://www.facebook.com/photo/?fbid=123&set=a.456");
    expect(cleanUrl("https://x.com/user/status/42?s=20&t=abc&si=xyz")).toBe(
      "https://x.com/user/status/42",
    );
  });

  it("extracts meta tags and JSON scripts cleanly", () => {
    const html = `
      <html><head>
        <meta content="https://cdn.example.com/a.jpg&amp;v=1" property="og:image" />
        <meta name="description" content='Hello &quot;world&quot;' />
      </head><body>
        <script type="application/json">{"comet_sections":{"ok":true}}</script>
        <script type="application/json">{"unrelated":1}</script>
      </body></html>
    `;
    const { first } = extractMetaTags(html);
    expect(first["og:image"]).toBe("https://cdn.example.com/a.jpg&v=1");
    expect(first.description).toBe('Hello "world"');

    const scripts = extractJsonScripts(html, ["comet_sections"]);
    expect(scripts).toHaveLength(1);
    expect((scripts[0] as Record<string, unknown>).comet_sections).toEqual({ ok: true });
  });
});

describe("Magic-byte media format detectors", () => {
  it("detects common image and video formats accurately", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0]);
    const mp4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const avif = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);

    expect(detectImageFormat(png)?.ext).toBe(".png");
    expect(detectImageFormat(jpg)?.ext).toBe(".jpg");
    expect(detectImageFormat(gif)?.ext).toBe(".gif");
    expect(detectImageFormat(avif)?.ext).toBe(".avif");
    expect(detectImageFormat(mp4)).toBeNull();
    expect(detectVideoFormat(mp4)?.ext).toBe(".mp4");
    expect(detectVideoFormat(webm)?.ext).toBe(".webm");
    expect(detectVideoFormat(avif)).toBeNull();
  });
});

describe("HMAC-signed media stream proxy", () => {
  it("validates proxy host allowlist", () => {
    expect(isAllowedProxyUrl("https://video.twimg.com/ext_tw_video/1/1080p.mp4")).toBe(true);
    expect(isAllowedProxyUrl("https://i.pximg.net/img-original/img/1.png")).toBe(true);
    expect(
      isAllowedProxyUrl("https://pds.myhost.example/xrpc/com.atproto.sync.getBlob?did=did:plc:1&cid=bafy"),
    ).toBe(true);
    expect(isAllowedProxyUrl("https://evil.example.com/malware.mp4")).toBe(false);
    expect(isAllowedProxyUrl("https://127.0.0.1/video.mp4")).toBe(false);
    expect(
      isAllowedProxyUrl("https://cobalt.myhost.example/tunnel?id=1", {
        COBALT_API_URL: "https://cobalt.myhost.example",
      }),
    ).toBe(true);
  });

  it("streams upstream response with Range forwarding and rejects tampered/expired URLs", async () => {
    const secret = await resolveProxySecret(TEST_ENV);
    const signed = await signProxyUrl({
      origin: "https://bot.example.workers.dev",
      targetUrl: "https://video.twimg.com/clip.mp4",
      filename: "vid_1.mp4",
      referer: "https://x.com/",
      ttlSeconds: 300,
      secret,
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "4",
          "content-range": "bytes 0-3/100",
        },
      }),
    );

    const okResp = await handleMediaProxy(
      new Request(signed, { headers: { Range: "bytes=0-3" } }),
      TEST_ENV,
    );
    expect(okResp.status).toBe(206);
    expect(okResp.headers.get("accept-ranges")).toBe("bytes");
    expect(okResp.headers.get("content-range")).toBe("bytes 0-3/100");
    expect(new Uint8Array(await okResp.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));

    const upstreamInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect((upstreamInit.headers as Headers).get("range")).toBe("bytes=0-3");
    expect((upstreamInit.headers as Headers).get("referer")).toBe("https://x.com/");

    // Tampered signature rejected
    const badSigUrl = new URL(signed);
    badSigUrl.searchParams.set("sig", "a".repeat(64));
    const badResp = await handleMediaProxy(new Request(badSigUrl.toString()), TEST_ENV);
    expect(badResp.status).toBe(403);

    // Expired link rejected
    const expired = await signProxyUrl({
      origin: "https://bot.example.workers.dev",
      targetUrl: "https://video.twimg.com/clip.mp4",
      filename: "vid_1.mp4",
      ttlSeconds: 10,
      nowUnix: Math.floor(Date.now() / 1000) - 60,
      secret,
    });
    const expResp = await handleMediaProxy(new Request(expired), TEST_ENV);
    expect(expResp.status).toBe(410);
  });

  it("falls back from HEAD 403 to GET Range: bytes=0-0 and parses total content-length", async () => {
    const secret = await resolveProxySecret(TEST_ENV);
    const signed = await signProxyUrl({
      origin: "https://bot.example.workers.dev",
      targetUrl: "https://video.twimg.com/head-blocked.mp4",
      filename: "vid_1.mp4",
      ttlSeconds: 300,
      secret,
    });

    vi.restoreAllMocks();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0]), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-range": "bytes 0-0/123456",
          },
        }),
      );

    const resp = await handleMediaProxy(new Request(signed, { method: "HEAD" }), TEST_ENV);
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-length")).toBe("123456");
    expect(resp.headers.get("content-type")).toBe("video/mp4");
    expect(resp.body).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryInit = fetchMock.mock.calls[1][1] as RequestInit;
    expect(retryInit.method).toBe("GET");
    expect((retryInit.headers as Headers).get("range")).toBe("bytes=0-0");

    // Also handles HEAD 503 (e.g. TikWM CDN) via Range: bytes=0-0 fallback.
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0]), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-range": "bytes 0-0/654321",
          },
        }),
      );
    const resp503 = await handleMediaProxy(new Request(signed, { method: "HEAD" }), TEST_ENV);
    expect(resp503.status).toBe(200);
    expect(resp503.headers.get("content-length")).toBe("654321");
  });
});
