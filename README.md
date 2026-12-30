<p align="center">
  <img src="assets/bot-avatar.png" alt="repost-bot original mascot" width="144" height="144" />
</p>

<h1 align="center">repost-bot</h1>

<p align="center">
  <strong>Render public posts from 11 social platforms with original images, highest-quality video, and optional AI translation inside Discord via Components V2.</strong>
</p>

<p align="center">
  <a href="https://discord.com/oauth2/authorize?client_id=1576127448100110507">
    <img src="https://img.shields.io/badge/Add_to_Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Add repost-bot to Discord" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/yammdd/repost-bot/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/yammdd/repost-bot/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" />
  </a>
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript Strict" />
  <img src="https://img.shields.io/badge/Discord-Components_V2-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Discord Components V2" />
  <img src="https://img.shields.io/badge/Platforms-11_Supported-2F7CF6?style=flat-square" alt="11 Supported Platforms" />
  <img src="https://img.shields.io/badge/Security-SSRF_%2B_AES--256--GCM-3D7A5A?style=flat-square" alt="SSRF and AES-256-GCM" />
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#highlights">Highlights</a> &bull;
  <a href="#commands">Commands</a> &bull;
  <a href="#supported-platforms">Platforms</a> &bull;
  <a href="#how-it-works">How It Works</a> &bull;
  <a href="#self-hosting">Self-Hosting</a>
</p>

<p align="center">
  <img src="assets/preview-repost.png" alt="Preview of /repost Components V2 post cards in Discord" width="760" />
</p>

---

## Quick Start

