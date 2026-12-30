# Privacy Policy - repost-bot

*Last updated: December 2026*

## 1. Data Processed
- **Interaction Input Only (Transient):** `repost-bot` runs on Cloudflare Workers using Discord's HTTP Interactions Endpoint (no Gateway WebSocket and no `MESSAGE CONTENT INTENT`). It only receives explicit `/repost` inputs, `/supported` calls, `Repost` Message Context Menu targets, and `Delete` button clicks. **Command inputs, user profiles, and extracted post text are never written to a database or persistent disk storage.**
- **Temporary In-Memory Isolate Cache:** Extracted post metadata may be cached transiently in volatile Worker isolate memory for up to 2 minutes to reduce duplicate upstream requests and is automatically evicted.
- **Media Delivery (Attachments & Signed Stream Proxy):** Images and videos within Discord's upload limit (`<= 18 MiB` total) are downloaded transiently in memory and uploaded directly as Discord message attachments. Oversized 1080p videos and overflow media are streamed zero-copy through an HMAC-SHA256 signed Worker proxy (`/m/*`) with expiring URLs (24h default) without storing media files on Worker storage.

## 2. Third-Party Services
To render post previews, the Worker sends standard public HTTP requests to the linked platform or public metadata APIs across the 11 supported platforms (X/Twitter via FxTwitter/VxTwitter, TikTok via TikWM/SSR, Instagram, Facebook, Threads, Reddit/rxddit, Bluesky ATProto, Pixiv/Phixiv, Twitch Clips GQL, Tumblr, and YouTube oEmbed or an optional user-hosted Cobalt instance). No Discord user IDs or unrelated chat messages are sent upstream.

## 3. User & Server Control
- Supports both Guild Install and User Install (works in servers and DMs on explicit command/context-menu invocation).
- The user who invoked the repost or any moderator with `Manage Messages` can delete the rendered card immediately using the **Delete** button.
- Server administrators can restrict guild channels via Discord permissions or `ALLOWED_CHANNEL_IDS`, or remove the app at any time.
