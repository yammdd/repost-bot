"""Async extractor for public Meta Threads posts (threads.com & threads.net).

Parses SSR <script type="application/json"> `thread_items` payloads without login,
supporting full text, multi-image carousels (up to 10 photos), quoted posts,
external link previews, stats, and video detection.
"""

from __future__ import annotations

import asyncio
import html as html_lib
import json
import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from bs4 import BeautifulSoup

from http_utils import BROWSER_HEADERS, clean_url, safe_get
from models import CrawlError, ExternalLink, MediaImage, PostData, PostStats
from providers.base import PlatformProvider

THREADS_HOSTS = {
    "threads.net",
    "www.threads.net",
    "threads.com",
    "www.threads.com",
}

_POST_RE = re.compile(
    r"^/(?:@(?P<user>[A-Za-z0-9._]+)/post|t)/(?P<code>[A-Za-z0-9_-]+)",
    re.IGNORECASE,
)


def can_handle_threads(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.netloc.lower() not in THREADS_HOSTS:
        return False
    return _POST_RE.match(parsed.path) is not None


def _extract_post_code(url: str) -> str | None:
    m = _POST_RE.match(urlparse(url).path)
    return m.group("code") if m else None


def _best_candidate_image(obj: dict[str, Any]) -> MediaImage | None:
    candidates = (obj.get("image_versions2") or {}).get("candidates") or []
    best: tuple[int, str, int | None, int | None] | None = None
    for c in candidates:
        if not isinstance(c, dict):
            continue
        url = c.get("url")
        if not isinstance(url, str) or not url.startswith("http"):
            continue
        w = c.get("width") if isinstance(c.get("width"), int) else None
        h = c.get("height") if isinstance(c.get("height"), int) else None
        area = (w or 0) * (h or 0)
        if best is None or area > best[0]:
            best = (area, url, w, h)
    if best is None:
        return None
    _, url, w, h = best
    alt = obj.get("accessibility_caption")
    return MediaImage(
        url=url,
        width=w,
        height=h,
        alt=alt if isinstance(alt, str) else None,
        media_id=str(obj["pk"]) if obj.get("pk") else None,
    )


def _extract_threads_avatar(user: dict[str, Any]) -> str | None:
    hd_info = user.get("hd_profile_pic_url_info")
    if (
        isinstance(hd_info, dict)
        and isinstance(hd_info.get("url"), str)
        and hd_info["url"].startswith("http")
    ):
        return hd_info["url"]

    hd_versions = user.get("hd_profile_pic_versions")
    if isinstance(hd_versions, list):
        best_area = -1
        best_url: str | None = None
        for item in hd_versions:
            if not isinstance(item, dict):
                continue
            u = item.get("url")
            if not isinstance(u, str) or not u.startswith("http"):
                continue
            w = item.get("width") if isinstance(item.get("width"), int) else 0
            h = item.get("height") if isinstance(item.get("height"), int) else 0
            if w * h > best_area:
                best_area = w * h
                best_url = u
        if best_url:
            return best_url

    av = user.get("profile_pic_url")
    return av if isinstance(av, str) and av.startswith("http") else None


def _parse_threads_post_node(
    post: dict[str, Any], source_url: str, depth: int = 0
) -> PostData:
    user = post.get("user") or {}
    username = user.get("username")
    full_name = user.get("full_name") or username
    author_url = f"https://www.threads.com/@{username}" if username else None
    avatar = _extract_threads_avatar(user)

    taken_at = post.get("taken_at")
    created_iso = (
        datetime.fromtimestamp(taken_at, tz=timezone.utc).astimezone().isoformat()
        if isinstance(taken_at, int)
        else None
    )

    caption_text = (post.get("caption") or {}).get("text")
    tpa = post.get("text_post_app_info") or {}

    images: list[MediaImage] = []
    has_video = bool(post.get("video_versions"))

    carousel = post.get("carousel_media") or []
    if carousel:
        for item in carousel:
            if not isinstance(item, dict):
                continue
            if item.get("video_versions"):
                has_video = True
                continue
            img = _best_candidate_image(item)
            if img is not None:
                images.append(img)
    else:
        if not has_video:
            img = _best_candidate_image(post)
            if img is not None:
                images.append(img)

    # Link preview card
    ext_link: ExternalLink | None = None
    lp = tpa.get("link_preview_attachment")
    if isinstance(lp, dict) and isinstance(lp.get("url"), str) and lp["url"].startswith("http"):
        lp_url = lp["url"]
        lp_host = urlparse(lp_url).netloc.lower()
        if lp_host in ("l.threads.com", "l.threads.net", "l.instagram.com", "l.facebook.com"):
            qs = parse_qs(urlparse(lp_url).query)
            if "u" in qs and qs["u"]:
                lp_url = qs["u"][0]
        ext_link = ExternalLink(
            url=clean_url(lp_url),
            title=lp.get("title") if isinstance(lp.get("title"), str) else None,
            source=lp.get("display_url") if isinstance(lp.get("display_url"), str) else None,
        )
        if not images and isinstance(lp.get("image_url"), str) and lp["image_url"].startswith("http"):
            images.append(MediaImage(url=lp["image_url"]))

    # Quoted post
    shared_post: PostData | None = None
    if depth == 0:
        quoted = (tpa.get("share_info") or {}).get("quoted_post")
        if isinstance(quoted, dict) and (quoted.get("caption") or quoted.get("user")):
            shared_post = _parse_threads_post_node(quoted, source_url, depth=1)

    code = post.get("code")
    permalink = (
        f"https://www.threads.com/@{username}/post/{code}"
        if username and code
        else clean_url(source_url)
    )

    likes = post.get("like_count") if isinstance(post.get("like_count"), int) else None
    replies = tpa.get("direct_reply_count") if isinstance(tpa.get("direct_reply_count"), int) else None
    reposts = tpa.get("repost_count") if isinstance(tpa.get("repost_count"), int) else None
    quotes = tpa.get("quote_count") if isinstance(tpa.get("quote_count"), int) else None
    shares = (reposts or 0) + (quotes or 0) if (reposts is not None or quotes is not None) else None

    return PostData(
        platform="threads",
        source_url=source_url,
        final_url=permalink,
        permalink_url=permalink,
        post_id=str(post["pk"]) if post.get("pk") else (str(code) if code else None),
        author_name=full_name,
        author_handle=f"@{username}" if username else None,
        author_url=author_url,
        author_avatar=avatar if isinstance(avatar, str) and avatar.startswith("http") else None,
        created_at_unix=taken_at if isinstance(taken_at, int) else None,
        created_at_iso=created_iso,
        text=caption_text.strip() if isinstance(caption_text, str) and caption_text.strip() else None,
        images=images,
        total_media_count=len(images) if images else None,
        has_video=has_video,
        external_link=ext_link,
        shared_post=shared_post,
        stats=PostStats(reactions=likes, comments=replies, shares=shares),
        extractor="threads_sjs",
    )


def _find_post_by_code(obj: Any, target_code: str) -> dict[str, Any] | None:
    """Locate the exact Threads post object matching target_code anywhere in SSR JSON."""
    if isinstance(obj, dict):
        if obj.get("code") == target_code and any(
            k in obj for k in ("caption", "taken_at", "image_versions2", "carousel_media")
        ):
            return obj
        for v in obj.values():
            hit = _find_post_by_code(v, target_code)
            if hit is not None:
                return hit
    elif isinstance(obj, list):
        for v in obj:
            hit = _find_post_by_code(v, target_code)
            if hit is not None:
                return hit
    return None


def _parse_html_sync(raw_html: str, source_url: str, target_code: str | None) -> PostData | None:
    soup = BeautifulSoup(raw_html, "lxml")

    if target_code:
        for script in soup.find_all("script", attrs={"type": "application/json"}):
            raw = script.string
            if not raw or target_code not in raw:
                continue
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue
            matched = _find_post_by_code(data, target_code)
            if matched is not None:
                return _parse_threads_post_node(matched, source_url=source_url)

    # OpenGraph fallback (never guess an unrelated post from recommended feeds)
    meta = {
        str(t.get("property") or t.get("name")): html_lib.unescape(str(t.get("content")))
        for t in soup.find_all("meta")
        if (t.get("property") or t.get("name")) and t.get("content")
    }
    desc = meta.get("og:description")
    img = meta.get("og:image")
    if not desc and not img:
        return None
    return PostData(
        platform="threads",
        source_url=source_url,
        final_url=clean_url(source_url),
        permalink_url=clean_url(meta.get("og:url") or source_url),
        author_name=meta.get("og:title"),
        text=desc,
        images=[MediaImage(url=img)] if img and img.startswith("http") else [],
        total_media_count=1 if img else None,
        extractor="threads_opengraph_fallback",
    )


async def crawl_threads_post(url: str, client: httpx.AsyncClient) -> PostData:
    target_code = _extract_post_code(url)
    # Normalize threads.net -> threads.com to avoid an extra redirect hop
    parsed = urlparse(url)
    fetch_url = url
    if parsed.netloc.lower() in ("threads.net", "www.threads.net"):
        fetch_url = parsed._replace(netloc="www.threads.com").geturl()

    resp = await safe_get(client, fetch_url, headers=BROWSER_HEADERS, max_bytes=10_000_000)
    if resp.status_code != 200:
        raise CrawlError(f"Threads returned HTTP {resp.status_code}", reason="http_error")

    post = await asyncio.to_thread(_parse_html_sync, resp.text, url, target_code)
    if post is None:
        raise CrawlError("Could not extract Threads post data.", reason="parse_failed")
    return post


PROVIDER = PlatformProvider(
    name="threads",
    label="Threads",
    color=0x101010,
    can_handle=can_handle_threads,
    is_video_url=lambda _url: False,
    fetch=crawl_threads_post,
)
