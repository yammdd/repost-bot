import { describe, expect, it, vi } from "vitest";
import { extractPdsEndpoint, parseBlueskyPost } from "../src/providers/bluesky.js";
import { facebookProvider, parseFacebookHtml } from "../src/providers/facebook.js";
import { extractFirstSupportedLink, resolveLink } from "../src/providers/index.js";
import { parseInstagramEmbedHtml, parseInstagramProxyOg } from "../src/providers/instagram.js";
import { parsePixivAjaxPayload } from "../src/providers/pixiv.js";
import {
  parseRedditDashMpd,
  parseRedditPostData,
  parseRxdditOgHtml,
} from "../src/providers/reddit.js";
import { parseThreadsHtml } from "../src/providers/threads.js";
import { parseTikTokHtmlFallback, parseTikWmResponse } from "../src/providers/tiktok.js";
import { parseTumblrHtml } from "../src/providers/tumblr.js";
import { parseTwitchGqlResponse } from "../src/providers/twitch.js";
import {
  parseFxTwitterTweet,
  selectBestTwitterVideoVariant,
  upgradeTwitterImageUrl,
} from "../src/providers/twitter.js";
import { parseYouTubeOEmbed, parseYouTubePlayerResponse } from "../src/providers/youtube.js";

describe("Multi-platform routing & Context Menu extraction", () => {
  it("routes all 11 supported platforms and handles spoiler/angle wrappers", () => {
    const cases: Array<[string, string, boolean]> = [
      ["||https://x.com/alice/status/1900000000000000001?s=20||", "twitter", true],
      ["<https://vm.tiktok.com/ZMexample/>", "tiktok", false],
      ["https://www.instagram.com/reel/AbCdEf12345/", "instagram", false],
      ["https://www.facebook.com/reel/1234567890/", "facebook", false],
      ["https://fb.watch/xyz123/", "facebook", false],
      ["https://www.threads.com/@bob/post/XyZ123", "threads", false],
      ["https://www.reddit.com/r/pics/comments/abc123/test/", "reddit", false],
      ["https://redd.it/abc123", "reddit", false],
      ["https://bsky.app/profile/alice.bsky.social/post/3k123abc", "bluesky", false],
      ["https://www.pixiv.net/en/artworks/123456789", "pixiv", false],
      ["https://clips.twitch.tv/FunnyAwesomeClip", "twitch", false],
      ["https://www.tumblr.com/someblog/987654321", "tumblr", false],
      ["https://youtube.com/shorts/dQw4w9WgXcQ", "youtube", false],
      ["https://youtu.be/dQw4w9WgXcQ", "youtube", false],
    ];

    for (const [raw, expectedProvider, expectedSpoiler] of cases) {
      const { link, reason } = resolveLink(raw);
      expect(reason, `failed for ${raw}`).toBeNull();
      expect(link?.provider, `provider for ${raw}`).toBe(expectedProvider);
      expect(link?.spoiler, `spoiler for ${raw}`).toBe(expectedSpoiler);
    }

    expect(resolveLink("https://example.com/nope").reason).toBe("unsupported");
    expect(resolveLink("not-a-url").reason).toBe("invalid_url");
  });

  it("extracts the first supported link from arbitrary message text", () => {
    const extracted = extractFirstSupportedLink(
      "check docs https://example.com and look at ||https://www.tiktok.com/@u/video/12345||!",
    );
    expect(extracted?.provider).toBe("tiktok");
    expect(extracted?.url).toBe("https://www.tiktok.com/@u/video/12345");
    expect(extracted?.spoiler).toBe(true);
    expect(extractFirstSupportedLink("no links here")).toBeNull();
  });
});

