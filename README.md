<p align="center">
  <img src="assets/bot-avatar.png" alt="repost-bot procedural anime mascot" width="144" height="144" />
</p>

<h1 align="center">repost-bot</h1>

<p align="center">
  <strong>Turn public Facebook, X, Threads, and Bluesky links into clean text and image post cards inside Discord via <code>/repost</code> and Components V2.</strong>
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
  <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.11+" />
  <img src="https://img.shields.io/badge/discord.py-Components_V2-5865F2?style=flat-square&logo=discord&logoColor=white" alt="discord.py Components V2" />
  <img src="https://img.shields.io/badge/Platforms-FB_%7C_X_%7C_Threads_%7C_Bluesky-2F7CF6?style=flat-square" alt="Supported Platforms" />
  <img src="https://img.shields.io/badge/Security-SSRF_Guarded-3D7A5A?style=flat-square" alt="SSRF Guarded" />
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#commands">Commands</a> &bull;
  <a href="#supported-platforms">Platforms</a> &bull;
  <a href="#how-it-works">How It Works</a> &bull;
  <a href="#self-hosting">Self-Hosting</a> &bull;
  <a href="#contributing--standards">Contributing</a>
</p>

<p align="center">
  <img src="assets/preview-repost.png" alt="Preview of /repost Components V2 post cards in Discord" width="760" />
</p>

---

## Quick Start

