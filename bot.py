#!/usr/bin/env python3
"""
repost-bot: Discord bot that renders public text and image posts from
Facebook, X, Threads, and Bluesky via /repost using Discord Components V2.

Video posts are excluded so the bot focuses strictly on text and image cards.
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import re
from dataclasses import replace

import discord
import httpx
from discord import app_commands, ui
from dotenv import load_dotenv

from health import HealthServer
from http_utils import CooldownTracker, TTLCache, clean_url, create_http_client
from media import DownloadedMedia, download_post_media
from models import CrawlError, PostData
from providers import fetch_post, get_provider, resolve_link

load_dotenv()

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
log = logging.getLogger("repost-bot")

# Configuration
SKIP_VIDEO_POSTS = os.getenv("SKIP_VIDEO_POSTS", "true").lower() in ("1", "true", "yes")
USER_COOLDOWN_SECONDS = max(0.0, float(os.getenv("USER_COOLDOWN_SECONDS", "3")))
CACHE_TTL_SECONDS = max(0.0, float(os.getenv("CACHE_TTL_SECONDS", "300")))
ALLOWED_CHANNEL_IDS: set[int] = {
    int(cid.strip())
    for cid in os.getenv("ALLOWED_CHANNEL_IDS", "").split(",")
    if cid.strip().isdigit()
}
_RAW_DEV_GUILD_ID = os.getenv("DEV_GUILD_ID", "").strip()
DEV_GUILD_ID = int(_RAW_DEV_GUILD_ID) if _RAW_DEV_GUILD_ID.isdigit() else 0
_RAW_HEALTH_PORT = (os.getenv("HEALTH_PORT") or os.getenv("PORT") or "").strip()
HEALTH_PORT = int(_RAW_HEALTH_PORT) if _RAW_HEALTH_PORT.isdigit() else 0

# Discord Components V2 limits: 4,000 chars total across TextDisplays, 512 chars per Link Button URL
MAX_TOTAL_TEXT_CHARS = 3900
MAX_BUTTON_URL_CHARS = 512
DELETE_CUSTOM_ID_PREFIX = "repost:delete:"

_MENTION_SANITIZE_RE = re.compile(r"@(everyone|here)", re.IGNORECASE)
_MD_LABEL_ESCAPE_RE = re.compile(r"([\[\]\\*_`~|])")

_INVALID_LINK_MESSAGES: dict[str, str] = {
    "invalid_url": "Provide a valid http:// or https:// post URL.",
    "unsupported": "Unsupported URL. Supported platforms: Facebook, X, Threads, and Bluesky.",
    "video": "Video posts are skipped. Provide a public text or image post URL.",
}

_CRAWL_ERROR_MESSAGES: dict[str, str] = {
    "video": "Video posts are skipped. Provide a public text or image post URL.",
    "login_required": "Could not fetch this post because it requires login or is not public.",
    "not_found": "Could not find that post. Check that the link is public and still exists.",
    "rate_limited": "The source platform rate-limited this request. Try again later.",
    "ssrf_blocked": "That URL is not allowed.",
    "too_large": "The source page exceeded the maximum download size.",
}


def _sanitize_text(text: str) -> str:
    """Neutralize @everyone and @here mentions inside scraped post text."""
    return _MENTION_SANITIZE_RE.sub("@\u200b\\1", text)


def _escape_md_label(text: str) -> str:
    """Escape Markdown syntax characters in untrusted author, group, or link labels."""
    flat = " ".join(text.splitlines()).strip()
    return _MD_LABEL_ESCAPE_RE.sub(r"\\\1", _sanitize_text(flat))


def _safe_md_url(url: str | None) -> str | None:
    """Ensure URL is http(s) and cannot break out of `[label](url)` Markdown syntax."""
    if not url or not url.startswith(("http://", "https://")):
        return None
    return url.replace(" ", "%20").replace(")", "%29").replace("(", "%28")


def _md_link(label: str, url: str | None) -> str:
    safe_label = _escape_md_label(label)
    safe_url = _safe_md_url(url)
    return f"[{safe_label}]({safe_url})" if safe_url else safe_label


def _truncate(text: str, max_len: int) -> str:
    if max_len <= 0:
        return ""
    if len(text) <= max_len:
        return text
    suffix = "... (read more)"
    if max_len <= len(suffix) + 4:
        return text[: max_len - 1] + "..."
    return text[: max_len - len(suffix)].rstrip() + suffix


def _format_count(n: int | None) -> str | None:
    if n is None:
        return None
    if n >= 1_000_000:
        return f"{n / 1_000_000:.1f}M".rstrip("0").rstrip(".")
    if n >= 1_000:
        return f"{n / 1_000:.1f}K".rstrip("0").rstrip(".")
    return str(n)


def _metric(n: int | None, singular: str, plural: str) -> str | None:
    formatted = _format_count(n)
    if formatted is None:
        return None
    unit = singular if n == 1 else plural
    return f"{formatted} {unit}"


def _format_stats_line(post: PostData) -> str | None:
    is_fb = post.platform == "facebook"
    parts = [
        _metric(
            post.stats.reactions,
            "reaction" if is_fb else "like",
            "reactions" if is_fb else "likes",
        ),
        _metric(
            post.stats.comments,
            "comment" if is_fb else "reply",
            "comments" if is_fb else "replies",
        ),
        _metric(
            post.stats.shares,
            "share" if is_fb else "repost",
            "shares" if is_fb else "reposts",
        ),
        _metric(post.stats.views, "view", "views"),
    ]
    present = [p for p in parts if p is not None]
    return " · ".join(present) if present else None


def _build_header_text(post: PostData) -> str:
    provider = get_provider(post.platform)
    label = provider.label if provider else post.platform.title()

    author_md = _md_link(post.author_name or "Unknown author", post.author_url)
    extra = ""
    if post.author_handle:
        clean_handle = post.author_handle.replace("`", "").strip()
        extra = f" `{clean_handle}`"
    elif post.group_name:
        extra = f" in {_md_link(post.group_name, post.group_url)}"

    title_line = f"### {author_md}{extra}"

    meta_parts = [label]
    if post.created_at_unix:
        meta_parts.append(f"<t:{post.created_at_unix}:f>")
    meta_line = f"-# {' · '.join(meta_parts)}"
    return f"{title_line}\n{meta_line}"


def _quote_block(text: str) -> str:
    return "\n".join(f"> {line}" if line.strip() else ">" for line in text.splitlines())


def _pick_button_url(post: PostData) -> str | None:
    """Return a clean http(s) URL within Discord's 512-char Link Button limit."""
    for candidate in (post.permalink_url, post.final_url, post.source_url):
        if not candidate or not candidate.startswith(("http://", "https://")):
            continue
        cleaned = clean_url(candidate)
        if len(cleaned) <= MAX_BUTTON_URL_CHARS:
            return cleaned
    return None


