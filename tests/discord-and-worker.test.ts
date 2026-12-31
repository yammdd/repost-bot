import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildNativeYouTubePayload,
  buildPostPayload,
  countComponents,
  MESSAGE_FLAG_IS_COMPONENTS_V2,
  rewriteAttachmentsToProxy,
  sumTextDisplayChars,
} from "../src/discord.js";
import worker from "../src/index.js";
import { isIpLockedMediaUrl, preparePostMedia } from "../src/media.js";
import { clearPostCache, getProvider } from "../src/providers/index.js";
import type { Env, PostData } from "../src/types.js";
import { buildSyntheticFragmentedMp4 } from "./helpers/mp4-fixture.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function bytesToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signRequest(
  keyPair: CryptoKeyPair,
  body: string,
  timestamp = "1735555555",
): Promise<Headers> {
  const sig = await crypto.subtle.sign(
    { name: "Ed25519" },
    keyPair.privateKey,
    new TextEncoder().encode(timestamp + body),
  );
  return new Headers({
    "Content-Type": "application/json",
    "X-Signature-Ed25519": bytesToHex(sig),
    "X-Signature-Timestamp": timestamp,
  });
}

function makeExecCtx(): { ctx: ExecutionContext; pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  return { ctx, pending };
}

describe("Components V2 payload builder", () => {
  it("enforces all Discord V2 limits, sanitizes mentions, marks NSFW spoiler, and attaches HD Video button", () => {
    const hugeUrl = `https://x.com/alice/status/${"1".repeat(600)}`;
    const post: PostData = {
      platform: "twitter",
      sourceUrl: "https://x.com/alice/status/123",
      finalUrl: hugeUrl,
      permalinkUrl: hugeUrl,
      authorName: "Bad [Link](https://evil.test)\n@everyone",
      authorHandle: "@alice",
      authorUrl: "https://x.com/alice",
      createdAtUnix: 1735555555,
      text: "Ping @here! " + "Very long post text. ".repeat(300),
      communityNote: "Context note with @everyone. ".repeat(50),
      images: [],
      videos: [],
      isNsfw: true,
      sharedPost: {
        platform: "twitter",
        sourceUrl: "https://x.com/bob/status/1",
        finalUrl: "https://x.com/bob/status/1",
        authorName: "Bob",
        text: "Quoted body. ".repeat(150),
        images: [],
        videos: [],
        stats: {},
        extractor: "fxtwitter_api",
      },
      stats: { reactions: 1500, comments: 42, shares: 10, views: 2_500_000 },
      extractor: "fxtwitter_api",
    };

    const payload = buildPostPayload(
      post,
      {
        gallery: Array.from({ length: 12 }, (_, i) => ({
          kind: i === 0 ? "video" : "image",
          mediaUrl: i === 0 ? "attachment://vid_1.mp4" : `attachment://img_${i}.jpg`,
          isProxied: false,
          originalUrl: `https://example.com/${i}`,
        })),
        files: [],
        avatarUrl: "attachment://avatar.jpg",
        hdVideoLinks: [{ label: "HD Video (1080p)", url: "https://bot.example.workers.dev/m/vid_1.mp4?u=abc" }],
        totalSourceCount: 12,
        overflowNote: "-# Showing 10 of 12 media items.",
        proxyFallbacks: { "attachment://vid_1.mp4": "https://bot.example.workers.dev/m/vid_1.mp4?u=abc" },
      },
      { requesterId: "999", spoiler: false, provider: getProvider("twitter") },
    );

    expect(payload.flags).toBe(MESSAGE_FLAG_IS_COMPONENTS_V2);
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect("content" in payload).toBe(false);
    expect("embeds" in payload).toBe(false);
    expect(countComponents(payload.components)).toBeLessThanOrEqual(40);
    expect(sumTextDisplayChars(payload.components)).toBeLessThanOrEqual(4000);

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("@everyone");
    expect(serialized).not.toContain("@here");
    expect(serialized).toContain("HD Video (1080p)");
    expect(serialized).toContain("https://x.com/alice/status/123");
    expect(serialized).not.toContain(hugeUrl);
    expect((payload.components[0] as Record<string, unknown>).spoiler).toBe(true);

    const rewritten = rewriteAttachmentsToProxy(payload, {
      "attachment://vid_1.mp4": "https://bot.example.workers.dev/m/vid_1.mp4?u=abc",
    });
    expect(JSON.stringify(rewritten)).not.toContain("attachment://vid_1.mp4");
    expect(JSON.stringify(rewritten)).toContain("https://bot.example.workers.dev/m/vid_1.mp4?u=abc");
  });

  it("pairs short post body beside top-right avatar and puts stats + relative time in footer", () => {
    const post: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/888/",
      finalUrl: "https://www.facebook.com/reel/888/",
      authorName: "Harry Potter Việt Nam",
      createdAtUnix: 1735400000,
      text: "Short caption\n\n#HarryPotter",
      images: [],
      videos: [],
      stats: { reactions: 2400, comments: 50, views: 79000 },
      extractor: "facebook_reel_sjs",
    };

    const payload = buildPostPayload(
      post,
      {
        gallery: [{ kind: "video", mediaUrl: "attachment://vid_1.mp4", isProxied: false, originalUrl: "https://video.fbcdn.net/v.mp4" }],
        files: [],
        avatarUrl: "attachment://avatar.jpg",
        hdVideoLinks: [],
        totalSourceCount: 1,
        overflowNote: null,
        proxyFallbacks: {},
      },
      { requesterId: "42", spoiler: false, provider: getProvider("facebook") },
    );

    const children = (payload.components[0] as { components: Array<Record<string, unknown>> }).components;
    const section = children[0];
    expect(section.type).toBe(9);
    const sectionTexts = section.components as Array<{ content: string }>;
    expect(sectionTexts).toHaveLength(2);
    expect(sectionTexts[0].content).toBe("**Harry Potter Việt Nam**");
    expect(sectionTexts[0].content).not.toContain("###");
    expect(sectionTexts[1].content).toBe("Short caption\n\n#HarryPotter");

    const serialized = JSON.stringify(payload);
    expect(serialized).toContain("2.4K reactions · 50 comments · 79K views");
    expect(serialized).toContain("Facebook · <t:1735400000:R>");

    // Long post (>1500 chars) with avatar places the opening sentence/paragraph beside the avatar (no blank gap).
    const longLead = "Opening sentence describing the full background of this post cleanly and clearly. ".repeat(3).trim();
    const longRest = "Following detailed story body with more context. ".repeat(35).trim();
    const longPayload = buildPostPayload(
      { ...post, text: `${longLead}\n\n${longRest}` },
      {
        gallery: [],
        files: [],
        avatarUrl: "attachment://avatar.jpg",
        hdVideoLinks: [],
        totalSourceCount: 0,
        overflowNote: null,
        proxyFallbacks: {},
      },
      { requesterId: "42", spoiler: false, provider: getProvider("facebook") },
    );
    const longChildren = (longPayload.components[0] as { components: Array<Record<string, unknown>> }).components;
    const longSection = longChildren[0];
    expect(longSection.type).toBe(9);
    const longSectionTexts = longSection.components as Array<{ content: string }>;
    expect(longSectionTexts).toHaveLength(2);
    expect(longSectionTexts[1].content).toBe(longLead);
    expect(longChildren[1]).toEqual({ type: 10, content: longRest });
  });
});

