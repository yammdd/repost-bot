/** Local CLI inspector for testing providers without deploying to Cloudflare or Discord. */

import { fetchPost, resolveLink } from "../providers/index.js";
import type { Env, QualityMode } from "../types.js";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const compact = args.includes("--compact");
const urls = args.filter((a) => !a.startsWith("--"));

if (urls.length === 0) {
  console.error("Usage: npm run inspect -- <url> [<url>...] [--json] [--compact]");
  process.exit(1);
}

const env: Env = {
  DISCORD_APP_ID: process.env.DISCORD_APP_ID ?? "",
  DISCORD_PUBLIC_KEY: process.env.DISCORD_PUBLIC_KEY ?? "",
  COBALT_API_URL: process.env.COBALT_API_URL,
  FB_COOKIE: process.env.FB_COOKIE,
  IG_COOKIE: process.env.IG_COOKIE,
};

const quality: QualityMode = compact ? "compact" : "best";
const results: unknown[] = [];
let exitCode = 0;

for (const rawUrl of urls) {
  const { link, reason } = resolveLink(rawUrl);
  if (!link) {
    exitCode = 1;
    if (asJson) {
      results.push({ sourceUrl: rawUrl, error: reason });
    } else {
      console.error(`[ERROR] (${reason}) ${rawUrl}`);
    }
    continue;
  }

  try {
    const post = await fetchPost(link, { env, quality, origin: "https://example.workers.dev" });
    if (asJson) {
      results.push(post);
    } else {
      console.log(`\n=== ${post.platform} (${post.extractor}) ===`);
      console.log(`Author : ${post.authorName ?? "?"} ${post.authorHandle ?? ""}`);
      console.log(`URL    : ${post.permalinkUrl ?? post.finalUrl}`);
      console.log(`NSFW   : ${Boolean(post.isNsfw)} | Images: ${post.images.length} | Videos: ${post.videos.length}`);
      if (post.text) console.log(`Text   : ${post.text.slice(0, 300)}`);
      if (post.communityNote) console.log(`Note   : ${post.communityNote.slice(0, 200)}`);
      for (const [i, v] of post.videos.entries()) {
        console.log(`Video[${i}]: ${v.width ?? "?"}x${v.height ?? "?"} audio=${v.hasAudio} ${v.url}`);
      }
      for (const [i, img] of post.images.entries()) {
        console.log(`Image[${i}]: ${img.width ?? "?"}x${img.height ?? "?"} ${img.url}`);
      }
      if (post.notice) console.log(`Notice : ${post.notice}`);
    }
  } catch (err) {
    exitCode = 1;
    if (asJson) {
      results.push({ sourceUrl: rawUrl, error: String(err) });
    } else {
      console.error(`[ERROR] ${rawUrl}:`, err);
    }
  }
}

if (asJson) {
  console.log(JSON.stringify(results, null, 2));
}
process.exit(exitCode);
