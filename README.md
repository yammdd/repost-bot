<p align="center">
  <img src="assets/bot-avatar.png" alt="repost-bot procedural anime mascot" width="144" height="144" />
</p>

<h1 align="center">repost-bot</h1>

<p align="center">
  <strong>Zero-cost Cloudflare Workers Discord bot that renders original HQ images and 1080p videos from 11 social platforms using Discord Components V2.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Runtime-Cloudflare_Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
  <img src="https://img.shields.io/badge/TypeScript-Zero_Runtime_Deps-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript Zero Runtime Dependencies" />
  <img src="https://img.shields.io/badge/Discord-Components_V2-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Discord Components V2" />
  <img src="https://img.shields.io/badge/Cost-%240%2Fmonth-3D7A5A?style=flat-square" alt="Free tier" />
</p>

---

## Features

- **100% Free (\$0/month) Serverless Hosting:** Runs on the Cloudflare Workers Free Tier (`100,000 req/day`, `10 ms CPU/req`, `128 MB RAM`, no credit card required) with **zero runtime npm dependencies**.
- **Works in Servers & DMs (User Install):** Configured with `integration_types: [0, 1]` and `contexts: [0, 1, 2]`. Slash commands work in servers, bot DMs, and group DMs.
- **Optional BYOK AI Post Translation:** Pass `translate:True` (and optional `target_lang`) on `/repost` to translate post text only (including quoted posts and Community Notes) into **English** by default (13 languages supported). API keys are write-only, validated via a live smoke test, and encrypted in Cloudflare D1 with AES-256-GCM + HKDF-SHA256.
- **Dual-Mode Original/Best Video (up to 4K/1080p) & HQ Image Delivery:**
  - **Images & Clips `<= 19.5 MiB` total (`<= 19 MiB` single):** Uploaded raw (no recompression) as permanent Discord attachments inside a Components V2 `MediaGallery`. On HTTP `413` (non-boosted servers), automatically switches to the signed `/m/*` proxy without downgrading resolution.
  - **Heavy 4K/1080p Videos (`> 19 MiB` or timeout):** Always keeps the original highest-resolution stream and serves it zero-copy through an **HMAC-SHA256 signed Worker proxy** (`/m/*`) with HTTP `Range` (`206 Partial Content`) forwarding, CDN host allowlisting, and a `4K / 2K / HD / Original Video` Link Button.
- **Rich Context & Safety:** Preserves captions, author avatars, Community Notes (X), quoted posts/crossposts, engagement metrics, automatic NSFW/sensitive spoiler wrapping, mention neutralization (`@everyone`/`@here`), hop-by-hop SSRF validation, and a persistent **Delete** button (requester or `Manage Messages`).

---

## Commands

| Command | Type | Description |
| :--- | :--- | :--- |
| `/repost` | Slash Command | `url` *(required)*, `spoiler` *(optional)*, `translate` *(optional)*, `target_lang` *(optional)* |
| `/supported` | Slash Command | Ephemeral summary of all 11 supported platforms and usage tips |
| `/config` | Slash Command | Save your OpenAI-compatible AI API key, endpoint, and model privately (`scope`: Server or Personal) |
| `/model` | Slash Command | Switch the active AI model without re-entering your API key (smoke-tested before saving) |
| `/language` | Slash Command | Set the default translation target language (default: **English**) |
| `/status` | Slash Command | Show AI translation configuration status (never exposes keys or endpoint URLs) |
| `/reset_config` | Slash Command | Clear saved AI credentials and cached translations for the selected scope |

---

## Supported Platforms (11)