describe("Cloudflare Worker entrypoint", () => {
  it("handles /healthz, invalid signature, PING, /supported, /repost validation, and Delete auth", async () => {
    const keyPair = (await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pubHex = bytesToHex((await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer);
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: pubHex,
      PROXY_SIGNING_KEY: "test-signing-key",
    };

    // GET /healthz
    const { ctx } = makeExecCtx();
    const healthResp = await worker.fetch(new Request("https://bot.workers.dev/healthz"), env, ctx);
    expect(healthResp.status).toBe(200);
    const health = (await healthResp.json()) as { status: string; platforms: string[] };
    expect(health.status).toBe("ok");
    expect(health.platforms).toHaveLength(11);

    // Invalid signature -> 401
    const badAuth = await worker.fetch(
      new Request("https://bot.workers.dev/", { method: "POST", body: '{"type":1}' }),
      env,
      ctx,
    );
    expect(badAuth.status).toBe(401);

    // PING -> PONG
    const pingBody = JSON.stringify({ type: 1 });
    const pingResp = await worker.fetch(
      new Request("https://bot.workers.dev/", {
        method: "POST",
        headers: await signRequest(keyPair, pingBody),
        body: pingBody,
      }),
      env,
      ctx,
    );
    expect(await pingResp.json()).toEqual({ type: 1 });

    // /supported -> ephemeral list of 11 platforms
    const supBody = JSON.stringify({
      type: 2,
      application_id: "111222333",
      token: "tok",
      data: { name: "supported", type: 1 },
    });
    const supResp = await worker.fetch(
      new Request("https://bot.workers.dev/", {
        method: "POST",
        headers: await signRequest(keyPair, supBody),
        body: supBody,
      }),
      env,
      ctx,
    );
    const supJson = (await supResp.json()) as { type: number; data: { content: string; flags: number } };
    expect(supJson.type).toBe(4);
    expect(supJson.data.flags).toBe(64);
    expect(supJson.data.content).toContain("Supported Platforms (11)");

    // /repost unsupported URL -> immediate ephemeral error
    const badUrlBody = JSON.stringify({
      type: 2,
      application_id: "111222333",
      token: "tok",
      data: { name: "repost", type: 1, options: [{ name: "url", type: 3, value: "https://example.com/x" }] },
    });
    const badUrlResp = await worker.fetch(
      new Request("https://bot.workers.dev/", {
        method: "POST",
        headers: await signRequest(keyPair, badUrlBody),
        body: badUrlBody,
      }),
      env,
      ctx,
    );
    const badUrlJson = (await badUrlResp.json()) as { type: number; data: { flags: number } };
    expect(badUrlJson.type).toBe(4);
    expect(badUrlJson.data.flags).toBe(64);

    // Delete button: unauthorized user blocked
    const denyBody = JSON.stringify({
      type: 3,
      application_id: "111222333",
      token: "tok",
      member: { user: { id: "stranger" }, permissions: "0" },
      message: { id: "msg1" },
      data: { custom_id: "repost:delete:owner1" },
    });
    const denyResp = await worker.fetch(
      new Request("https://bot.workers.dev/", {
        method: "POST",
        headers: await signRequest(keyPair, denyBody),
        body: denyBody,
      }),
      env,
      ctx,
    );
    expect(((await denyResp.json()) as { type: number }).type).toBe(4);

    // Delete button: moderator with MANAGE_MESSAGES (8192) allowed
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const { ctx: delCtx, pending } = makeExecCtx();
    const allowBody = JSON.stringify({
      type: 3,
      application_id: "111222333",
      token: "tok",
      member: { user: { id: "mod1" }, permissions: "8192" },
      message: { id: "msg1" },
      data: { custom_id: "repost:delete:owner1" },
    });
    const allowResp = await worker.fetch(
      new Request("https://bot.workers.dev/", {
        method: "POST",
        headers: await signRequest(keyPair, allowBody),
        body: allowBody,
      }),
      env,
      delCtx,
    );
    expect(await allowResp.json()).toEqual({ type: 6 });
    await Promise.all(pending);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://discord.com/api/v10/webhooks/111222333/tok/messages/msg1",
      { method: "DELETE" },
    );
  });

  it("preparePostMedia proxies original 4K/portrait 1080p videos on size overflow or timeout without downgrading to SD", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };

    // Case 1: 4K video exceeds attachment cap on HEAD (but fits 48 MiB inline unfurl cap) -> proxy original 4K URL
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: { "content-length": String(35 * 1024 * 1024), "content-type": "video/mp4" },
      }),
    );
    const post4k: PostData = {
      platform: "twitter",
      sourceUrl: "https://x.com/a/status/1",
      finalUrl: "https://x.com/a/status/1",
      images: [],
      videos: [
        {
          url: "https://video.twimg.com/vid/3840x2160/4k.mp4",
          fallbackUrl: "https://video.twimg.com/vid/480x270/sd.mp4",
          width: 3840,
          height: 2160,
        },
      ],
      stats: {},
      extractor: "fxtwitter_api",
    };
    const res4k = await preparePostMedia(post4k, { env, origin: "https://bot.example.workers.dev" });
    expect(res4k.files).toHaveLength(0);
    expect(res4k.gallery[0].originalUrl).toBe("https://video.twimg.com/vid/3840x2160/4k.mp4");
    expect(res4k.hdVideoLinks[0].label).toBe("4K Video (2160p)");

    // Case 2: Portrait 1080x1920 video times out on download -> proxy original 1080p URL (never fallback SD)
    const timeoutErr = new DOMException("The operation timed out.", "TimeoutError");
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 405 }))
      .mockRejectedValueOnce(timeoutErr);
    const postPortrait: PostData = {
      platform: "twitter",
      sourceUrl: "https://x.com/a/status/2",
      finalUrl: "https://x.com/a/status/2",
      images: [],
      videos: [
        {
          url: "https://video.twimg.com/vid/1080x1920/fhd.mp4",
          fallbackUrl: "https://video.twimg.com/vid/480x852/sd.mp4",
          width: 1080,
          height: 1920,
        },
      ],
      stats: {},
      extractor: "fxtwitter_api",
    };
    const resPortrait = await preparePostMedia(postPortrait, {
      env,
      origin: "https://bot.example.workers.dev",
    });
    expect(resPortrait.files).toHaveLength(0);
    expect(resPortrait.gallery[0].originalUrl).toBe("https://video.twimg.com/vid/1080x1920/fhd.mp4");
    expect(resPortrait.hdVideoLinks[0].label).toBe("HD Video (1080p)");
  });

  it("preparePostMedia muxes split DASH HD video + audio and falls back to progressive on mux error", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };
    const vidBytes = buildSyntheticFragmentedMp4({
      handler: "vide",
      codec: "av01",
      timescale: 15360,
      width: 1708,
      height: 960,
      defDur: 512,
      defFlags: 0x10000,
      fragments: [{ tfdt: 0, firstFlags: 0, samples: [new Uint8Array([1, 2, 3, 4])] }],
    });
    const audBytes = buildSyntheticFragmentedMp4({
      handler: "soun",
      codec: "mp4a",
      timescale: 44100,
      defDur: 2048,
      fragments: [{ tfdt: 0, samples: [new Uint8Array([5, 6, 7])] }],
    });
    const progressiveFallback = new Uint8Array([
      0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);

    const dashPost: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/1/",
      finalUrl: "https://www.facebook.com/reel/1/",
      images: [],
      videos: [
        {
          url: "https://video.fbcdn.net/dash_960.mp4",
          audioUrl: "https://video.fbcdn.net/dash_aud.mp4",
          fallbackUrl: "https://video.fbcdn.net/prog_sd.mp4",
          dashVariants: [
            { url: "https://video.fbcdn.net/dash_960.mp4", width: 1708, height: 960, bitrate: 1_400_000 },
          ],
          width: 1708,
          height: 960,
          duration: 10,
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "facebook_reel_sjs",
    };

    // Success case: muxes video + audio and keeps proxyFallbacks pointed to progressive fallbackUrl.
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (init?.method === "HEAD") return new Response(null, { status: 405 });
      if (u.includes("dash_aud.mp4")) return new Response(audBytes, { status: 200 });
      if (u.includes("dash_960.mp4")) return new Response(vidBytes, { status: 200 });
      return new Response(null, { status: 404 });
    });
    const ok = await preparePostMedia(dashPost, { env, origin: "https://bot.example.workers.dev" });
    expect(ok.files).toHaveLength(1);
    expect(ok.files[0].name).toBe("vid_1.mp4");
    expect(new TextDecoder().decode(ok.files[0].data)).toContain("moov");
    expect(new TextDecoder().decode(ok.files[0].data)).toContain("soun");
    const proxyUrl = new URL(ok.proxyFallbacks["attachment://vid_1.mp4"]);
    const decodedTarget = Buffer.from(
      proxyUrl.searchParams.get("u")!.replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    expect(decodedTarget).toBe("https://video.fbcdn.net/prog_sd.mp4");

    // Failure case: corrupt DASH video falls back cleanly to progressive MP4.
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (init?.method === "HEAD") return new Response(null, { status: 405 });
      if (u.includes("dash_aud.mp4")) return new Response(audBytes, { status: 200 });
      if (u.includes("dash_960.mp4")) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      if (u.includes("prog_sd.mp4")) return new Response(progressiveFallback, { status: 200 });
      return new Response(null, { status: 404 });
    });
    const fb = await preparePostMedia(dashPost, { env, origin: "https://bot.example.workers.dev" });
    expect(fb.files).toHaveLength(1);
    expect(fb.gallery[0].originalUrl).toBe("https://video.fbcdn.net/prog_sd.mp4");
  });

  it("identifies IP-locked googlevideo URLs without blocking normal CDNs", () => {
    expect(
      isIpLockedMediaUrl(
        "https://rr4---sn-abc.googlevideo.com/videoplayback?expire=1&sparams=expire%2Cip%2Cid&ip=1.2.3.4",
      ),
    ).toBe(true);
    expect(
      isIpLockedMediaUrl(
        "https://rr4---sn-abc.googlevideo.com/videoplayback?sparams=expire,ip,id",
      ),
    ).toBe(true);
    expect(isIpLockedMediaUrl("https://video.twimg.com/vid/1080p.mp4")).toBe(false);
    expect(isIpLockedMediaUrl("https://video.fhan18-1.fna.fbcdn.net/clip.mp4?ip=1.2.3.4")).toBe(false);
  });

  it("replaces oversized 5.5 GB Facebook Reel with attached thumbnail + size notice (no broken video URL)", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const bigReel: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/999/",
      finalUrl: "https://www.facebook.com/reel/999/",
      images: [],
      videos: [
        {
          url: "https://video.fhan18-1.fna.fbcdn.net/hd.mp4",
          fallbackUrl: "https://video.fhan18-1.fna.fbcdn.net/sd.mp4",
          width: 768,
          height: 480,
          thumbnailUrl: "https://scontent.fhan18-1.fna.fbcdn.net/v/t15/thumb.jpg",
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "facebook_reel_sjs",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (u.includes("hd.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": "5537173356" } });
      }
      if (u.includes("sd.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": "2624344491" } });
      }
      if (u.includes("thumb.jpg")) {
        return new Response(jpgBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response(null, { status: 404 });
    });

    const media = await preparePostMedia(bigReel, { env, origin: "https://bot.example.workers.dev" });
    expect(media.files).toHaveLength(1);
    expect(media.files[0].name).toBe("img_1.jpg");
    expect(media.gallery).toHaveLength(1);
    expect(media.gallery[0]).toMatchObject({ kind: "image", mediaUrl: "attachment://img_1.jpg" });
    expect(media.hdVideoLinks).toHaveLength(0);
    expect(media.videoNotice).toContain("5.2 GB");
    expect(media.videoNotice).toContain("exceeds Discord's inline limit");
  });

  it("falls back to attachable SD MP4 when primary HD video exceeds 48 MiB inline limit", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };
    const mp4Bytes = new Uint8Array([
      0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const post: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/888/",
      finalUrl: "https://www.facebook.com/reel/888/",
      images: [],
      videos: [
        {
          url: "https://video.fbcdn.net/hd_80mb.mp4",
          fallbackUrl: "https://video.fbcdn.net/sd_5mb.mp4",
          width: 1920,
          height: 1080,
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "facebook_reel_sjs",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (u.includes("hd_80mb.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": String(80 * 1024 * 1024) } });
      }
      if (u.includes("sd_5mb.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": String(5 * 1024 * 1024) } });
      }
      if (u.includes("sd_5mb.mp4")) {
        return new Response(mp4Bytes, { status: 200, headers: { "content-type": "video/mp4" } });
      }
      return new Response(null, { status: 404 });
    });

    const media = await preparePostMedia(post, { env, origin: "https://bot.example.workers.dev" });
    expect(media.files).toHaveLength(1);
    expect(media.files[0].name).toBe("vid_1.mp4");
    expect(media.gallery[0]).toMatchObject({
      kind: "video",
      mediaUrl: "attachment://vid_1.mp4",
      originalUrl: "https://video.fbcdn.net/sd_5mb.mp4",
    });
  });

  it("builds native YouTube payloads (plain, spoiler, translated) without Components V2 flag", () => {
    const ytPost: PostData = {
      platform: "youtube",
      sourceUrl: "https://youtu.be/zqUdZoCPZ_k",
      finalUrl: "https://www.youtube.com/watch?v=zqUdZoCPZ_k",
      postId: "zqUdZoCPZ_k",
      text: "Translated title here",
      images: [],
      videos: [],
      stats: {},
      extractor: "youtube_innertube",
    };

    const plain = buildNativeYouTubePayload(ytPost, { requesterId: "99", spoiler: false });
    expect(plain.flags).toBeUndefined();
    expect(plain.content).toBe("https://www.youtube.com/watch?v=zqUdZoCPZ_k");
    expect(JSON.stringify(plain.components)).toContain("repost:delete:99");

    const spoilered = buildNativeYouTubePayload(ytPost, {
      requesterId: "99",
      spoiler: true,
      translated: true,
      translationBadge: "Translated to English",
    });
    expect(spoilered.flags).toBeUndefined();
    expect(spoilered.content).toBe(
      "Translated title here\n-# Translated to English\n||https://www.youtube.com/watch?v=zqUdZoCPZ_k||",
    );

    const withTs = buildNativeYouTubePayload(
      { ...ytPost, sourceUrl: "https://youtu.be/zqUdZoCPZ_k?t=125" },
      { requesterId: "99", spoiler: false },
    );
    expect(withTs.content).toBe("https://www.youtube.com/watch?v=zqUdZoCPZ_k&t=125");
  });

  it("Worker /repost falls back to native YouTube embed on oversized YouTube video", async () => {
    clearPostCache();
    const keyPair = (await crypto.subtle.generateKey(
      { name: "Ed25519" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pubHex = bytesToHex((await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer);
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: pubHex,
      PROXY_SIGNING_KEY: "test-signing-key",
    };

    let patchedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (u.includes("youtube.com/oembed")) {
        return Response.json({
          title: "Long Mix",
          author_name: "DJ Demo",
          author_url: "https://www.youtube.com/@djdemo",
        });
      }
      if (u.includes("youtubei/v1/player")) {
        return Response.json({
          playabilityStatus: { status: "OK" },
          videoDetails: {
            title: "Long Mix",
            author: "DJ Demo",
            channelId: "UCdemo",
            lengthSeconds: "2579",
            viewCount: "214100",
          },
          streamingData: {
            adaptiveFormats: [
              {
                itag: 137,
                url: "https://rr4---sn-abc.googlevideo.com/videoplayback?sparams=expire%2Cip&ip=1.2.3.4",
                mimeType: 'video/mp4; codecs="avc1.640028"',
                width: 1920,
                height: 1080,
                bitrate: 4_000_000,
                contentLength: "1396814453",
              },
              {
                itag: 140,
                url: "https://rr4---sn-abc.googlevideo.com/videoplayback?sparams=expire%2Cip&ip=1.2.3.4",
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128_000,
                contentLength: "41731087",
              },
            ],
          },
        });
      }
      if (u.includes("discord.com/api/v10/webhooks/") && init?.method === "PATCH") {
        patchedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response("{}", { status: 200 });
      }
      return new Response(null, { status: 404 });
    });

    const { ctx, pending } = makeExecCtx();
    const reqBody = JSON.stringify({
      type: 2,
      application_id: "111222333",
      token: "tok-yt",
      member: { user: { id: "77" } },
      data: {
        name: "repost",
        type: 1,
        options: [{ name: "url", type: 3, value: "https://youtu.be/zqUdZoCPZ_k" }],
      },
    });
    const resp = await worker.fetch(
      new Request("https://bot.workers.dev/", {
        method: "POST",
        headers: await signRequest(keyPair, reqBody),
        body: reqBody,
      }),
      env,
      ctx,
    );
    expect(resp.status).toBe(200);
    await Promise.all(pending);

    expect(patchedBody).not.toBeNull();
    expect(patchedBody!.flags).toBeUndefined();
    expect(patchedBody!.content).toBe("https://www.youtube.com/watch?v=zqUdZoCPZ_k");
    expect(JSON.stringify(patchedBody!.components)).toContain("repost:delete:77");
  });

  it("never falls through to video-only DASH URL when Facebook DASH mux fails and fallback exceeds 48 MiB", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const dashReel: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/555/",
      finalUrl: "https://www.facebook.com/reel/555/",
      images: [],
      videos: [
        {
          url: "https://video.fbcdn.net/dash_video_only.mp4",
          audioUrl: "https://video.fbcdn.net/dash_audio_big.mp4",
          fallbackUrl: "https://video.fbcdn.net/prog_80mb.mp4",
          width: 1920,
          height: 1080,
          thumbnailUrl: "https://scontent.fbcdn.net/v/t15/dash_thumb.jpg",
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "facebook_reel_sjs",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (u.includes("dash_audio_big.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": String(10 * 1024 * 1024) } });
      }
      if (u.includes("prog_80mb.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": String(80 * 1024 * 1024) } });
      }
      if (u.includes("dash_thumb.jpg")) {
        return new Response(jpgBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response(null, { status: 404 });
    });

    const media = await preparePostMedia(dashReel, { env, origin: "https://bot.example.workers.dev" });
    expect(media.files).toHaveLength(1);
    expect(media.files[0].name).toBe("img_1.jpg");
    expect(media.gallery).toHaveLength(1);
    expect(media.gallery[0]).toMatchObject({ kind: "image", mediaUrl: "attachment://img_1.jpg" });
    expect(media.hdVideoLinks).toHaveLength(0);
    expect(media.videoNotice).toContain("80 MB");
  });

  it("uses duration * bitrate estimate to fall back to thumbnail when HEAD returns 405 on long video", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const longVideo: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/666/",
      finalUrl: "https://www.facebook.com/reel/666/",
      images: [],
      videos: [
        {
          url: "https://video.fbcdn.net/long_head_blocked.mp4",
          width: 1280,
          height: 720,
          duration: 2400,
          bitrate: 1_000_000,
          thumbnailUrl: "https://scontent.fbcdn.net/v/t15/long_thumb.jpg",
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "facebook_reel_sjs",
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (u.includes("long_head_blocked.mp4") && init?.method === "HEAD") {
        return new Response(null, { status: 405 });
      }
      if (u.includes("long_head_blocked.mp4")) {
        return new Response(new Uint8Array(1024), { status: 200, headers: { "content-type": "video/mp4" } });
      }
      if (u.includes("long_thumb.jpg")) {
        return new Response(jpgBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response(null, { status: 404 });
    });

    const media = await preparePostMedia(longVideo, { env, origin: "https://bot.example.workers.dev" });
    expect(media.files).toHaveLength(1);
    expect(media.files[0].name).toBe("img_1.jpg");
    expect(media.gallery).toHaveLength(1);
    expect(media.gallery[0]).toMatchObject({ kind: "image", mediaUrl: "attachment://img_1.jpg" });
    expect(media.hdVideoLinks).toHaveLength(0);
    expect(media.videoNotice).toContain("exceeds Discord's inline limit");
    expect(media.videoNotice).toContain("286 MB");
  });

  it("steps down long 4K video via fallbackVariants to playable 720p inline proxy and pre-skips oversized DASH audio", async () => {
    const env: Env = {
      DISCORD_APP_ID: "111222333",
      DISCORD_PUBLIC_KEY: "00".repeat(32),
      PROXY_SIGNING_KEY: "test-signing-key",
    };

    // Case 1: 4K (120 MB) -> 1080p (70 MB) -> 720p (30 MB <= 48 MiB) proxies 720p inline cleanly.
    const longXPost: PostData = {
      platform: "twitter",
      sourceUrl: "https://x.com/a/status/99",
      finalUrl: "https://x.com/a/status/99",
      images: [],
      videos: [
        {
          url: "https://video.twimg.com/vid/3840x2160/4k.mp4",
          fallbackUrl: "https://video.twimg.com/vid/1920x1080/fhd.mp4",
          fallbackVariants: [
            { url: "https://video.twimg.com/vid/1920x1080/fhd.mp4", width: 1920, height: 1080 },
            { url: "https://video.twimg.com/vid/1280x720/hd.mp4", width: 1280, height: 720 },
          ],
          width: 3840,
          height: 2160,
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "fxtwitter_api",
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const u = String(input);
      if (init?.method === "HEAD") {
        if (u.includes("4k.mp4")) return new Response(null, { status: 200, headers: { "content-length": String(120 * 1024 * 1024) } });
        if (u.includes("fhd.mp4")) return new Response(null, { status: 200, headers: { "content-length": String(70 * 1024 * 1024) } });
        if (u.includes("hd.mp4")) return new Response(null, { status: 200, headers: { "content-length": String(30 * 1024 * 1024) } });
      }
      return new Response(null, { status: 404 });
    });
    const stepped = await preparePostMedia(longXPost, { env, origin: "https://bot.example.workers.dev" });
    expect(stepped.gallery).toHaveLength(1);
    expect(stepped.gallery[0]).toMatchObject({ kind: "video", originalUrl: "https://video.twimg.com/vid/1280x720/hd.mp4" });
    expect(stepped.hdVideoLinks[0].label).toBe("HD Video (720p)");

    // Case 2: All DASH video variants clearly exceed 19 MiB -> never downloads audio stream.
    vi.restoreAllMocks();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
    const bigDash: PostData = {
      platform: "facebook",
      sourceUrl: "https://www.facebook.com/reel/777/",
      finalUrl: "https://www.facebook.com/reel/777/",
      images: [],
      videos: [
        {
          url: "https://video.fbcdn.net/huge_1080.mp4",
          audioUrl: "https://video.fbcdn.net/huge_aud.mp4",
          dashVariants: [
            { url: "https://video.fbcdn.net/huge_1080.mp4", width: 1920, height: 1080, bitrate: 3_000_000 },
          ],
          duration: 600,
          hasAudio: true,
        },
      ],
      stats: {},
      extractor: "facebook_reel_sjs",
    };
    const skipped = await preparePostMedia(bigDash, { env, origin: "https://bot.example.workers.dev" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(skipped.files).toHaveLength(0);
    expect(skipped.videoNotice).toContain("exceeds Discord's inline limit");
  });
});
