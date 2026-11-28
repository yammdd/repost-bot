#!/usr/bin/env python3
"""
repost-bot: Discord bot that renders public text and image posts from
Facebook, X, Threads, and Bluesky using Discord Components V2.

Video posts are excluded so the bot focuses strictly on text and image cards.
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import re
from dataclasses import replace
from typing import Iterable

import discord
import httpx
from discord import ui
from dotenv import load_dotenv

from health import HealthServer
from http_utils import CooldownTracker, TTLCache, clean_url, create_http_client
from media import DownloadedMedia, download_post_media
from models import CrawlError, PostData
from providers import (
    MatchedLink,
    extract_supported_links,
    fetch_post,
    get_provider,
)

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
SUPPRESS_ORIGINAL_EMBED = os.getenv("SUPPRESS_ORIGINAL_EMBED", "true").lower() in (
    "1",
    "true",
    "yes",
)
MAX_LINKS_PER_MESSAGE = max(1, min(5, int(os.getenv("MAX_LINKS_PER_MESSAGE", "3"))))
USER_COOLDOWN_SECONDS = max(0.0, float(os.getenv("USER_COOLDOWN_SECONDS", "3")))
CACHE_TTL_SECONDS = max(0.0, float(os.getenv("CACHE_TTL_SECONDS", "300")))
ALLOWED_CHANNEL_IDS: set[int] = {
    int(cid.strip())
    for cid in os.getenv("ALLOWED_CHANNEL_IDS", "").split(",")
    if cid.strip().isdigit()
}
_RAW_HEALTH_PORT = (os.getenv("HEALTH_PORT") or os.getenv("PORT") or "").strip()
HEALTH_PORT = int(_RAW_HEALTH_PORT) if _RAW_HEALTH_PORT.isdigit() else 0

# Discord Components V2 limits: 4,000 chars total across TextDisplays, 512 chars per Link Button URL
MAX_TOTAL_TEXT_CHARS = 3900
MAX_BUTTON_URL_CHARS = 512
DELETE_CUSTOM_ID_PREFIX = "repost:delete:"

_MENTION_SANITIZE_RE = re.compile(r"@(everyone|here)", re.IGNORECASE)
_MD_LABEL_ESCAPE_RE = re.compile(r"([\[\]\\*_`~|])")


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


class RepostBot(discord.Client):
    def __init__(self) -> None:
        intents = discord.Intents.default()
        intents.message_content = True
        super().__init__(intents=intents)
        self._http_client: httpx.AsyncClient | None = None
        self._health_server: HealthServer | None = None
        self._fetch_semaphore = asyncio.Semaphore(4)
        self._cache: TTLCache[PostData] | None = (
            TTLCache(max_items=128, ttl_seconds=CACHE_TTL_SECONDS)
            if CACHE_TTL_SECONDS > 0
            else None
        )
        self._cooldown = CooldownTracker(cooldown_seconds=USER_COOLDOWN_SECONDS)
        self._tasks: set[asyncio.Task[None]] = set()

    async def setup_hook(self) -> None:
        self._http_client = create_http_client()
        if HEALTH_PORT > 0:
            self._health_server = HealthServer(self, port=HEALTH_PORT)
            await self._health_server.start()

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
            "Logged in as %s (ID: %s) | guilds=%d | skip_videos=%s | suppress_embed=%s",
            self.user,
            self.user.id,
            len(self.guilds),
            SKIP_VIDEO_POSTS,
            SUPPRESS_ORIGINAL_EMBED,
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
                "Only the message author or a moderator with Manage Messages can delete this post.",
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

    async def on_message(self, message: discord.Message) -> None:
        if message.author.bot or message.webhook_id is not None or not message.content:
            return

        if ALLOWED_CHANNEL_IDS and message.channel.id not in ALLOWED_CHANNEL_IDS:
            return

        links = extract_supported_links(message.content, max_links=MAX_LINKS_PER_MESSAGE)
        if not links:
            return

        if not self._cooldown.allow(message.author.id):
            log.debug("Cooldown active for user %s", message.author.id)
            return

        task = asyncio.create_task(self._process_message_links(message, links))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _process_message_links(
        self, message: discord.Message, links: Iterable[MatchedLink]
    ) -> None:
        if self._http_client is None:
            return

        sent_any = False

        async with message.channel.typing():
            for link in links:
                async with self._fetch_semaphore:
                    try:
                        post = await fetch_post(link, self._http_client, cache=self._cache)
                    except CrawlError as exc:
                        log.info("Skipped %s [%s]: %s", link.url, exc.reason, exc)
                        continue
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        log.exception("Unexpected error fetching %s", link.url)
                        continue

                if _should_skip_post(post):
                    log.info(
                        "Skipping %s (has_video=%s, images=%d)",
                        link.url,
                        post.has_video,
                        len(post.images),
                    )
                    continue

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
                    requester_id=message.author.id,
                    downloaded_images=dl_images,
                    downloaded_avatar=dl_avatar,
                    spoiler=link.spoiler,
                )

                try:
                    await message.reply(
                        view=view,
                        files=files,
                        mention_author=False,
                        allowed_mentions=discord.AllowedMentions.none(),
                    )
                    sent_any = True
                except discord.NotFound:
                    return
                except discord.HTTPException as exc:
                    log.error("Failed sending reply for %s: %s", link.url, exc)

        if sent_any and SUPPRESS_ORIGINAL_EMBED:
            try:
                await message.edit(suppress=True)
            except (discord.Forbidden, discord.NotFound, discord.HTTPException):
                pass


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