| Platform | URL Patterns | Media & Extraction Notes |
| :--- | :--- | :--- |
| **X (Twitter)** | `x.com`, `twitter.com` | Original `?name=orig` photos, 1080p MP4 variants, Community Notes, NSFW flag, Quote Tweets (FxTwitter API + VxTwitter fallback) |
| **TikTok** | `tiktok.com`, `vm/vt.tiktok.com` | No-watermark 1080p `hdplay` MP4 and photo slideshows (TikWM API + SSR HTML / oEmbed fallback) |
| **Instagram** | `instagram.com/p/*`, `/reel/*` | Posts, Reels, and carousels (embed JSON + optional `IG_COOKIE`, `kkinstagram`/`vxinstagram` OG fallback) |
| **Facebook** | `facebook.com`, `fb.watch` | Public posts, photos, Reels & Watch HD MP4 (SSR `comet_sections` + optional `FB_COOKIE`, OG fallback) |
| **Threads** | `threads.com`, `threads.net` | Shortcode-matched posts, carousels, quotes, and HD MP4 (`video_versions` + FixThreads fallback) |
| **Reddit** | `reddit.com`, `redd.it` | Full-res `i.redd.it` images, galleries, crossposts, and muxed audio video via `rxddit` OG fallback |
| **Bluesky** | `bsky.app/profile/*/post/*` | AT Protocol `fullsize` images, labels/NSFW, quotes, and direct PDS `com.atproto.sync.getBlob` MP4 video |
| **Pixiv** | `pixiv.net/artworks/*` | Multi-page original full-res artworks with `Referer` handling, NSFW flag, Ugoira cover notice (Ajax API + Phixiv fallback) |
| **Twitch Clips** | `clips.twitch.tv`, `twitch.tv/*/clip/*` | Signed 1080p60 MP4 clips via public GraphQL (`VideoAccessToken_Clip`) |
| **Tumblr** | `tumblr.com`, `*.tumblr.com/post/*` | Highest-res NPF images and MP4 video (`___INITIAL_STATE___` + OG fallback) |
| **YouTube** | `youtube.com/watch`, `/shorts/`, `youtu.be` | oEmbed metadata + `maxresdefault` thumbnail; optional `COBALT_API_URL` unlocks 1080p MP4 |

---

## Limitations on Cloudflare Workers Free Tier

- **No passive `on_message` auto-embed:** Workers use Discord's HTTP Interactions Endpoint (no persistent Gateway WebSocket). Use `/repost` or right-click **Apps -> Repost**.
- **No `ffmpeg` / `yt-dlp`:** YouTube 1080p DASH and Reddit split DASH audio require an external muxer (`COBALT_API_URL` for YouTube; `rxddit` OG fallback for Reddit). Pixiv Ugoira shows the original cover frame.
- **Meta datacenter IP blocks:** Instagram/Facebook/Threads occasionally show login walls on Cloudflare edge IPs. Setting optional `IG_COOKIE` / `FB_COOKIE` from a burner account significantly improves reliability.

---

## Deploy to Cloudflare Workers (\$0 Setup)

### 1. Create a Discord Application
1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create an app (or open your existing `repost-bot` app).
2. Under **General Information**, copy **Application ID** (`DISCORD_APP_ID`) and **Public Key** (`DISCORD_PUBLIC_KEY`).
3. Under **Bot**, copy or reset the **Bot Token** (`DISCORD_BOT_TOKEN`, used only once locally to register commands). No Privileged Gateway Intents are needed.
4. Under **Installation**, enable both **Guild Install** and **User Install** so the bot works in servers and DMs.

### 2. Install & Configure Locally
```bash
npm install
cp .dev.vars.example .dev.vars
# Fill DISCORD_APP_ID, DISCORD_PUBLIC_KEY, DISCORD_BOT_TOKEN in .dev.vars
```

### 3. Register Slash Commands & Context Menu
```bash
npm run register
```

### 4. Deploy to Cloudflare Workers
```bash
npx wrangler login
npx wrangler secret put DISCORD_APP_ID
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put PROXY_SIGNING_KEY   # Enter any random 32+ char string
npm run deploy
```

Optional secrets (only if needed):
- `VAULT_MASTER_KEY`: fixed random 32+ char string (required alongside D1 binding `DB` for optional BYOK AI translation; never change after users/servers run `/config`).
- `ALLOWED_CHANNEL_IDS`: comma-separated guild channel/parent IDs (DMs stay enabled).
- `COBALT_API_URL`: self-hosted Cobalt API base URL for YouTube 1080p MP4.
- `FB_COOKIE` / `IG_COOKIE`: optional cookies from a burner account.

### 5. Connect Discord Interactions Endpoint
1. Copy your deployed Worker URL (e.g. `https://repost-bot.<subdomain>.workers.dev`).
2. In **Discord Developer Portal -> General Information -> Interactions Endpoint URL**, paste that URL and click **Save Changes**. Discord sends a signed `PING` and the Worker responds with `PONG`.

---

## Local Development & Testing

```bash
npm run typecheck                           # TypeScript strict check
npm test                                    # Offline Vitest unit test suite
npm run inspect -- "https://x.com/X/status/20"
npm run dev                                 # Local Wrangler Worker dev server
npx wrangler deploy --dry-run --outdir dist # Verify Workers bundle
```

---

## Legal & Privacy

See [PRIVACY.md](PRIVACY.md), [TERMS.md](TERMS.md), [SECURITY.md](SECURITY.md), and [CODING_STANDARDS.md](CODING_STANDARDS.md).