1. **Invite the bot:** Click **[Add to Discord](https://discord.com/oauth2/authorize?client_id=1576127448100110507)** to install `repost-bot` on your server.
2. **Repost on demand:** Run `/repost url:<link>` in any channel where the bot can post. The bot does not auto-scan normal chat messages and does not require `MESSAGE CONTENT INTENT`.
3. **Optional spoiler mode:** Pass `spoiler:True` (or wrap the link in `||...||`) to hide the rendered card and gallery behind a spoiler.
4. **Clean up anytime:** The user who ran `/repost` or any moderator with `Manage Messages` can remove the card with the **Delete** button.

---

## Commands

| Command | Parameters | Description |
| :--- | :--- | :--- |
| `/repost` | `url` *(required)*, `spoiler` *(optional, default `False`)* | Fetch a public Facebook, X, Threads, or Bluesky text/image post and render it as a Discord Components V2 card |

---

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Explicit On-Demand Rendering</strong><br />
      Runs strictly through the <code>/repost</code> slash command rather than listening to general chat. Extracts full captions, author and group headers, localized Discord timestamps, quoted reposts, external link titles, engagement metrics, and up to 10 images in a native <code>MediaGallery</code> while skipping video posts when <code>SKIP_VIDEO_POSTS=true</code>.
    </td>
    <td width="50%" valign="top">
      <strong>Permanent Discord Media Uploads</strong><br />
      Downloads post images into memory and uploads them directly as Discord attachments so expiring social CDN links never break. Images compress off the event loop only when the combined payload exceeds 8.5 MB.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Pluggable Multi-Platform Providers</strong><br />
      Built-in extractors for public Facebook posts, X, Threads, and Bluesky with zero browser automation or account cookies. Adding another platform takes one module under <code>providers/</code> and one registry entry.
    </td>
    <td width="50%" valign="top">
      <strong>Hardened &amp; Privacy-First</strong><br />
      Requires zero privileged intents (no <code>MESSAGE CONTENT INTENT</code>). Enforces hop-by-hop SSRF validation on redirects, 15 MB streaming caps, Pillow pixel guards, Markdown and mention neutralization, single-flight TTL caching, per-user cooldowns, optional spoilers, and a persistent <strong>Delete</strong> button.
    </td>
  </tr>
</table>

---

## Supported Platforms

| Platform | Supported URL Patterns | Extraction Method |
| :--- | :--- | :--- |
| **Facebook** (public) | `/share/p/...`, `/posts/...`, `/story.php`, `/permalink.php`, `/groups/.../posts/...`, `/photo/?fbid=...` | SSR JSON (`data-sjs`) with OpenGraph fallback |
| **X (Twitter)** | `x.com/*/status/*`, `twitter.com/*/status/*` | FxTwitter API with VxTwitter fallback |
| **Threads** | `threads.com/@*/post/*`, `threads.net/@*/post/*` | SSR JSON matched by post shortcode with OpenGraph fallback |
| **Bluesky** | `bsky.app/profile/*/post/*` | AT Protocol public API (`getPostThread`) |

---

## How It Works

```mermaid
flowchart LR
  A["Slash Command<br/>(/repost url spoiler)"] --> B["Validate &amp; Route<br/>(channel, provider, cooldown)"]
  B --> C["Single-Flight TTL Cache<br/>+ SSRF-Safe Fetch"]
  C --> D["Platform Provider<br/>(FB / X / Threads / Bluesky)"]
  D -->|"has_video = true"| E["Ephemeral Notice"]
  D -->|"text / images"| F["Stream &amp; Fit Images<br/>(Worker Thread, &lt;= 8.5 MB)"]
  F --> G["Components V2 Card<br/>(Container + MediaGallery)"]
```

---

## Configuration

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DISCORD_TOKEN` | *(required)* | Bot token from the Discord Developer Portal |
| `SKIP_VIDEO_POSTS` | `true` | Skip posts containing video attachments |
| `USER_COOLDOWN_SECONDS` | `3` | Per-user cooldown between `/repost` calls (`0` to disable) |
| `CACHE_TTL_SECONDS` | `300` | In-memory post cache TTL in seconds (`0` to disable) |
| `ALLOWED_CHANNEL_IDS` | *(empty)* | Optional comma-separated channel IDs; empty allows all channels |
| `DEV_GUILD_ID` | *(empty)* | Optional server ID for instant slash command sync during development; empty syncs globally |
| `HEALTH_PORT` | *(empty)* | Optional HTTP readiness port for `/healthz` (falls back to `PORT`) |
| `LOG_LEVEL` | `INFO` | Logging verbosity (`INFO` or `DEBUG`) |

---

## Self-Hosting

Expand one of the deployment guides below.

<details>
<summary><strong>Deploy on Railway (Recommended)</strong></summary>

This repository includes `railway.toml`, a multi-stage `Dockerfile`, and a `GET /healthz` readiness endpoint.

1. Sign in at [Railway](https://railway.com) and select **New Project > Deploy from GitHub Repo** (`yammdd/repost-bot`).
2. Open **Variables** and add:
   - `DISCORD_TOKEN`: your bot token from the Discord Developer Portal
   - `HEALTH_PORT`: `8080`
3. Railway builds the Docker image automatically, verifies `/healthz`, syncs `/repost` globally on startup, and redeploys on every merge to `main`.

</details>

<details>
<summary><strong>Deploy with Docker Compose</strong></summary>

```bash
cp .env.example .env
# Set DISCORD_TOKEN in .env
docker compose up -d --build
```

Verify container readiness:

```bash
curl http://127.0.0.1:8080/healthz
```

</details>

<details>
<summary><strong>Local Setup &amp; Discord Developer Portal</strong></summary>

1. Create an application at [Discord Developer Portal](https://discord.com/developers/applications).
2. Under **General Information**, upload `assets/bot-avatar.png` (`1024x1024`, vector source in `assets/bot-avatar.svg`) and `assets/bot-banner.png` (`1360x480`, 17:6 ratio, vector source in `assets/bot-banner.svg`).
3. Suggested bot description (297 / 400 characters):
   > Render public text and image posts from Facebook, X, Threads, and Bluesky inside Discord using /repost and Components V2. Displays full captions, quotes, engagement metrics, and up to 10 images in a native gallery while skipping video posts. Includes optional spoiler wrapping and a Delete button.
4. No privileged gateway intents are required (`MESSAGE CONTENT INTENT` can stay disabled).
5. Under **Installation** or **OAuth2 > URL Generator**, enable scopes `bot` and `applications.commands` with permissions `View Channels`, `Send Messages`, `Send Messages in Threads`, `Attach Files`, and `Embed Links`.
6. Install dependencies and run locally:

```bash
python -m venv .venv
pip install -r requirements.txt
cp .env.example .env
# Set DISCORD_TOKEN in .env
python bot.py
```

Inspect extraction via CLI without Discord or run the offline test suite:

```bash
python cli.py "https://www.facebook.com/share/p/..."
python cli.py "https://x.com/X/status/20" --json
python -m unittest discover -s tests -v
```

</details>

---

## Limitations

- **Public posts only:** private profiles, friends-only posts, and closed groups are inaccessible without login.
- **Datacenter IPs on Meta platforms:** Facebook and Threads use public SSR HTML responses and may enforce login walls on some cloud IP ranges. If encountered on your host, uncomment `curl-cffi>=0.7.0` in `requirements.txt` to enable Chrome TLS impersonation in `providers/facebook.py`.

---

## Contributing & Standards

Before opening a pull request, read:
- [CONTRIBUTING.md](CONTRIBUTING.md): branching, Conventional Commits, PR workflow, and repository map
- [CODING_STANDARDS.md](CODING_STANDARDS.md): clean code, async Discord rules, copy discipline, and security invariants
- [SECURITY.md](SECURITY.md): security model and vulnerability reporting

---

## Legal & Privacy

See [PRIVACY.md](PRIVACY.md) and [TERMS.md](TERMS.md).
