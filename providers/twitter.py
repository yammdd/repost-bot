"""Async extractor for X.com / Twitter posts via FxTwitter API (with VxTwitter fallback)."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

from http_utils import clean_url, safe_get
from models import CrawlError, MediaImage, PostData, PostStats
from providers.base import PlatformProvider

TWITTER_HOSTS = {
    "x.com",
    "www.x.com",
    "mobile.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
}

_STATUS_RE = re.compile(
    r"^/(?P<user>[A-Za-z0-9_]+)/status(?:es)?/(?P<id>\d+)",
    re.IGNORECASE,
)

API_HEADERS = {
    "User-Agent": "repost-bot/1.0 (+https://github.com/repost-bot)",
    "Accept": "application/json",
}


def can_handle_twitter(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.netloc.lower() not in TWITTER_HOSTS:
        return False
    return _STATUS_RE.match(parsed.path) is not None


def _parse_status_parts(url: str) -> tuple[str, str]:
    parsed = urlparse(url)
    m = _STATUS_RE.match(parsed.path)
    if not m:
        raise CrawlError(f"Not a valid X/Twitter status URL: {url}", reason="parse_failed")
    return m.group("user"), m.group("id")


def _parse_fxtwitter_tweet(
    tweet: dict[str, Any], source_url: str, depth: int = 0
) -> PostData:
    author = tweet.get("author") or {}
    handle = author.get("screen_name")
    author_url = author.get("url") or (f"https://x.com/{handle}" if handle else None)
    avatar = author.get("avatar_url")
    if isinstance(avatar, str):
        avatar = avatar.replace("_normal.", "_400x400.")

    created_unix = tweet.get("created_timestamp")
    created_iso = (
        datetime.fromtimestamp(created_unix, tz=timezone.utc).astimezone().isoformat()
        if isinstance(created_unix, int)
        else None
    )

    text = tweet.get("text") or ""
    article = tweet.get("article")
    if isinstance(article, dict):
        art_title = article.get("title") or ""
        art_preview = article.get("preview_text") or ""
        if art_title:
            text = (
                f"**{art_title}**\n{art_preview}".strip()
                if not text
                else f"**{art_title}**\n\n{text}"
            )

    media = tweet.get("media") or {}
    photos = media.get("photos") or []
    videos = media.get("videos") or []

    images: list[MediaImage] = []
    for p in photos:
        if isinstance(p, dict) and isinstance(p.get("url"), str):
            images.append(
                MediaImage(
                    url=p["url"],
                    width=p.get("width") if isinstance(p.get("width"), int) else None,
                    height=p.get("height") if isinstance(p.get("height"), int) else None,
                    alt=p.get("altText") if isinstance(p.get("altText"), str) else None,
                )
            )

    if not images and isinstance(article, dict):
        cover_url = (
            (article.get("cover_media") or {}).get("media_info", {}).get("original_img_url")
        )
        if isinstance(cover_url, str) and cover_url.startswith("http"):
            images.append(MediaImage(url=cover_url))

    shared_post: PostData | None = None
    if depth == 0 and isinstance(tweet.get("quote"), dict):
        shared_post = _parse_fxtwitter_tweet(tweet["quote"], source_url, depth=1)

    permalink = tweet.get("url") or source_url
    if isinstance(permalink, str):
        permalink = clean_url(permalink.replace("https://twitter.com/", "https://x.com/"))

    return PostData(
        platform="twitter",
        source_url=source_url,
        final_url=permalink,
        permalink_url=permalink,
        post_id=str(tweet["id"]) if tweet.get("id") else None,
        author_name=author.get("name"),
        author_handle=f"@{handle}" if handle else None,
        author_url=author_url,
        author_avatar=avatar if isinstance(avatar, str) else None,
        created_at_unix=created_unix if isinstance(created_unix, int) else None,
        created_at_iso=created_iso,
        text=text.strip() or None,
        images=images,
        total_media_count=len(images) if images else None,
        has_video=bool(videos),
        shared_post=shared_post,
        stats=PostStats(
            reactions=tweet.get("likes") if isinstance(tweet.get("likes"), int) else None,
            comments=tweet.get("replies") if isinstance(tweet.get("replies"), int) else None,
            shares=tweet.get("retweets") if isinstance(tweet.get("retweets"), int) else None,
            views=tweet.get("views") if isinstance(tweet.get("views"), int) else None,
        ),
        extractor="fxtwitter_api",
    )


def _parse_vxtwitter_tweet(
    data: dict[str, Any], source_url: str, depth: int = 0
) -> PostData:
    handle = data.get("user_screen_name")
    author_url = f"https://x.com/{handle}" if handle else None
    avatar = data.get("user_profile_image_url")
    if isinstance(avatar, str):
        avatar = avatar.replace("_normal.", "_400x400.")

    created_unix = data.get("date_epoch")
    created_iso = (
        datetime.fromtimestamp(created_unix, tz=timezone.utc).astimezone().isoformat()
        if isinstance(created_unix, int)
        else None
    )

    images: list[MediaImage] = []
    has_video = False
    for m in data.get("media_extended") or []:
        if not isinstance(m, dict):
            continue
        mtype = (m.get("type") or "").lower()
        if mtype in ("video", "gif"):
            has_video = True
        elif mtype == "image" and isinstance(m.get("url"), str):
            size = m.get("size") or {}
            images.append(
                MediaImage(
                    url=m["url"],
                    width=size.get("width") if isinstance(size.get("width"), int) else None,
                    height=size.get("height") if isinstance(size.get("height"), int) else None,
                    alt=m.get("altText") if isinstance(m.get("altText"), str) else None,
                )
            )

    shared_post: PostData | None = None
    if depth == 0 and isinstance(data.get("qrt"), dict):
        shared_post = _parse_vxtwitter_tweet(data["qrt"], source_url, depth=1)

    permalink = data.get("tweetURL") or source_url
    if isinstance(permalink, str):
        permalink = clean_url(permalink.replace("https://twitter.com/", "https://x.com/"))

    return PostData(
        platform="twitter",
        source_url=source_url,
        final_url=permalink,
        permalink_url=permalink,
        post_id=str(data["tweetID"]) if data.get("tweetID") else None,
        author_name=data.get("user_name"),
        author_handle=f"@{handle}" if handle else None,
        author_url=author_url,
        author_avatar=avatar if isinstance(avatar, str) else None,
        created_at_unix=created_unix if isinstance(created_unix, int) else None,
        created_at_iso=created_iso,
        text=(data.get("text") or "").strip() or None,
        images=images,
        total_media_count=len(images) if images else None,
        has_video=has_video,
        shared_post=shared_post,
        stats=PostStats(
            reactions=data.get("likes") if isinstance(data.get("likes"), int) else None,
            comments=data.get("replies") if isinstance(data.get("replies"), int) else None,
            shares=data.get("retweets") if isinstance(data.get("retweets"), int) else None,
        ),
        extractor="vxtwitter_api",
    )


async def crawl_twitter_post(url: str, client: httpx.AsyncClient) -> PostData:
    """Fetch X.com / Twitter post via FxTwitter JSON API, falling back to VxTwitter."""
    user, tweet_id = _parse_status_parts(url)

    try:
        resp = await safe_get(
            client,
            f"https://api.fxtwitter.com/{user}/status/{tweet_id}",
            headers=API_HEADERS,
            max_bytes=2_000_000,
        )
        if resp.status_code == 200:
            payload = resp.json()
            if isinstance(payload, dict) and isinstance(payload.get("tweet"), dict):
                return _parse_fxtwitter_tweet(payload["tweet"], source_url=url)
        elif resp.status_code == 404:
            raise CrawlError("Tweet not found or account is private.", reason="not_found")
    except CrawlError:
        raise
    except Exception:
        pass

    resp = await safe_get(
        client,
        f"https://api.vxtwitter.com/{user}/status/{tweet_id}",
        headers=API_HEADERS,
        max_bytes=2_000_000,
    )
    if resp.status_code == 200:
        payload = resp.json()
        if isinstance(payload, dict) and payload.get("tweetID"):
            return _parse_vxtwitter_tweet(payload, source_url=url)
    if resp.status_code == 404:
        raise CrawlError("Tweet not found or account is private.", reason="not_found")

    raise CrawlError(
        f"Failed to fetch X/Twitter post (HTTP {resp.status_code}).",
        reason="http_error",
    )


PROVIDER = PlatformProvider(
    name="twitter",
    label="X",
    color=0x1D9BF0,
    can_handle=can_handle_twitter,
    is_video_url=lambda _url: False,
    fetch=crawl_twitter_post,
)