def build_post_view(
    post: PostData,
    *,
    requester_id: int,
    downloaded_images: list[DownloadedMedia],
    downloaded_avatar: DownloadedMedia | None,
    spoiler: bool = False,
) -> tuple[ui.LayoutView, list[discord.File]]:
    """Build a Discord Components V2 LayoutView and attachment files for a post."""
    provider = get_provider(post.platform)
    accent = provider.color if provider else 0x5865F2

    view = ui.LayoutView(timeout=None)
    container = ui.Container(accent_colour=accent, spoiler=spoiler)
    files: list[discord.File] = []

    header_text = _truncate(_build_header_text(post), 500)

    total_count = post.total_media_count or len(post.images)
    more_note = (
        f"-# Showing {len(downloaded_images)} of {total_count} images. "
        "Open the original post to view all."
        if downloaded_images and total_count > len(downloaded_images)
        else None
    )
    stats_line = _format_stats_line(post)
    stats_block = f"-# {stats_line}" if stats_line else None

    ext_block: str | None = None
    if post.external_link:
        title = _truncate(post.external_link.title or post.external_link.url, 180)
        ext_block = f"**{_md_link(title, post.external_link.url)}**"
        if post.external_link.source:
            ext_block += f"\n-# {_escape_md_label(post.external_link.source)}"

    fixed_overhead = (
        len(header_text)
        + (len(more_note) if more_note else 0)
        + (len(stats_block) if stats_block else 0)
        + (len(ext_block) if ext_block else 0)
    )
    remaining = max(0, MAX_TOTAL_TEXT_CHARS - fixed_overhead)

    # 1) Header with optional author avatar thumbnail
    avatar_media: str | discord.File | None = None
    if downloaded_avatar is not None:
        avatar_file = discord.File(
            io.BytesIO(downloaded_avatar.data),
            filename=downloaded_avatar.filename,
        )
        files.append(avatar_file)
        avatar_media = avatar_file
    elif post.author_avatar and post.author_avatar.startswith(("http://", "https://")):
        avatar_media = post.author_avatar

    if avatar_media is not None:
        container.add_item(
            ui.Section(
                ui.TextDisplay(header_text),
                accessory=ui.Thumbnail(media=avatar_media),
            )
        )
    else:
        container.add_item(ui.TextDisplay(header_text))

    has_quote = bool(post.shared_post and (post.shared_post.text or post.shared_post.author_name))
    quote_reserve = min(900, remaining // 3) if has_quote else 0

    # 2) Post body text
    if post.text and remaining > 20:
        body_budget = max(0, remaining - quote_reserve)
        body_text = _truncate(_sanitize_text(post.text), body_budget)
        if body_text:
            remaining -= len(body_text)
            container.add_item(ui.TextDisplay(body_text))

    # 3) External link card
    if ext_block:
        container.add_item(ui.TextDisplay(ext_block))

    # 4) Quoted or reposted content
    if has_quote and post.shared_post and remaining > 40:
        sp = post.shared_post
        sp_author = _escape_md_label(sp.author_name or "Original post")
        if sp.author_handle:
            sp_author = f"{sp_author} ({sp.author_handle.replace('`', '')})"
        sp_header = f"-# Reposted from **{sp_author}**"
        if sp.created_at_unix:
            sp_header += f" · <t:{sp.created_at_unix}:R>"

        if sp.text and remaining > len(sp_header) + 20:
            raw_quote_budget = max(40, remaining - len(sp_header) - 20)
            sp_body = _truncate(_sanitize_text(sp.text), raw_quote_budget)
            quoted = _quote_block(sp_body)
            quote_block = _truncate(f"{sp_header}\n{quoted}", remaining)
        else:
            quote_block = _truncate(sp_header, remaining)

        remaining -= len(quote_block)
        container.add_item(ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small))
        container.add_item(ui.TextDisplay(quote_block))

    # 5) Image gallery (up to 10 images uploaded as Discord attachments)
    if downloaded_images:
        gallery = ui.MediaGallery()
        for img in downloaded_images[:10]:
            alt = img.alt[:256] if img.alt else None
            dfile = discord.File(
                io.BytesIO(img.data),
                filename=img.filename,
                description=alt,
            )
            files.append(dfile)
            gallery.add_item(media=dfile, description=alt, spoiler=spoiler)
        container.add_item(gallery)

        if more_note:
            container.add_item(ui.TextDisplay(more_note))

    # 6) Engagement footer and actions
    if stats_block:
        container.add_item(ui.Separator(visible=True, spacing=discord.SeparatorSpacing.small))
        container.add_item(ui.TextDisplay(stats_block))

    buttons: list[ui.Button] = []
    btn_url = _pick_button_url(post)
    if btn_url:
        buttons.append(
            ui.Button(
                label="View original",
                style=discord.ButtonStyle.link,
                url=btn_url,
            )
        )
    buttons.append(
        ui.Button(
            label="Delete",
            style=discord.ButtonStyle.secondary,
            custom_id=f"{DELETE_CUSTOM_ID_PREFIX}{requester_id}",
        )
    )
    container.add_item(ui.ActionRow(*buttons))

    view.add_item(container)
    return view, files


