"""Async extractor for Bluesky (bsky.app) posts via the official public AT Protocol API."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote, urlparse

import httpx

from http_utils import clean_url, safe_get
from models import CrawlError, ExternalLink, MediaImage, PostData, PostStats
from providers.base import PlatformProvider

BSKY_HOSTS = {"bsky.app", "www.bsky.app"}
_POST_RE = re.compile(r"^/profile/(?P<actor>[^/]+)/post/(?P<rkey>[A-Za-z0-9]+)", re.IGNORECASE)

API_HEADERS = {
    "User-Agent": "repost-bot/1.0 (+https://github.com/repost-bot)",
    "Accept": "application/json",
}


def can_handle_bluesky(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.netloc.lower() not in BSKY_HOSTS:
        return False
    return _POST_RE.match(parsed.path) is not None


def _parse_iso_unix(iso_str: str | None) -> tuple[int | None, str | None]:
    if not isinstance(iso_str, str) or not iso_str:
        return None, None
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp()), dt.astimezone().isoformat()
    except ValueError:
        return None, None


def _extract_embed(
    embed: dict[str, Any] | None, source_url: str, depth: int = 0
) -> tuple[list[MediaImage], bool, ExternalLink | None, PostData | None]:
    images: list[MediaImage] = []
    has_video = False
    ext_link: ExternalLink | None = None
    shared_post: PostData | None = None

    if not isinstance(embed, dict):
        return images, has_video, ext_link, shared_post

    etype = embed.get("$type") or ""

    if etype == "app.bsky.embed.images#view":
        for img in embed.get("images") or []:
            if isinstance(img, dict) and isinstance(img.get("fullsize"), str):
                aspect = img.get("aspectRatio") or {}
                images.append(
                    MediaImage(
                        url=img["fullsize"],
                        width=aspect.get("width") if isinstance(aspect.get("width"), int) else None,
                        height=aspect.get("height") if isinstance(aspect.get("height"), int) else None,
                        alt=img.get("alt") if isinstance(img.get("alt"), str) else None,
                    )
                )
    elif etype == "app.bsky.embed.video#view":
        has_video = True
    elif etype == "app.bsky.embed.external#view":
        ext = embed.get("external") or {}
        if isinstance(ext.get("uri"), str) and ext["uri"].startswith("http"):
            ext_link = ExternalLink(
                url=clean_url(ext["uri"]),
                title=ext.get("title") if isinstance(ext.get("title"), str) else None,
            )
            thumb = ext.get("thumb")
            if isinstance(thumb, str) and thumb.startswith("http"):
                images.append(MediaImage(url=thumb))
    elif etype == "app.bsky.embed.record#view" and depth == 0:
        rec = embed.get("record") or {}
        if rec.get("$type") == "app.bsky.embed.record#viewRecord":
            shared_post = _parse_view_record(rec, source_url)
    elif etype == "app.bsky.embed.recordWithMedia#view":
        m_imgs, m_vid, m_ext, _ = _extract_embed(embed.get("media"), source_url, depth=depth)
        images.extend(m_imgs)
        has_video = has_video or m_vid
        ext_link = m_ext
        if depth == 0:
            rec = (embed.get("record") or {}).get("record") or {}
            if rec.get("$type") == "app.bsky.embed.record#viewRecord":
                shared_post = _parse_view_record(rec, source_url)

    return images, has_video, ext_link, shared_post


def _parse_view_record(rec: dict[str, Any], source_url: str) -> PostData:
    author = rec.get("author") or {}
    handle = author.get("handle")
    val = rec.get("value") or {}
    unix_ts, iso_ts = _parse_iso_unix(val.get("createdAt") or rec.get("indexedAt"))

    imgs: list[MediaImage] = []
    has_video = False
    for emb in rec.get("embeds") or []:
        e_imgs, e_vid, _, _ = _extract_embed(emb, source_url, depth=1)
        imgs.extend(e_imgs)
        has_video = has_video or e_vid

    return PostData(
        platform="bluesky",
        source_url=source_url,
        final_url=source_url,
        author_name=author.get("displayName") or handle,
        author_handle=f"@{handle}" if handle else None,
        author_url=f"https://bsky.app/profile/{handle}" if handle else None,
        author_avatar=author.get("avatar") if isinstance(author.get("avatar"), str) else None,
        created_at_unix=unix_ts,
        created_at_iso=iso_ts,
        text=(val.get("text") or "").strip() or None,
        images=imgs,
        total_media_count=len(imgs) if imgs else None,
        has_video=has_video,
        extractor="bsky_public_api",
    )


async def crawl_bluesky_post(url: str, client: httpx.AsyncClient) -> PostData:
    parsed = urlparse(url)
    m = _POST_RE.match(parsed.path)
    if not m:
        raise CrawlError(f"Not a valid Bluesky post URL: {url}", reason="parse_failed")

    actor, rkey = m.group("actor"), m.group("rkey")
    at_uri = f"at://{actor}/app.bsky.feed.post/{rkey}"
    api_url = (
        "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread"
        f"?uri={quote(at_uri, safe='')}&depth=0&parentHeight=0"
    )
    resp = await safe_get(client, api_url, headers=API_HEADERS, max_bytes=2_000_000)
    if resp.status_code == 404 or resp.status_code == 400:
        raise CrawlError("Bluesky post not found or unavailable.", reason="not_found")
    if resp.status_code != 200:
        raise CrawlError(f"Bluesky API returned HTTP {resp.status_code}", reason="http_error")

    payload = resp.json()
    post = (payload.get("thread") or {}).get("post")
    if not isinstance(post, dict):
        raise CrawlError("Bluesky thread payload missing post node.", reason="parse_failed")

    author = post.get("author") or {}
    handle = author.get("handle") or actor
    record = post.get("record") or {}
    unix_ts, iso_ts = _parse_iso_unix(record.get("createdAt") or post.get("indexedAt"))

    images, has_video, ext_link, shared_post = _extract_embed(post.get("embed"), source_url=url)
    permalink = f"https://bsky.app/profile/{handle}/post/{rkey}"

    reposts = post.get("repostCount") if isinstance(post.get("repostCount"), int) else None
    quotes = post.get("quoteCount") if isinstance(post.get("quoteCount"), int) else None
    shares = (reposts or 0) + (quotes or 0) if (reposts is not None or quotes is not None) else None

    return PostData(
        platform="bluesky",
        source_url=url,
        final_url=permalink,
        permalink_url=permalink,
        post_id=rkey,
        author_name=author.get("displayName") or handle,
        author_handle=f"@{handle}" if handle else None,
        author_url=f"https://bsky.app/profile/{handle}",
        author_avatar=author.get("avatar") if isinstance(author.get("avatar"), str) else None,
        created_at_unix=unix_ts,
        created_at_iso=iso_ts,
        text=(record.get("text") or "").strip() or None,
        images=images,
        total_media_count=len(images) if images else None,
        has_video=has_video,
        external_link=ext_link,
        shared_post=shared_post,
        stats=PostStats(
            reactions=post.get("likeCount") if isinstance(post.get("likeCount"), int) else None,
            comments=post.get("replyCount") if isinstance(post.get("replyCount"), int) else None,
            shares=shares,
        ),
        extractor="bsky_public_api",
    )


PROVIDER = PlatformProvider(
    name="bluesky",
    label="Bluesky",
    color=0x0085FF,
    can_handle=can_handle_bluesky,
    is_video_url=lambda _url: False,
    fetch=crawl_bluesky_post,
)