1. **Invite the bot:** Click **[Add to Discord](https://discord.com/oauth2/authorize?client_id=1576127448100110507)** to install `repost-bot` in your server or on your personal account (DMs and group DMs supported).
2. **Repost any public link:** Run `/repost url:<link>` in any channel or DM. The bot never passively reads chat messages and requires zero privileged intents.
3. **Optional translation and spoilers:** Add `translate:True` to translate post text into English by default (or pick a one-off `target_lang`), and `spoiler:True` to wrap the card and media behind a spoiler.
4. **Clean up anytime:** The requester or any moderator with `Manage Messages` can remove a rendered card using its **Delete** button.

---

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Original Images &amp; Highest-Quality Video</strong><br />
      Uploads untouched images and always selects the highest available MP4 stream (up to 4K, 2K, or 1080p in both landscape and portrait). Clips within 19.5 MiB attach directly as permanent Discord files; larger or slow streams route zero-copy through an HMAC-signed proxy with HTTP <code>Range</code> support and a <code>4K / 2K / HD / Original Video</code> button without ever downgrading resolution.
    </td>
    <td width="50%" valign="top">
      <strong>Rich Post Context in Components V2</strong><br />
      Renders clean cards with author avatars, full captions, Community Notes, quoted posts and crossposts, engagement metrics, localized timestamps, and up to 10 items inside a unified <code>MediaGallery</code>. Automatic NSFW detection wraps sensitive posts behind spoilers.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Optional BYOK AI Translation</strong><br />
      Translates post text only (main caption, quoted text, and Community Notes) into 13 target languages, defaulting to English. Supports 7 OpenAI-compatible presets plus custom HTTPS endpoints across Server and Personal scopes, verified with a live smoke test and encrypted write-only with AES-256-GCM.
    </td>
    <td width="50%" valign="top">
      <strong>Hardened &amp; Privacy-First</strong><br />
      Verifies Ed25519 signatures on every Discord interaction, enforces hop-by-hop SSRF validation on both social and AI endpoints, strips credentials on cross-origin redirects, redacts secrets from errors, neutralizes mass mentions, and isolates untrusted post text inside prompt-injection delimiters.
    </td>
  </tr>
</table>

---

## Commands

| Command | Scope | Description |
| :--- | :--- | :--- |
| `/repost url [spoiler] [translate] [target_lang]` | Server &amp; DM | Render a public post with original images and highest-quality video; optionally wrap in a spoiler or translate post text |
| `/supported` | Server &amp; DM | Show an ephemeral list of all 11 supported platforms and usage tips |
| `/config [scope]` | Admin (Server) / Self (Personal) | Select an AI provider or custom endpoint, enter an API key privately, and verify with a live smoke test |
| `/model [model_id] [scope]` | Admin (Server) / Self (Personal) | Switch the active translation model without re-entering your API key (smoke-tested before saving) |
| `/language language [scope]` | Admin (Server) / Self (Personal) | Set the default target language for translations (13 languages; default `en` English) |
| `/status [scope]` | Server &amp; DM | View active provider, model, default target language, and storage status (never exposes keys or endpoint URLs) |
| `/reset_config [scope]` | Admin (Server) / Self (Personal) | Delete saved encrypted credentials and cached translations for the selected scope |

---

## Supported Platforms

| Platform | URL Patterns | Media &amp; Extraction Notes |
| :--- | :--- | :--- |
| **X (Twitter)** | `x.com`, `twitter.com` | Original `?name=orig` photos, highest-resolution MP4 (4K and portrait 1080p supported), Community Notes, NSFW flags, quote tweets (FxTwitter API + VxTwitter fallback) |
| **TikTok** | `tiktok.com`, `vm/vt.tiktok.com` | Watermark-free `hdplay` MP4 and photo slideshows (TikWM API + SSR `bitrateInfo` preferring H.264/AVC1 + oEmbed fallback) |
| **Instagram** | `instagram.com/p/*`, `/reel/*` | Posts, Reels, and carousels with highest-res `video_versions` selection (embed JSON + optional `IG_COOKIE`, `kkinstagram`/`vxinstagram` fallback) |
| **Facebook** | `facebook.com`, `fb.watch` | Public posts, `/share/` links, photos, Reels, and Watch HD MP4 (`progressive_urls` and SSR JSON + optional `FB_COOKIE`, OG fallback) |
| **Threads** | `threads.com`, `threads.net` | Shortcode-matched posts, carousels, quotes, and highest-res `video_versions` MP4 (FixThreads fallback) |
| **Reddit** | `reddit.com`, `redd.it` | Full-resolution `i.redd.it` images, galleries, crossposts, and muxed audio video via `rxddit` fallback |
| **Bluesky** | `bsky.app/profile/*/post/*` | AT Protocol `fullsize` images, NSFW labels, quoted posts, and direct PDS `getBlob` MP4 video |
| **Pixiv** | `pixiv.net/artworks/*` | Multi-page original artworks with `Referer` proxying, NSFW flags, and Ugoira cover notice (Ajax API + Phixiv fallback) |
| **Twitch Clips** | `clips.twitch.tv`, `twitch.tv/*/clip/*` | Signed MP4 clips up to 4K60 via public GraphQL (`VideoAccessToken_Clip`) |
| **Tumblr** | `tumblr.com`, `*.tumblr.com/post/*` | Highest-resolution NPF images and MP4 video (`___INITIAL_STATE___` + OG fallback) |
| **YouTube** | `youtube.com/watch`, `/shorts/`, `youtu.be` | Short clips and Shorts mux directly via InnerTube + pure-TS MP4 muxer; long or blocked videos use Discord's native playable YouTube player (or optional `COBALT_API_URL`) |

---

## How It Works

```mermaid
flowchart LR
  A["Slash Command (/repost)"] --> B["Ed25519 Verify and Route"]
  B --> C["Platform Extractor (11 Providers + SSRF Guard)"]
  C --> D["Media Pipeline (Original + Signed Proxy)"]
  C --> E["Optional AI Translator (AES-256-GCM BYOK)"]
  D --> F["Components V2 Card (Gallery + Delete)"]
  E --> F
```

---

## Self-Hosting

Expand one of the guides below to run your own instance.

<details>
<summary><strong>Deployment Setup</strong></summary>

1. Install dependencies and authenticate the deployment CLI:

```bash
npm install
npx wrangler login
```

2. Configure runtime secrets (set via your dashboard as Secrets, or through the CLI):

```bash
npx wrangler secret put DISCORD_APP_ID
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put PROXY_SIGNING_KEY
```

3. Optional BYOK translation setup:
   - Provision the SQLite database matching `wrangler.jsonc`, place its `database_id` in `wrangler.jsonc`, and apply the schema:
     ```bash
     npm run db:migrate:remote
     ```
   - Set a fixed 32+ character `VAULT_MASTER_KEY` secret (keep it unchanged once users or servers save credentials via `/config`).

4. Optional provider secrets (only if needed):
   - `ALLOWED_CHANNEL_IDS`: comma-separated guild channel or parent IDs (DMs stay enabled).
   - `COBALT_API_URL`: self-hosted Cobalt API base URL for muxed YouTube video.
   - `FB_COOKIE` / `IG_COOKIE`: optional cookies to reduce login-wall blocks on public posts.

5. Deploy and register the 7 slash commands (or trigger the **Register Discord Slash Commands** GitHub Action):

```bash
npm run deploy
npm run register
```

6. In the [Discord Developer Portal](https://discord.com/developers/applications):
   - Under **General Information**, set **Interactions Endpoint URL** to `https://<your-deployed-url>/interactions` (signature verification responds automatically to `PING`).
   - Under **Installation**, enable both **Guild Install** and **User Install**. No privileged gateway intents are needed.

</details>

<details>
<summary><strong>Local Development &amp; Verification</strong></summary>

```bash
cp .dev.vars.example .dev.vars
# Fill DISCORD_APP_ID, DISCORD_PUBLIC_KEY, DISCORD_BOT_TOKEN (and optional VAULT_MASTER_KEY)

npm run db:migrate:local
npm run typecheck
npm test
npm run inspect -- "https://x.com/X/status/20"
npm run dev
```

Note on presence: HTTP-based Discord apps do not maintain a WebSocket Gateway session, so they display as offline in member lists while responding to commands, buttons, and modals 24/7.

</details>

---

## Limitations

- **Public posts only:** Private profiles, friends-only posts, and closed groups cannot be fetched without authentication.
- **Oversized & split DASH streams:** Videos over Discord's ~48 MiB inline playback ceiling display an attached preview thumbnail instead of a broken embed (except YouTube, which falls back to Discord's native interactive player). Pixiv Ugoira displays the original cover frame.
- **Aggressive datacenter rate limits:** Instagram, Facebook, and Threads occasionally return login walls to hosting IP ranges; setting optional `IG_COOKIE` or `FB_COOKIE` improves success rates.

---

## Contributing & Standards

Before opening a pull request, review:
- [CONTRIBUTING.md](CONTRIBUTING.md): branching, Conventional Commits, pull request workflow, and repository map
- [CODING_STANDARDS.md](CODING_STANDARDS.md): TypeScript conventions, media limits, and security invariants
- [SECURITY.md](SECURITY.md): threat model, SSRF rules, encryption details, and vulnerability reporting

---

## Legal & Privacy

See [PRIVACY.md](PRIVACY.md) and [TERMS.md](TERMS.md).