describe("Provider parsers (offline synthetic fixtures)", () => {
  it("X/Twitter: picks 4K and portrait 1080p mp4 without <=1080 height truncation, upgrades :orig photo, extracts community note & NSFW", () => {
    expect(upgradeTwitterImageUrl("https://pbs.twimg.com/media/ABC.jpg?name=large")).toBe(
      "https://pbs.twimg.com/media/ABC.jpg?name=orig",
    );

    const best4k = selectBestTwitterVideoVariant(
      [
        { content_type: "application/x-mpegURL", url: "https://video.twimg.com/pl/master.m3u8" },
        { content_type: "video/mp4", bitrate: 832000, url: "https://video.twimg.com/vid/640x360/low.mp4" },
        { content_type: "video/mp4", bitrate: 12000000, url: "https://video.twimg.com/vid/3840x2160/4k.mp4" },
        { content_type: "video/mp4", bitrate: 4320000, url: "https://video.twimg.com/vid/1920x1080/hd.mp4" },
        { content_type: "video/mp4", bitrate: 2176000, url: "https://video.twimg.com/vid/1280x720/mid.mp4" },
      ],
      "https://video.twimg.com/fallback.mp4",
    );
    expect(best4k.url).toContain("3840x2160");
    expect(best4k.width).toBe(3840);
    expect(best4k.height).toBe(2160);
    expect(best4k.fallbackUrl).toContain("1920x1080");

    // Regression: portrait 1080x1920 must NOT be dropped down to 480x852.
    const portrait = selectBestTwitterVideoVariant(
      [
        { content_type: "video/mp4", bitrate: 950000, url: "https://video.twimg.com/vid/480x852/sd.mp4" },
        { content_type: "video/mp4", bitrate: 2176000, url: "https://video.twimg.com/vid/720x1280/hd.mp4" },
        { content_type: "video/mp4", bitrate: 5500000, url: "https://video.twimg.com/vid/1080x1920/fhd.mp4" },
      ],
      "https://video.twimg.com/vid/480x852/sd.mp4",
    );
    expect(portrait.url).toContain("1080x1920");
    expect(portrait.width).toBe(1080);
    expect(portrait.height).toBe(1920);
    expect(portrait.fallbackUrl).toContain("720x1280");

    const post = parseFxTwitterTweet(
      {
        id: "123",
        url: "https://twitter.com/alice/status/123",
        text: "Hello X",
        possibly_sensitive: true,
        community_note: { text: "Readers added context." },
        author: { name: "Alice", screen_name: "alice", avatar_url: "https://pbs.twimg.com/a_normal.jpg" },
        media: {
          photos: [{ url: "https://pbs.twimg.com/media/PIC.jpg?name=medium", width: 2048, height: 1152 }],
          videos: [
            {
              type: "video",
              url: "https://video.twimg.com/vid/1280x720/mid.mp4",
              variants: [
                { content_type: "video/mp4", bitrate: 4000000, url: "https://video.twimg.com/vid/1920x1080/hd.mp4" },
              ],
            },
          ],
        },
        likes: 99,
      },
      "https://x.com/alice/status/123",
    );
    expect(post.isNsfw).toBe(true);
    expect(post.communityNote).toBe("Readers added context.");
    expect(post.images[0].url).toContain("name=orig");
    expect(post.videos[0].url).toContain("1920x1080");

    // Higher-resolution MP4 inside `formats` or `baseUrl` beats lower-res `variants`.
    const fromFormats = selectBestTwitterVideoVariant(
      [{ content_type: "video/mp4", bitrate: 832000, url: "https://video.twimg.com/vid/640x360/low.mp4" }],
      "https://video.twimg.com/vid/1280x720/base.mp4",
      [{ container: "mp4", bitrate: 9000000, url: "https://video.twimg.com/vid/1920x1080/fmt.mp4" }],
    );
    expect(fromFormats.url).toContain("1920x1080");
    expect(fromFormats.fallbackUrl).toContain("1280x720");
  });

  it("TikTok: handles relative hdplay URLs, photo slideshows, and SSR bitrateInfo highest-res selection", () => {
    const vid = parseTikWmResponse(
      {
        code: 0,
        data: {
          id: "7001",
          title: "Cool clip",
          hdplay: "/video/media/hdplay/7001.mp4",
          hd_size: 4_500_000,
          play: "https://tikwm.com/sd.mp4",
          size: 1_800_000,
          duration: 18,
          author: { unique_id: "creator", nickname: "Creator" },
          digg_count: 500,
        },
      },
      "https://vt.tiktok.com/abc/",
    );
    expect(vid?.videos[0].url).toBe("https://www.tikwm.com/video/media/hdplay/7001.mp4");
    expect(vid?.videos[0].contentLength).toBe(4_500_000);
    expect(vid?.videos[0].fallbackUrl).toBe("https://tikwm.com/sd.mp4");
    expect(vid?.videos[0].fallbackVariants?.[0].contentLength).toBe(1_800_000);

    const slide = parseTikWmResponse(
      {
        code: 0,
        data: {
          id: "7002",
          title: "Photos",
          images: ["https://p16.tiktokcdn.com/1.jpg", "https://p16.tiktokcdn.com/2.jpg"],
          author: { unique_id: "creator", nickname: "Creator" },
        },
      },
      "https://www.tiktok.com/@creator/photo/7002",
    );
    expect(slide?.images).toHaveLength(2);
    expect(slide?.videos).toHaveLength(0);

    const ssrJson = JSON.stringify({
      __DEFAULT_SCOPE__: {
        "webapp.video-detail": {
          itemInfo: {
            itemStruct: {
              id: "7003",
              desc: "SSR HQ",
              author: { uniqueId: "creator" },
              video: {
                playAddr: "https://v16.tiktokcdn.com/480.mp4",
                bitrateInfo: [
                  {
                    Bitrate: 600000,
                    CodecType: "h264",
                    PlayAddr: { UrlList: ["https://v16.tiktokcdn.com/576.mp4"], Width: 576, Height: 1024 },
                  },
                  {
                    Bitrate: 2500000,
                    CodecType: "bytevc1",
                    PlayAddr: { UrlList: ["https://v16.tiktokcdn.com/1080-hevc.mp4"], Width: 1080, Height: 1920 },
                  },
                  {
                    Bitrate: 2000000,
                    CodecType: "avc1",
                    PlayAddr: { UrlList: ["https://v16.tiktokcdn.com/1080-avc.mp4"], Width: 1080, Height: 1920 },
                  },
                ],
              },
            },
          },
        },
      },
    });
    const ssrPost = parseTikTokHtmlFallback(
      `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${ssrJson}</script>`,
      "https://www.tiktok.com/@creator/video/7003",
      "https://www.tiktok.com/@creator/video/7003",
    );
    expect(ssrPost?.videos[0].url).toBe("https://v16.tiktokcdn.com/1080-avc.mp4");
    expect(ssrPost?.videos[0].fallbackUrl).toBe("https://v16.tiktokcdn.com/1080-hevc.mp4");
    expect(ssrPost?.videos[0].width).toBe(1080);
    expect(ssrPost?.videos[0].height).toBe(1920);
  });

  it("Bluesky: resolves PDS getBlob MP4 for video posts", async () => {
    expect(
      extractPdsEndpoint({
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.example.com/" }],
      }),
    ).toBe("https://pds.example.com");

    const post = await parseBlueskyPost(
      {
        author: { did: "did:plc:abc123", handle: "alice.bsky.social", displayName: "Alice" },
        record: {
          text: "Video post",
          embed: {
            $type: "app.bsky.embed.video",
            video: { ref: { $link: "bafyvidcid" } },
          },
        },
        embed: {
          $type: "app.bsky.embed.video#view",
          thumbnail: "https://video.bsky.app/thumb.jpg",
          aspectRatio: { width: 1920, height: 1080 },
        },
        labels: [{ val: "nudity" }],
      },
      "https://bsky.app/profile/alice.bsky.social/post/3abc",
      "alice.bsky.social",
      "3abc",
      async () => "https://pds.example.com",
    );
    expect(post.isNsfw).toBe(true);
    expect(post.videos[0].url).toBe(
      "https://pds.example.com/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aabc123&cid=bafyvidcid",
    );
  });

  it("Twitch: picks highest resolution clip source (4K60 / 1440p60) with no 1080p cap", () => {
    const post = parseTwitchGqlResponse(
      {
        slug: "EpicClip",
        title: "Clutch!",
        durationSeconds: 30,
        viewCount: 1200,
        broadcaster: { login: "streamer", displayName: "Streamer" },
        game: { name: "Valorant" },
      },
      {
        playbackAccessToken: { signature: "sig123", value: '{"clip":"ok"}' },
        videoQualities: [
          { quality: "720", frameRate: 60, sourceURL: "https://clips-media-assets2.twitch.tv/720.mp4" },
          { quality: "1080", frameRate: 60, sourceURL: "https://clips-media-assets2.twitch.tv/1080.mp4" },
          { quality: "1440", frameRate: 60, sourceURL: "https://clips-media-assets2.twitch.tv/1440.mp4" },
          { quality: "2160", frameRate: 60, sourceURL: "https://clips-media-assets2.twitch.tv/2160.mp4" },
        ],
      },
      "https://clips.twitch.tv/EpicClip",
    );
    expect(post?.videos[0].url).toContain("2160.mp4?sig=sig123");
    expect(post?.videos[0].fallbackUrl).toContain("1440.mp4?sig=sig123");
    expect(post?.videos[0].height).toBe(2160);
  });

  it("Pixiv: extracts multi-page original URLs with Referer, NSFW flag & Ugoira notice", () => {
    const multi = parsePixivAjaxPayload(
      {
        title: "Sunset",
        description: "Hello<br/>World",
        userId: "42",
        userName: "Artist",
        xRestrict: 1,
        pageCount: 2,
        illustType: 0,
      },
      [
        { urls: { original: "https://i.pximg.net/img-original/p0.png" }, width: 2000, height: 3000 },
        { urls: { original: "https://i.pximg.net/img-original/p1.png" }, width: 2000, height: 3000 },
      ],
      "https://www.pixiv.net/artworks/999",
      "999",
    );
    expect(multi.images).toHaveLength(2);
    expect(multi.images[0].headers?.Referer).toBe("https://www.pixiv.net/");
    expect(multi.isNsfw).toBe(true);
    expect(multi.text).toContain("Hello\nWorld");

    const ugoira = parsePixivAjaxPayload(
      { title: "Anim", illustType: 2, urls: { original: "https://i.pximg.net/u.jpg" } },
      null,
      "https://www.pixiv.net/artworks/1000",
      "1000",
    );
    expect(ugoira.notice).toContain("Ugoira");
    expect(ugoira.notice).not.toContain("ffmpeg");
  });

  it("Reddit: parses galleries, muxed rxddit video, and rxddit OG fallback", () => {
    const gal = parseRedditPostData(
      {
        id: "abc",
        subreddit: "art",
        author: "painter",
        title: "Gallery",
        permalink: "/r/art/comments/abc/gallery/",
        is_gallery: true,
        gallery_data: { items: [{ media_id: "m1", caption: "First" }] },
        media_metadata: {
          m1: { status: "valid", s: { u: "https://i.redd.it/1.jpg?a=1&amp;b=2", x: 1000, y: 800 } },
        },
        score: 50,
      },
      "https://www.reddit.com/r/art/comments/abc/gallery/",
    );
    expect(gal.images[0].url).toBe("https://i.redd.it/1.jpg?a=1&b=2");

    const vid = parseRedditPostData(
      {
        id: "vid1",
        is_video: true,
        secure_media: { reddit_video: { fallback_url: "https://v.redd.it/vid1/DASH_1080.mp4", height: 1080 } },
      },
      "https://redd.it/vid1",
      "https://rxddit.com/v/vid1.mp4",
    );
    expect(vid.videos[0].url).toBe("https://rxddit.com/v/vid1.mp4");
    expect(vid.videos[0].hasAudio).toBe(true);

    const og = parseRxdditOgHtml(
      '<meta property="og:title" content="Nice" /><meta property="og:video" content="https://rxddit.com/m.mp4" />',
      "https://redd.it/vid2",
      "vid2",
    );
    expect(og?.videos[0].url).toBe("https://rxddit.com/m.mp4");
  });

  it("Instagram: parses embed shortcode_media JSON with video and cleans OG titles", () => {
    const html = `
      <script>window.__additionalDataLoaded('extra', {"gql_data":{"shortcode_media":{"is_video":true,"video_url":"https://scontent.cdninstagram.com/reel.mp4","display_url":"https://scontent.cdninstagram.com/thumb.jpg","dimensions":{"width":1080,"height":1920},"owner":{"username":"iguser","full_name":"IG User"},"edge_media_to_caption":{"edges":[{"node":{"text":"Reel caption"}}]}}});</script>
    `;
    const post = parseInstagramEmbedHtml(html, "https://www.instagram.com/reel/XYZ/", "XYZ");
    expect(post?.videos[0].url).toBe("https://scontent.cdninstagram.com/reel.mp4");
    expect(post?.authorHandle).toBe("@iguser");

    const og = parseInstagramProxyOg(
      '<meta property="og:title" content="Alice Smith (@alice.ig) on Instagram: &quot;Sunset view&quot;" /><meta property="og:description" content="Sunset view" /><meta property="og:image" content="https://scontent.cdninstagram.com/pic.jpg" />',
      "https://www.instagram.com/p/ABC/",
      "ABC",
      "kkinstagram_og_fallback",
    );
    expect(og?.authorName).toBe("Alice Smith");
    expect(og?.authorHandle).toBe("@alice.ig");
    expect(og?.authorUrl).toBe("https://www.instagram.com/alice.ig/");
    expect(og?.text).toBe("Sunset view");
  });

  it("Facebook: extracts HD MP4 from Reel SSR JSON and short_form_video_context", () => {
    const html = `
      <html><body>
        <script type="application/json">{"data":{"node_v2":{"post_id":"555","comet_sections":{"content":{"story":{"message":{"text":"FB Reel"},"actors":[{"name":"Page"}],"attachments":[{"styles":{"attachment":{"media":{"__typename":"Video","is_playable":true,"browser_native_hd_url":"https://video.fbcdn.net/hd.mp4","browser_native_sd_url":"https://video.fbcdn.net/sd.mp4"}}}}]}}}}}}</script>
      </body></html>
    `;
    const post = parseFacebookHtml(
      html,
      "https://www.facebook.com/reel/555/",
      "https://www.facebook.com/reel/555/",
    );
    expect(post?.videos[0].url).toBe("https://video.fbcdn.net/hd.mp4");
    expect(post?.videos[0].fallbackUrl).toBe("https://video.fbcdn.net/sd.mp4");

    const sfvcHtml = `
      <html><body>
        <script type="application/json">{"short_form_video_context":{"video_view_count":79000,"video_owner":{"id":"100","name":"Harry Potter Việt Nam","profile_picture":{"uri":"https://scontent.fbcdn.net/avatar.jpg"}},"creation_story":{"post_id":"777","creation_time":1735400000,"message":{"text":"Line 1\\n\\nLine 2"}},"video":{"browser_native_hd_url":"https://video.fbcdn.net/reel_hd.mp4","browser_native_sd_url":"https://video.fbcdn.net/reel_sd.mp4"},"feedback":{"reaction_count":{"count":2400},"comment_rendering_instance":{"comments":{"total_count":50}}}}}</script>
      </body></html>
    `;
    const reel = parseFacebookHtml(
      sfvcHtml,
      "https://www.facebook.com/reel/777/",
      "https://www.facebook.com/reel/777/",
    );
    expect(reel?.extractor).toBe("facebook_reel_sjs");
    expect(reel?.authorName).toBe("Harry Potter Việt Nam");
    expect(reel?.authorAvatar).toBe("https://scontent.fbcdn.net/avatar.jpg");
    expect(reel?.text).toBe("Line 1\n\nLine 2");
    expect(reel?.stats).toEqual({ reactions: 2400, comments: 50, shares: undefined, views: 79000 });
    expect(reel?.videos[0].url).toBe("https://video.fbcdn.net/reel_hd.mp4");

    const progHtml = `
      <html><body>
        <script type="application/json">{"data":{"node_v2":{"post_id":"999","comet_sections":{"content":{"story":{"message":{"text":"Modern HD"},"actors":[{"name":"Page"}],"attachments":[{"styles":{"attachment":{"media":{"__typename":"Video","is_playable":true,"videoDeliveryResponseFragment":{"videoDeliveryResponseResult":{"progressive_urls":[{"progressive_url":"https://video.fbcdn.net/prog_sd.mp4","metadata":{"quality":"SD"}},{"progressive_url":"https://video.fbcdn.net/prog_hd.mp4","metadata":{"quality":"HD"}}]}}}}}}]}}}}}}</script>
      </body></html>
    `;
    const progPost = parseFacebookHtml(
      progHtml,
      "https://www.facebook.com/reel/999/",
      "https://www.facebook.com/reel/999/",
    );
    expect(progPost?.videos[0].url).toBe("https://video.fbcdn.net/prog_hd.mp4");
    expect(progPost?.videos[0].fallbackUrl).toBe("https://video.fbcdn.net/prog_sd.mp4");

    const rawProgHtml = `
      <html><head><meta property="og:title" content="Raw HD" /></head>
      <body><script>var x={"metadata":{"quality":"SD"},"progressive_url":"https:\\/\\/video.fbcdn.net\\/raw_sd.mp4"};var y={"progressive_url":"https:\\/\\/video.fbcdn.net\\/raw_hd.mp4","metadata":{"quality":"HD"}};</script></body></html>
    `;
    const rawProgPost = parseFacebookHtml(
      rawProgHtml,
      "https://www.facebook.com/reel/1000/",
      "https://www.facebook.com/reel/1000/",
    );
    expect(rawProgPost?.videos[0].url).toBe("https://video.fbcdn.net/raw_hd.mp4");
    expect(rawProgPost?.videos[0].fallbackUrl).toBe("https://video.fbcdn.net/raw_sd.mp4");

    // Story node only exposes SD playable_url while a sibling script holds progressive_urls HD.
    const siblingHtml = `
      <html><body>
        <script type="application/json">{"data":{"node_v2":{"post_id":"1001","comet_sections":{"content":{"story":{"message":{"text":"Sibling HD"},"actors":[{"name":"Page"}],"attachments":[{"styles":{"attachment":{"media":{"__typename":"Video","is_playable":true,"playable_url":"https://video.fbcdn.net/sd_852x478.mp4"}}}}]}}}}}}</script>
        <script type="application/json">{"video_grid_renderer":{"videoDeliveryResponseFragment":{"videoDeliveryResponseResult":{"progressive_urls":[{"progressive_url":"https://video.fbcdn.net/hd_sibling.mp4","metadata":{"quality":"HD"}}]}}}}</script>
      </body></html>
    `;
    const upgraded = parseFacebookHtml(
      siblingHtml,
      "https://www.facebook.com/reel/1001/",
      "https://www.facebook.com/reel/1001/",
    );
    expect(upgraded?.videos[0].url).toBe("https://video.fbcdn.net/hd_sibling.mp4");
    expect(upgraded?.videos[0].fallbackUrl).toBe("https://video.fbcdn.net/sd_852x478.mp4");
  });

  it("Facebook: upgrades 852px progressive Reel to DASH HD while preferring avc1 and filtering by video_id", () => {
    const b64 = (obj: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(obj)).toString("base64");
    const prog852 = `https://video.fbcdn.net/prog_852.mp4?efg=${encodeURIComponent(b64({ vencode_tag: "xpv_progressive.FACEBOOK..C2.852.dash_h264-basic-gen2_720p" }))}`;
    const prog1920 = `https://video.fbcdn.net/prog_1920.mp4?efg=${encodeURIComponent(b64({ vencode_tag: "xpv_progressive.FACEBOOK..C2.1920.dash_h264-basic-gen2_1080p" }))}`;
    const dashTarget960 = `https://video.fbcdn.net/dash_960_av01.mp4?efg=${encodeURIComponent(b64({ video_id: 1732650595260476 }))}`;
    const dashOther1080 = `https://video.fbcdn.net/dash_other_1080.mp4?efg=${encodeURIComponent(b64({ video_id: 999999999999 }))}`;
    const dashAudio = `https://video.fbcdn.net/dash_audio.mp4?efg=${encodeURIComponent(b64({ video_id: 1732650595260476 }))}`;

    // 1) Upgrades 852px progressive Reel to 1708x960 DASH and ignores unrelated video_id 999999999999.
    const reelHtml = `
      <html><body>
        <script type="application/json">{"short_form_video_context":{"creation_story":{"post_id":"1732650595260476","message":{"text":"Reel"}},"playback_video":{"playable_duration_in_ms":38000,"browser_native_hd_url":"${prog852}"}},"extensions":{"all_video_dash_prefetch_representations":[{"representations":[{"base_url":"${dashOther1080}","mime_type":"video/mp4","codecs":"av01.0.08M.08","width":1920,"height":1080,"bandwidth":2000000},{"base_url":"${dashTarget960}","mime_type":"video/mp4","codecs":"av01.0.08M.08","width":1708,"height":960,"bandwidth":1400000},{"base_url":"${dashAudio}","mime_type":"audio/mp4","codecs":"mp4a.40.5","width":0,"height":0,"bandwidth":58000}]}]}}</script>
      </body></html>
    `;
    const upgraded = parseFacebookHtml(
      reelHtml,
      "https://www.facebook.com/reel/1732650595260476/",
      "https://www.facebook.com/reel/1732650595260476/",
    );
    expect(upgraded?.videos[0].url).toBe(dashTarget960);
    expect(upgraded?.videos[0].fallbackUrl).toBe(prog852);
    expect(upgraded?.videos[0].audioUrl).toBe(dashAudio);
    expect(upgraded?.videos[0].width).toBe(1708);
    expect(upgraded?.videos[0].height).toBe(960);
    expect(upgraded?.videos[0].duration).toBe(38);

    // 2) Prefers avc1 over av01 at equal resolution inside dash_manifest_xml_string.
    const mpd = `<MPD><Representation mimeType="video/mp4" codecs="av01.0.08M.08" width="1920" height="1080" bandwidth="2500000"><BaseURL>https://video.fbcdn.net/1080_av01.mp4</BaseURL></Representation><Representation mimeType="video/mp4" codecs="avc1.640028" width="1920" height="1080" bandwidth="2000000"><BaseURL>https://video.fbcdn.net/1080_avc1.mp4</BaseURL></Representation><Representation mimeType="audio/mp4" codecs="mp4a.40.5" bandwidth="64000"><BaseURL>https://video.fbcdn.net/aud.mp4</BaseURL></Representation></MPD>`;
    const mpdHtml = `
      <html><body>
        <script type="application/json">${JSON.stringify({
          short_form_video_context: {
            creation_story: { post_id: "42", message: { text: "MPD Reel" } },
            playback_video: {
              browser_native_hd_url: prog852,
              videoDeliveryLegacyFields: { dash_manifest_xml_string: mpd },
            },
          },
        })}</script>
      </body></html>
    `;
    const mpdPost = parseFacebookHtml(
      mpdHtml,
      "https://www.facebook.com/reel/42/",
      "https://www.facebook.com/reel/42/",
    );
    expect(mpdPost?.videos[0].url).toBe("https://video.fbcdn.net/1080_avc1.mp4");
    expect(mpdPost?.videos[0].dashVariants?.[1].url).toBe("https://video.fbcdn.net/1080_av01.mp4");

    // 3) Keeps already-1080p progressive MP4 without switching to split DASH.
    const alreadyHdHtml = `
      <html><body>
        <script type="application/json">${JSON.stringify({
          short_form_video_context: {
            creation_story: { post_id: "77", message: { text: "Already 1080p" } },
            playback_video: {
              browser_native_hd_url: prog1920,
              videoDeliveryLegacyFields: { dash_manifest_xml_string: mpd },
            },
          },
        })}</script>
      </body></html>
    `;
    const kept = parseFacebookHtml(
      alreadyHdHtml,
      "https://www.facebook.com/reel/77/",
      "https://www.facebook.com/reel/77/",
    );
    expect(kept?.videos[0].url).toBe(prog1920);
    expect(kept?.videos[0].audioUrl).toBeUndefined();
  });

  it("Facebook: parses Reel og:title stats/author and merges truncated multiline og:description cleanly", () => {
    const ogTitle =
      "79K views · 2.4K reactions | 🖤 Ai bảo giáo sư Snape chỉ hợp với những bản nhạc u ám? Khi thầy bước vào lớp, thay vì giảng Hắc thuật thì... drop the beat 🎶😭 Snape ❌ giáo sư Độc dược lạnh lùng Snape ✅ DJ chính thức của Hogwarts Từ giờ mỗi lần thầy xuất hiện, trong đầu tôi tự động vang lên một bản nhạc khác luôn rồi 😂 #HarryPotter #Snape #SeverusSnape #Hogwarts #HarryPotterViệtNam | Harry Potter Việt Nam";
    const ogDesc =
      "🖤 Ai bảo giáo sư Snape chỉ hợp với những bản nhạc u ám?\n\nKhi thầy bước vào lớp, thay vì giảng Hắc thuật thì... drop the beat 🎶😭\n\nSnape ❌ giáo sư Độc dược lạnh lùng\nSnape ✅ DJ chính thức của Hogwarts...";
    const html = `
      <html><head>
        <meta property="og:title" content="${ogTitle}" />
        <meta property="og:description" content="${ogDesc}" />
        <meta property="og:video" content="https://video.fbcdn.net/snape.mp4" />
      </head></html>
    `;
    const post = parseFacebookHtml(
      html,
      "https://www.facebook.com/reel/888/",
      "https://www.facebook.com/reel/888/",
    );
    expect(post?.extractor).toBe("facebook_opengraph_fallback");
    expect(post?.authorName).toBe("Harry Potter Việt Nam");
    expect(post?.stats.views).toBe(79000);
    expect(post?.stats.reactions).toBe(2400);
    expect(post?.text).toBe(
      "🖤 Ai bảo giáo sư Snape chỉ hợp với những bản nhạc u ám?\n\nKhi thầy bước vào lớp, thay vì giảng Hắc thuật thì... drop the beat 🎶😭\n\nSnape ❌ giáo sư Độc dược lạnh lùng\nSnape ✅ DJ chính thức của Hogwarts\n\nTừ giờ mỗi lần thầy xuất hiện, trong đầu tôi tự động vang lên một bản nhạc khác luôn rồi 😂\n\n#HarryPotter #Snape #SeverusSnape #Hogwarts #HarryPotterViệtNam",
    );
  });

  it("Facebook: treats text-only Discordbot og:image profile pic as avatar and preserves real post photos", () => {
    const avatarUrl =
      "https://scontent-hkg1-1.xx.fbcdn.net/v/t39.30808-1/666480485_n.jpg?stp=cp6_dst-jpg_tt6&ctp=s720x720&oh=1";
    const textOnlyHtml = `
      <html><head>
        <meta property="og:title" content="Christiana Papagapiou" />
        <meta property="og:description" content="There should be a Vietjet victim support group." />
        <meta property="og:url" content="https://www.facebook.com/christiana.papagapiou/posts/there-should-be-a-vietjet-victim-support-group/30054592504146579/" />
        <meta property="og:image:alt" content="Christiana Papagapiou" />
        <meta property="og:image" content="${avatarUrl}" />
        <meta name="twitter:card" content="summary" />
      </head></html>
    `;
    const textPost = parseFacebookHtml(
      textOnlyHtml,
      "https://www.facebook.com/share/p/1F9fBy8zEc/?mibextid=wwXIfr",
      "https://www.facebook.com/share/p/1F9fBy8zEc/?mibextid=wwXIfr",
    );
    expect(textPost?.authorName).toBe("Christiana Papagapiou");
    expect(textPost?.authorUrl).toBe("https://www.facebook.com/christiana.papagapiou");
    expect(textPost?.authorAvatar).toBe(avatarUrl);
    expect(textPost?.images).toEqual([]);
    expect(textPost?.text).toBe("There should be a Vietjet victim support group.");

    const photoUrl = "https://scontent-hkg1-1.xx.fbcdn.net/v/t39.30808-6/999_n.jpg";
    const photoHtml = `
      <html><head>
        <meta property="og:title" content="Photo Page" />
        <meta property="og:description" content="Nice photo" />
        <meta property="og:image" content="${photoUrl}" />
        <meta name="twitter:card" content="summary_large_image" />
      </head></html>
    `;
    const photoPost = parseFacebookHtml(
      photoHtml,
      "https://www.facebook.com/photopage/posts/123/",
      "https://www.facebook.com/photopage/posts/123/",
    );
    expect(photoPost?.images).toEqual([{ url: photoUrl }]);
    expect(photoPost?.authorAvatar).toBeUndefined();
  });

  it("Facebook: /share/p resolves via Discordbot fallback when browser fetch hits /login", async () => {
    const shareUrl = "https://www.facebook.com/share/p/1F9fBy8zEc/?mibextid=wwXIfr";
    const canonical =
      "https://www.facebook.com/christiana.papagapiou/posts/there-should-be-a-vietjet-victim-support-group/30054592504146579/";
    const ogHtml = `
      <html><head>
        <meta property="og:title" content="Christiana Papagapiou" />
        <meta property="og:description" content="There should be a Vietjet victim support group." />
        <meta property="og:url" content="${canonical}" />
        <meta property="og:image:alt" content="Christiana Papagapiou" />
        <meta property="og:image" content="https://scontent.fbcdn.net/v/t39.30808-1/av.jpg" />
        <meta name="twitter:card" content="summary" />
      </head></html>
    `;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const ua = headers["User-Agent"] ?? "";
      if (ua.includes("Discordbot")) {
        return new Response(ogHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      // Simulate Cloudflare edge IP getting redirected to Facebook login wall
      return new Response(null, {
        status: 302,
        headers: { location: "https://www.facebook.com/login/?next=..." },
      });
    });

    const post = await facebookProvider.fetch(shareUrl, {
      env: { DISCORD_APP_ID: "1", DISCORD_PUBLIC_KEY: "00".repeat(32) },
      origin: "https://bot.example.workers.dev",
    });
    expect(post.extractor).toBe("facebook_opengraph_fallback");
    expect(post.authorName).toBe("Christiana Papagapiou");
    expect(post.authorUrl).toBe("https://www.facebook.com/christiana.papagapiou");
    expect(post.images).toEqual([]);
    expect(post.authorAvatar).toBe("https://scontent.fbcdn.net/v/t39.30808-1/av.jpg");
    expect(post.text).toBe("There should be a Vietjet victim support group.");
  });

  it("Threads: picks matching shortcode carousel video, cleans OG title, & never returns wrong post", () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Target User (@target) on Threads" />
        <meta property="og:description" content="Fallback body" />
      </head><body>
        <script type="application/json">{"thread_items":[{"post":{"code":"WRONG","caption":{"text":"Bad"},"user":{"username":"x"}}}]}</script>
      </body></html>
    `;
    const fallback = parseThreadsHtml(html, "https://www.threads.com/@target/post/WANTED", "WANTED");
    expect(fallback?.extractor).toBe("threads_opengraph_fallback");
    expect(fallback?.authorName).toBe("Target User");
    expect(fallback?.authorHandle).toBe("@target");
    expect(fallback?.text).toBe("Fallback body");

    const matchedHtml = `
      <script type="application/json">{"thread_items":[{"post":{"code":"WANTED","caption":{"text":"Clip"},"user":{"username":"target"},"carousel_media":[{"video_versions":[{"url":"https://scontent.cdninstagram.com/360.mp4","width":360,"height":640},{"url":"https://scontent.cdninstagram.com/720.mp4","width":720,"height":1280},{"url":"https://scontent.cdninstagram.com/1080.mp4","width":1080,"height":1920}]}]}}]}</script>
    `;
    const matched = parseThreadsHtml(matchedHtml, "https://www.threads.com/@target/post/WANTED", "WANTED");
    expect(matched?.videos[0].url).toBe("https://scontent.cdninstagram.com/1080.mp4");
    expect(matched?.videos[0].fallbackUrl).toBe("https://scontent.cdninstagram.com/720.mp4");
  });

  it("Tumblr: extracts NPF images & video", () => {
    const html = `<script>window['___INITIAL_STATE___'] = {"PeeprRoute":{"initialTimeline":{"objects":[{"objectType":"post","id":"99","blogName":"myblog","content":[{"type":"text","text":"Hi Tumblr"},{"type":"image","media":[{"url":"https://media.tumblr.com/small.jpg","width":400,"height":400},{"url":"https://media.tumblr.com/big.jpg","width":1200,"height":1200}]}]}]}}};</script>`;
    const post = parseTumblrHtml(html, "https://www.tumblr.com/myblog/99", "https://www.tumblr.com/myblog/99");
    expect(post?.text).toBe("Hi Tumblr");
    expect(post?.images[0].url).toBe("https://media.tumblr.com/big.jpg");
  });

  it("YouTube: returns clean oEmbed card (no technical notice) or Cobalt MP4", () => {
    const card = parseYouTubeOEmbed(
      { title: "Demo", author_name: "Channel" },
      "https://youtu.be/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
      false,
      null,
    );
    expect(card.images[0].url).toContain("maxresdefault.jpg");
    expect(card.notice).toBeUndefined();

    const withCobalt = parseYouTubeOEmbed(
      { title: "Demo", author_name: "Channel" },
      "https://youtube.com/shorts/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
      true,
      { url: "https://cobalt.example/tunnel.mp4", height: 1080, hasAudio: true },
    );
    expect(withCobalt.videos[0].url).toBe("https://cobalt.example/tunnel.mp4");
    expect(withCobalt.notice).toBeUndefined();
  });

  it("YouTube: extracts direct InnerTube AVC1 DASH variants, default AAC audio, and progressive fallback", () => {
    const blocked = parseYouTubePlayerResponse(
      { playabilityStatus: { status: "LOGIN_REQUIRED" } },
      "https://youtu.be/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
      false,
      "TestUA",
    );
    expect(blocked).toBeNull();

    const parsed = parseYouTubePlayerResponse(
      {
        playabilityStatus: { status: "OK" },
        videoDetails: {
          title: "Sample Clip",
          author: "Creator",
          channelId: "UC12345",
          lengthSeconds: "30",
          viewCount: "12345",
          thumbnail: {
            thumbnails: [
              { url: "https://i.ytimg.com/vi/abc/hq.jpg", width: 480, height: 360 },
              { url: "https://i.ytimg.com/vi/abc/max.jpg", width: 1280, height: 720 },
            ],
          },
        },
        streamingData: {
          formats: [
            {
              itag: 18,
              url: "https://rr1.googlevideo.com/prog360.mp4",
              mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
              width: 640,
              height: 360,
              bitrate: 500_000,
            },
          ],
          adaptiveFormats: [
            {
              itag: 136,
              url: "https://rr1.googlevideo.com/vid720.mp4",
              mimeType: 'video/mp4; codecs="avc1.4d401f"',
              width: 1280,
              height: 720,
              bitrate: 1_500_000,
            },
            {
              itag: 137,
              url: "https://rr1.googlevideo.com/vid1080.mp4",
              mimeType: 'video/mp4; codecs="avc1.640028"',
              width: 1920,
              height: 1080,
              bitrate: 3_000_000,
              contentLength: "5000000",
            },
            {
              itag: 399,
              url: "https://rr1.googlevideo.com/vid1080_av1.mp4",
              mimeType: 'video/mp4; codecs="av01.0.08M.08"',
              width: 1920,
              height: 1080,
              bitrate: 2_000_000,
            },
            {
              itag: 140,
              url: "https://rr1.googlevideo.com/aud140_alt.m4a",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              bitrate: 130_000,
              audioTrack: { audioIsDefault: false },
            },
            {
              itag: 140,
              url: "https://rr1.googlevideo.com/aud140_drc.m4a",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              bitrate: 130_000,
              isDrc: true,
              audioTrack: { audioIsDefault: true },
            },
            {
              itag: 140,
              url: "https://rr1.googlevideo.com/aud140_main.m4a",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              bitrate: 128_000,
              contentLength: "480000",
              audioTrack: { audioIsDefault: true },
            },
          ],
        },
      },
      "https://youtube.com/shorts/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
      true,
      "TestUA",
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.extractor).toBe("youtube_innertube");
    expect(parsed?.authorName).toBe("Creator");
    expect(parsed?.authorUrl).toBe("https://www.youtube.com/channel/UC12345");
    expect(parsed?.stats.views).toBe(12345);
    expect(parsed?.videos).toHaveLength(1);
    const v = parsed!.videos[0];
    expect(v.url).toBe("https://rr1.googlevideo.com/vid1080.mp4?range=0-4999999");
    expect(v.contentLength).toBe(5_000_000);
    expect(v.audioContentLength).toBe(480_000);
    expect(v.dashVariants?.map((d) => d.height)).toEqual([1080, 720]);
    expect(v.audioUrl).toBe("https://rr1.googlevideo.com/aud140_main.m4a?range=0-479999");
    // 360p progressive itag 18 is omitted so YouTube never downgrades to blurry 360p over native 1080p embed.
    expect(v.fallbackUrl).toBeUndefined();
    expect(v.thumbnailUrl).toBe("https://i.ytimg.com/vi/abc/max.jpg");
    expect(v.hasAudio).toBe(true);

    // Long non-Short YouTube video (>5 min, HD exceeds 19 MiB) returns videos:[] for instant native player.
    const longYt = parseYouTubePlayerResponse(
      {
        playabilityStatus: { status: "OK" },
        videoDetails: { title: "Long Talk", author: "Speaker", lengthSeconds: "1200" },
        streamingData: {
          adaptiveFormats: [
            {
              itag: 137,
              url: "https://rr1.googlevideo.com/long1080.mp4",
              mimeType: 'video/mp4; codecs="avc1.640028"',
              width: 1920,
              height: 1080,
              contentLength: "180000000",
            },
            {
              itag: 140,
              url: "https://rr1.googlevideo.com/longaud.m4a",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              contentLength: "19000000",
            },
          ],
        },
      },
      "https://youtu.be/dQw4w9WgXcQ",
      "dQw4w9WgXcQ",
      false,
      "TestUA",
    );
    expect(longYt?.videos).toEqual([]);
  });

  it("Reddit: parses DASHPlaylist.mpd and attaches audioUrl + variants for direct muxing", () => {
    const mpd = `
      <MPD>
        <Period>
          <AdaptationSet contentType="video" mimeType="video/mp4">
            <Representation width="640" height="360" bandwidth="800000" codecs="avc1.4d401e">
              <BaseURL>DASH_360.mp4</BaseURL>
            </Representation>
            <Representation width="1920" height="1080" bandwidth="4500000" codecs="avc1.640028">
              <BaseURL>DASH_1080.mp4</BaseURL>
            </Representation>
          </AdaptationSet>
          <AdaptationSet contentType="audio" mimeType="audio/mp4">
            <Representation bandwidth="64000" codecs="mp4a.40.2">
              <BaseURL>DASH_AUDIO_64.mp4</BaseURL>
            </Representation>
            <Representation bandwidth="128000" codecs="mp4a.40.2">
              <BaseURL>DASH_AUDIO_128.mp4</BaseURL>
            </Representation>
          </AdaptationSet>
        </Period>
      </MPD>
    `;
    const dash = parseRedditDashMpd(mpd, "https://v.redd.it/vid99/");
    expect(dash.videos.map((v) => v.height)).toEqual([1080, 360]);
    expect(dash.videos[0].url).toBe("https://v.redd.it/vid99/DASH_1080.mp4");
    expect(dash.audioUrl).toBe("https://v.redd.it/vid99/DASH_AUDIO_128.mp4");

    const post = parseRedditPostData(
      {
        id: "vid99",
        is_video: true,
        secure_media: {
          reddit_video: {
            fallback_url: "https://v.redd.it/vid99/DASH_1080.mp4",
            height: 1080,
            duration: 12,
          },
        },
      },
      "https://redd.it/vid99",
      "https://rxddit.com/v/vid99.mp4",
      0,
      dash,
    );
    expect(post.videos[0].url).toBe("https://v.redd.it/vid99/DASH_1080.mp4");
    expect(post.videos[0].audioUrl).toBe("https://v.redd.it/vid99/DASH_AUDIO_128.mp4");
    expect(post.videos[0].fallbackUrl).toBe("https://rxddit.com/v/vid99.mp4");
    expect(post.videos[0].hasAudio).toBe(true);
    expect(post.notice).toBeUndefined();
  });

  it("extracts video thumbnailUrl across Facebook, Reddit, TikTok, Instagram, Threads, and Tumblr", () => {
    const fbHtml = `
      <meta property="og:title" content="Creator | Facebook" />
      <meta property="og:description" content="Short reel" />
      <meta property="og:image" content="https://scontent.example.fbcdn.net/v/t15.5256-10/thumb.jpg" />
      <script type="application/json">{"short_form_video_context":{"playable_url":"https://video.example.fbcdn.net/reel.mp4","video_owner":{"name":"Creator"}}}</script>
    `;
    const fbPost = parseFacebookHtml(
      fbHtml,
      "https://www.facebook.com/reel/123/",
      "https://www.facebook.com/reel/123/",
    );
    expect(fbPost?.videos[0].thumbnailUrl).toBe(
      "https://scontent.example.fbcdn.net/v/t15.5256-10/thumb.jpg",
    );

    const fbOg = parseFacebookHtml(
      '<meta property="og:title" content="Creator | Facebook" /><meta property="og:video" content="https://video.example.fbcdn.net/og.mp4" /><meta property="og:image" content="https://scontent.example.fbcdn.net/v/t15/og_thumb.jpg" />',
      "https://www.facebook.com/reel/456/",
      "https://www.facebook.com/reel/456/",
    );
    expect(fbOg?.videos[0].thumbnailUrl).toBe(
      "https://scontent.example.fbcdn.net/v/t15/og_thumb.jpg",
    );

    const rdPost = parseRedditPostData(
      {
        id: "rthumb1",
        is_video: true,
        preview: {
          images: [{ source: { url: "https://preview.redd.it/clip.jpg?auto=webp&amp;s=1" } }],
        },
        secure_media: {
          reddit_video: { fallback_url: "https://v.redd.it/rthumb1/DASH_720.mp4" },
        },
      },
      "https://redd.it/rthumb1",
    );
    expect(rdPost.videos[0].thumbnailUrl).toBe("https://preview.redd.it/clip.jpg?auto=webp&s=1");

    const rdOg = parseRxdditOgHtml(
      '<meta property="og:video" content="https://rxddit.com/clip.mp4" /><meta property="og:image" content="https://preview.redd.it/og.jpg" />',
      "https://redd.it/rthumb2",
      "rthumb2",
    );
    expect(rdOg?.videos[0].thumbnailUrl).toBe("https://preview.redd.it/og.jpg");

    const ttHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.video-detail":{"itemInfo":{"itemStruct":{"id":"77","desc":"clip","author":{"uniqueId":"u"},"video":{"originCover":"https://p16.tiktokcdn.com/orig.jpg","playAddr":"https://v16.tiktokcdn.com/v.mp4"}}}}}}</script>`;
    const ttPost = parseTikTokHtmlFallback(
      ttHtml,
      "https://www.tiktok.com/@u/video/77",
      "https://www.tiktok.com/@u/video/77",
    );
    expect(ttPost?.videos[0].thumbnailUrl).toBe("https://p16.tiktokcdn.com/orig.jpg");

    const igEmbed = parseInstagramEmbedHtml(
      '<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/ig_thumb.jpg?a=1&amp;b=2" /><script>{"video_url":"https:\\/\\/scontent.cdninstagram.com\\/reel.mp4"}</script>',
      "https://www.instagram.com/reel/IG1/",
      "IG1",
    );
    expect(igEmbed?.videos[0].thumbnailUrl).toBe(
      "https://scontent.cdninstagram.com/ig_thumb.jpg?a=1&b=2",
    );

    const igOg = parseInstagramProxyOg(
      '<meta property="og:video" content="https://scontent.cdninstagram.com/r.mp4" /><meta property="og:image" content="https://scontent.cdninstagram.com/og.jpg" />',
      "https://www.instagram.com/reel/IG2/",
      "IG2",
      "kkinstagram_og_fallback",
    );
    expect(igOg?.videos[0].thumbnailUrl).toBe("https://scontent.cdninstagram.com/og.jpg");

    const thOg = parseThreadsHtml(
      '<meta property="og:title" content="Bob (@bob) on Threads" /><meta property="og:video" content="https://scontent.cdninstagram.com/th.mp4" /><meta property="og:image" content="https://scontent.cdninstagram.com/th.jpg" />',
      "https://www.threads.com/@bob/post/TH1",
      "TH1",
    );
    expect(thOg?.videos[0].thumbnailUrl).toBe("https://scontent.cdninstagram.com/th.jpg");

    const tbHtml = `<script>window['___INITIAL_STATE___'] = {"PeeprRoute":{"initialTimeline":{"objects":[{"objectType":"post","id":"101","blogName":"b","content":[{"type":"video","media":{"url":"https://va.media.tumblr.com/v.mp4","type":"video/mp4"},"poster":[{"url":"https://64.media.tumblr.com/poster.jpg"}]}]}]}}};</script>`;
    const tbPost = parseTumblrHtml(
      tbHtml,
      "https://www.tumblr.com/b/101",
      "https://www.tumblr.com/b/101",
    );
    expect(tbPost?.videos[0].thumbnailUrl).toBe("https://64.media.tumblr.com/poster.jpg");

    const tbOg = parseTumblrHtml(
      '<meta property="og:video" content="https://va.media.tumblr.com/og.mp4" /><meta property="og:image" content="https://64.media.tumblr.com/og.jpg" />',
      "https://www.tumblr.com/b/102",
      "https://www.tumblr.com/b/102",
    );
    expect(tbOg?.videos[0].thumbnailUrl).toBe("https://64.media.tumblr.com/og.jpg");
  });
});
