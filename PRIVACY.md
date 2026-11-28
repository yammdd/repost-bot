# Privacy Policy - repost-bot

*Last updated: November 2026*

## 1. Data Processed
- **Slash Command Input (Transient Only):** `repost-bot` does not read general channel messages and does not request `MESSAGE CONTENT INTENT`. It only receives the URL and optional `spoiler` flag explicitly submitted to `/repost`. **Command inputs, user profiles, and extracted post text are never written to disk or stored in a database.**
- **Temporary In-Memory Cache:** Extracted post metadata may be cached in volatile RAM for up to 5 minutes (`CACHE_TTL_SECONDS`) to avoid duplicate upstream requests and is automatically evicted.
- **Image Re-Uploads:** Public images from requested posts are downloaded into memory and uploaded directly as Discord message attachments inside the channel where `/repost` was run. No images are retained on the bot host after the response is sent.
- **Per-User Cooldown:** The bot tracks a short-lived in-memory timestamp keyed by Discord user ID (`USER_COOLDOWN_SECONDS`) to limit command bursts. This state lives solely in RAM and clears on restart.

## 2. Third-Party Services
To render post previews, the bot sends standard public HTTP requests to the linked platform (Facebook, Threads, Bluesky) or public X metadata APIs (FxTwitter / VxTwitter). Only the submitted post URL is transmitted; no Discord user identifiers or chat messages are ever sent upstream.

## 3. User & Server Control
- Posts are rendered strictly on demand via `/repost`; ordinary messages containing links are never processed.
- The user who ran `/repost` or any moderator with `Manage Messages` can delete any rendered card immediately using the **Delete** button.
- Server administrators can restrict `/repost` via Discord command integrations, channel permissions, or `ALLOWED_CHANNEL_IDS`, or remove the bot at any time.
