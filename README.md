<p align="center">
  <img src="assets/banner.png" alt="repost-bot banner" width="680" />
</p>

# repost-bot

A Discord bot that extracts public text and image posts from Facebook, X, Threads, and Bluesky and renders them natively in chat with Discord Components V2. Video posts are skipped by default so the bot focuses strictly on readable post cards and image galleries.

## Supported platforms

| Platform | Supported URL patterns | Extraction method |
| :--- | :--- | :--- |
| **Facebook** (public) | `/share/p/...`, `/posts/...`, `/story.php`, `/permalink.php`, `/groups/.../posts/...`, `/photo/?fbid=...` | SSR JSON (`data-sjs`) with OpenGraph fallback |
| **X (Twitter)** | `x.com/*/status/*`, `twitter.com/*/status/*` | FxTwitter API with VxTwitter fallback |
| **Threads** | `threads.com/@*/post/*`, `threads.net/@*/post/*` | SSR JSON matched by post shortcode with OpenGraph fallback |
| **Bluesky** | `bsky.app/profile/*/post/*` | AT Protocol public API (`getPostThread`) |

## Features

- **Native Components V2 layout:** renders a platform-colored `Container`, author/group header with `Thumbnail` avatar, localized Discord timestamp, full body text, quoted/reposted blocks, external link metadata, engagement counts, and a `MediaGallery` of up to 10 images.
- **Text and image focus:** video-only URLs and posts containing video attachments are ignored when `SKIP_VIDEO_POSTS=true`.
- **Permanent image attachments:** downloads post images into memory and uploads them to Discord so expiring CDN URLs do not break. Images are compressed off the event loop only when the combined payload exceeds 8.5 MB.
- **Discord conventions:** skips URLs wrapped in `<...>`, mirrors `||...||` spoilers onto the container and gallery items, suppresses broken default previews on the original message when permitted, and includes a persistent **Delete** button for the requester or moderators with `Manage Messages`.
- **Hardened runtime:** shared `httpx.AsyncClient` connection pool, hop-by-hop SSRF IP verification across redirects, 15 MB per-image streaming cap, Pillow decompression-bomb limit, Markdown and mention neutralization, single-flight TTL cache, per-user cooldown, and clean task cancellation on shutdown.

## Configuration

Copy `.env.example` to `.env` for local runs, or set these variables in your hosting dashboard:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DISCORD_TOKEN` | *(required)* | Bot token from the Discord Developer Portal |
| `SKIP_VIDEO_POSTS` | `true` | Skip posts containing video attachments |
| `SUPPRESS_ORIGINAL_EMBED` | `true` | Hide Discord's default preview on the source message |
| `MAX_LINKS_PER_MESSAGE` | `3` | Maximum supported links processed per message (`1`–`5`) |
| `USER_COOLDOWN_SECONDS` | `3` | Per-user cooldown between link messages (`0` to disable) |
| `CACHE_TTL_SECONDS` | `300` | In-memory post cache TTL in seconds (`0` to disable) |
| `ALLOWED_CHANNEL_IDS` | *(empty)* | Optional comma-separated channel IDs; empty allows all channels |
| `LOG_LEVEL` | `INFO` | Logging verbosity (`INFO` or `DEBUG`) |

## Discord Developer Portal setup

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. Under **General Information**, optionally upload `assets/avatar.png` (`1024x1024`), `assets/banner.png` (`680x240`), and set the description:
   > Renders public text and image posts from Facebook, X, Threads, and Bluesky directly in chat using Discord Components V2. Displays full captions, quotes, engagement metrics, and up to 10 images in a native gallery while skipping video posts. Wrap links in `<...>` to opt out or `||...||` for spoilers.
3. Under **Bot**, enable **Message Content Intent** and copy the bot token.
4. Under **OAuth2 -> URL Generator**, select the `bot` scope and grant:
   - `View Channels`
   - `Send Messages`
   - `Send Messages in Threads`
   - `Attach Files`
   - `Embed Links`
   - `Read Message History`
   - `Manage Messages` *(optional, used to suppress the original link preview)*

## Running locally

```bash
pip install -r requirements.txt
cp .env.example .env
# Set DISCORD_TOKEN inside .env
python bot.py
```

## Deploying on Railway

This repository includes `railway.toml` and `.python-version` for worker deployment:

1. Push the repository to GitHub.
2. In Railway, choose **New Project -> Deploy from GitHub repo** and select this repository.
3. Under the service **Variables** tab, add `DISCORD_TOKEN` (and any optional variables above).
4. Railway builds with Railpack and starts `python bot.py` automatically; no public domain or HTTP port is required.

## CLI inspection and testing

Inspect extracted post data without connecting to Discord:

```bash
python cli.py "https://www.facebook.com/share/p/..."
python cli.py "https://x.com/X/status/20" --json
python cli.py "https://www.threads.com/@user/post/..." --download ./downloads
```

Run the automated unit test suite:

```bash
python -m unittest discover -s tests -v
```

## Project structure

```text
repost-bot/
├── bot.py                # Discord client, event handlers, Components V2 view builder
├── cli.py                # Standalone CLI inspector for testing extraction
├── http_utils.py         # Shared HTTP client, SSRF guard, URL cleaner, TTL cache, cooldown
├── media.py              # Streaming image downloader and threaded budget compressor
├── models.py             # Shared post, media, stats, and error dataclasses
├── providers/
│   ├── __init__.py       # Provider registry, link matcher, spoiler/opt-out handling
│   ├── base.py           # PlatformProvider contract
│   ├── facebook.py       # Public Facebook SSR JSON & OpenGraph extractor
│   ├── twitter.py        # X / Twitter extractor (FxTwitter + VxTwitter fallback)
│   ├── threads.py        # Public Threads SSR JSON & OpenGraph extractor
│   └── bluesky.py        # Bluesky AT Protocol extractor
├── tests/
│   └── test_bot.py       # Offline unit test suite
├── assets/
│   ├── avatar.png        # Bot icon (1024x1024)
│   └── banner.png        # Bot banner (680x240)
├── railway.toml          # Railway worker build & deploy config
├── .python-version       # Pinned Python 3.12 runtime
├── .env.example          # Environment variable template
└── requirements.txt      # Python dependencies
```

### Adding a new platform

1. Create `providers/<platform>.py` exporting a `PROVIDER = PlatformProvider(...)` instance.
2. Add it to `PROVIDERS` in `providers/__init__.py`.

`bot.py` and `cli.py` automatically inherit its label, accent color, URL matcher, video filter, and fetcher.

## Limitations

- **Public posts only:** private profiles, friends-only posts, and closed groups are not accessible without authentication.
- **Datacenter IPs on Meta platforms:** Facebook and Threads rely on public SSR HTML responses and may enforce login walls on some cloud IP ranges. If that happens on your host, uncomment `curl-cffi>=0.7.0` in `requirements.txt` to enable Chrome TLS impersonation in `providers/facebook.py`.
