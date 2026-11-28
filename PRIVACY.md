# Privacy Policy - repost-bot

*Last updated: November 2026*

## 1. Data Processed
- **Message Content (Transient Only):** When a message in an accessible channel contains a supported social media URL, the bot reads the URL in memory to fetch public post metadata. **Discord messages, user profiles, and extracted post text are never written to disk or stored in a database.**
- **Temporary In-Memory Cache:** Extracted post metadata may be cached in volatile RAM for up to 5 minutes (`CACHE_TTL_SECONDS`) to avoid duplicate upstream requests and is automatically evicted.
- **Image Re-Uploads:** Public images from matched posts are downloaded into memory and uploaded directly as Discord message attachments inside the channel where the link was posted. No images are retained on the bot host after the reply is sent.
- **Per-User Cooldown:** The bot tracks a short-lived in-memory timestamp keyed by Discord user ID (`USER_COOLDOWN_SECONDS`) to limit link bursts. This state lives solely in RAM and clears on restart.

## 2. Third-Party Services
To render post previews, the bot sends standard public HTTP requests to the linked platform (Facebook, Threads, Bluesky) or public X metadata APIs (FxTwitter / VxTwitter). Only the shared post URL is transmitted; no Discord user identifiers or surrounding chat text are ever sent upstream.

## 3. User & Server Control
- Users can opt out per link by wrapping URLs in angle brackets (`<https://...>`).
- The message author or any moderator with `Manage Messages` can delete any bot reply immediately using the **Delete** button.
- Server administrators can restrict the bot to specific channels via channel permissions or `ALLOWED_CHANNEL_IDS`, or remove the bot at any time.