def _select_images_for_post(post: PostData) -> list:
    if post.images:
        return post.images
    if post.shared_post and post.shared_post.images:
        return post.shared_post.images
    return []


def _should_skip_post(post: PostData) -> bool:
    if SKIP_VIDEO_POSTS and post.has_video:
        return True
    if not post.text and not post.images and not post.shared_post and not post.external_link:
        return True
    return False


async def _send_error_after_defer(interaction: discord.Interaction, message: str) -> None:
    """Remove the public thinking placeholder and notify the caller ephemerally."""
    try:
        await interaction.delete_original_response()
    except discord.HTTPException:
        pass
    try:
        await interaction.followup.send(
            message,
            ephemeral=True,
            allowed_mentions=discord.AllowedMentions.none(),
        )
    except discord.HTTPException as exc:
        log.warning("Could not send error followup: %s", exc)


class RepostBot(discord.Client):
    def __init__(self) -> None:
        super().__init__(intents=discord.Intents.default())
        self.tree = app_commands.CommandTree(self)
        self._http_client: httpx.AsyncClient | None = None
        self._health_server: HealthServer | None = None
        self._fetch_semaphore = asyncio.Semaphore(4)
        self._cache: TTLCache[PostData] | None = (
            TTLCache(max_items=128, ttl_seconds=CACHE_TTL_SECONDS)
            if CACHE_TTL_SECONDS > 0
            else None
        )
        self._cooldown = CooldownTracker(cooldown_seconds=USER_COOLDOWN_SECONDS)
        self._tasks: set[asyncio.Task[object]] = set()
        self._register_commands()

    def _register_commands(self) -> None:
        @self.tree.command(
            name="repost",
            description="Render a public Facebook, X, Threads, or Bluesky post in chat.",
        )
        @app_commands.describe(
            url="Public post URL from Facebook, X, Threads, or Bluesky",
            spoiler="Hide the rendered card and images behind a spoiler",
        )
        async def repost_command(
            interaction: discord.Interaction,
            url: str,
            spoiler: bool = False,
        ) -> None:
            await self._handle_repost(interaction, url, spoiler=spoiler)

        self.tree.on_error = self._on_tree_error

    async def _on_tree_error(
        self, interaction: discord.Interaction, error: app_commands.AppCommandError
    ) -> None:
        log.exception("Unhandled slash command error: %s", error)
        msg = "Could not complete that command. Try again later."
        try:
            if interaction.response.is_done():
                await _send_error_after_defer(interaction, msg)
            else:
                await interaction.response.send_message(msg, ephemeral=True)
        except discord.HTTPException:
            pass

    async def setup_hook(self) -> None:
        self._http_client = create_http_client()
        if HEALTH_PORT > 0:
            self._health_server = HealthServer(self, port=HEALTH_PORT)
            await self._health_server.start()

        if DEV_GUILD_ID:
            guild = discord.Object(id=DEV_GUILD_ID)
            self.tree.copy_global_to(guild=guild)
            synced = await self.tree.sync(guild=guild)
            log.info("Synced %d slash command(s) to dev guild %d", len(synced), DEV_GUILD_ID)
        else:
            synced = await self.tree.sync()
            log.info("Synced %d global slash command(s)", len(synced))

    async def close(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
        if self._health_server is not None:
            await self._health_server.stop()
            self._health_server = None
        if self._http_client is not None:
            await self._http_client.aclose()
            self._http_client = None
        await super().close()

    async def on_ready(self) -> None:
        assert self.user is not None
        log.info(
            "Logged in as %s (ID: %s) | guilds=%d | skip_videos=%s",
            self.user,
            self.user.id,
            len(self.guilds),
            SKIP_VIDEO_POSTS,
        )

    async def on_interaction(self, interaction: discord.Interaction) -> None:
        """Handle persistent Delete button clicks across bot restarts."""
        if interaction.type != discord.InteractionType.component:
            return
        data = interaction.data or {}
        custom_id = data.get("custom_id")
        if not isinstance(custom_id, str) or not custom_id.startswith(DELETE_CUSTOM_ID_PREFIX):
            return

        owner_raw = custom_id[len(DELETE_CUSTOM_ID_PREFIX) :]
        owner_id = int(owner_raw) if owner_raw.isdigit() else 0

        is_owner = interaction.user.id == owner_id
        can_manage = bool(interaction.permissions and interaction.permissions.manage_messages)
        if not (is_owner or can_manage):
            await interaction.response.send_message(
                "Only the user who ran /repost or a moderator with Manage Messages can delete this post.",
                ephemeral=True,
            )
            return

        await interaction.response.defer()
        if interaction.message is not None:
            try:
                await interaction.message.delete()
            except discord.NotFound:
                pass
            except discord.HTTPException as exc:
                log.warning("Could not delete message: %s", exc)

    def _is_channel_allowed(self, interaction: discord.Interaction) -> bool:
        if not ALLOWED_CHANNEL_IDS:
            return True
        channel_id = interaction.channel_id
        parent_id = getattr(interaction.channel, "parent_id", None)
        return channel_id in ALLOWED_CHANNEL_IDS or parent_id in ALLOWED_CHANNEL_IDS

    async def _handle_repost(
        self,
        interaction: discord.Interaction,
        raw_url: str,
        *,
        spoiler: bool = False,
    ) -> None:
        if not self._is_channel_allowed(interaction):
            await interaction.response.send_message(
                "This command is not enabled in this channel.",
                ephemeral=True,
            )
            return

        link, error_reason = resolve_link(
            raw_url,
            spoiler=spoiler,
            skip_video=SKIP_VIDEO_POSTS,
        )
        if link is None:
            await interaction.response.send_message(
                _INVALID_LINK_MESSAGES.get(
                    error_reason or "",
                    "Provide a valid public post URL.",
                ),
                ephemeral=True,
            )
            return

        if not self._cooldown.allow(interaction.user.id):
            await interaction.response.send_message(
                "Wait a few seconds before running /repost again.",
                ephemeral=True,
            )
            return

        if self._http_client is None:
            await interaction.response.send_message(
                "The bot is still starting up. Try again in a moment.",
                ephemeral=True,
            )
            return

        await interaction.response.defer()

        current_task = asyncio.current_task()
        if current_task is not None:
            self._tasks.add(current_task)

        try:
            async with self._fetch_semaphore:
                try:
                    post = await fetch_post(link, self._http_client, cache=self._cache)
                except CrawlError as exc:
                    log.info("Failed /repost %s [%s]: %s", link.url, exc.reason, exc)
                    await _send_error_after_defer(
                        interaction,
                        _CRAWL_ERROR_MESSAGES.get(
                            exc.reason,
                            "Could not fetch this post. Check that the link is public and try again.",
                        ),
                    )
                    return
                except asyncio.CancelledError:
                    raise
                except Exception:
                    log.exception("Unexpected error fetching %s", link.url)
                    await _send_error_after_defer(
                        interaction,
                        "Could not render this post due to an unexpected error.",
                    )
                    return

            if _should_skip_post(post):
                log.info(
                    "Skipping /repost %s (has_video=%s, images=%d)",
                    link.url,
                    post.has_video,
                    len(post.images),
                )
                reason_msg = (
                    "Video posts are skipped. Provide a public text or image post URL."
                    if SKIP_VIDEO_POSTS and post.has_video
                    else "No text or image content could be extracted from that post."
                )
                await _send_error_after_defer(interaction, reason_msg)
                return

            images_to_fetch = _select_images_for_post(post)
            effective_total = post.total_media_count
            if not post.images and images_to_fetch and post.shared_post:
                effective_total = post.shared_post.total_media_count

            dl_images, dl_avatar = await download_post_media(
                images_to_fetch,
                client=self._http_client,
                avatar_url=post.author_avatar,
            )

            render_post = (
                replace(post, total_media_count=effective_total)
                if effective_total != post.total_media_count
                else post
            )

            view, files = build_post_view(
                render_post,
                requester_id=interaction.user.id,
                downloaded_images=dl_images,
                downloaded_avatar=dl_avatar,
                spoiler=link.spoiler,
            )

            try:
                await interaction.followup.send(
                    view=view,
                    files=files,
                    allowed_mentions=discord.AllowedMentions.none(),
                )
            except discord.HTTPException as exc:
                log.error("Failed sending /repost card for %s: %s", link.url, exc)
                await _send_error_after_defer(
                    interaction,
                    "Discord rejected the rendered post. Try opening the original link directly.",
                )
        finally:
            if current_task is not None:
                self._tasks.discard(current_task)


def main() -> None:
    token = os.getenv("DISCORD_TOKEN", "").strip()
    if not token:
        raise SystemExit(
            "Missing DISCORD_TOKEN. Copy .env.example to .env and set your bot token."
        )
    bot = RepostBot()
    bot.run(token, log_handler=None)


if __name__ == "__main__":
    main()
