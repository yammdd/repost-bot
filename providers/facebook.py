"""Async crawler for public Facebook posts (text, images, author, timestamp, stats)."""

from __future__ import annotations

import asyncio
import html as html_lib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse, urlunparse

import httpx
from bs4 import BeautifulSoup

from http_utils import BROWSER_HEADERS, clean_url, safe_get
from models import CrawlError, ExternalLink, MediaImage, PostData, PostStats
from providers.base import PlatformProvider

try:
    from curl_cffi import requests as _curl_requests  # type: ignore
except ImportError:
    _curl_requests = None

FB_HOSTS = {
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "mbasic.facebook.com",
    "mobile.facebook.com",
    "web.facebook.com",
    "touch.facebook.com",
}

MOBILE_FB_HOSTS = FB_HOSTS - {"www.facebook.com"}

VIDEO_PATH_PATTERNS = (
    "/reel/",
    "/reels/",
    "/videos/",
    "/share/r/",
    "/share/v/",
)

POST_PATH_PATTERNS = (
    "/share/p/",
    "/share/",
    "/posts/",
    "/permalink/",
    "/permalink.php",
    "/story.php",
    "/photo",
    "/photo.php",
)


def can_handle_facebook(url: str) -> bool:
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    if host not in FB_HOSTS:
        return False
    path = parsed.path.lower()
    if not path or path == "/":
        return False
    return any(p in path for p in POST_PATH_PATTERNS)


def is_facebook_video_url(url: str) -> bool:
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    if host == "fb.watch":
        return True
    if host not in FB_HOSTS:
        return False
    path = parsed.path.lower()
    if path == "/watch" or path.startswith("/watch/"):
        return True
    return any(p in path for p in VIDEO_PATH_PATTERNS)


def normalize_fb_url(url: str) -> str:
    url = url.strip()
    if not re.match(r"^https?://", url, re.IGNORECASE):
        url = "https://" + url
    parsed = urlparse(url)
    if parsed.netloc.lower() in MOBILE_FB_HOSTS:
        parsed = parsed._replace(netloc="www.facebook.com")
    return urlunparse(parsed)


async def _fetch_html(url: str, client: httpx.AsyncClient) -> tuple[int, str, str]:
    if _curl_requests is not None:
        # shortcut: curl_cffi handles its own redirects; only called for verified FB_HOSTS URLs
        def _sync_get() -> tuple[int, str, str]:
            resp = _curl_requests.get(
                url,
                headers=BROWSER_HEADERS,
                impersonate="chrome",
                allow_redirects=True,
                timeout=20.0,
            )
            return resp.status_code, str(resp.url), resp.text

        return await asyncio.to_thread(_sync_get)

    resp = await safe_get(client, url, headers=BROWSER_HEADERS, max_bytes=10_000_000)
    return resp.status_code, str(resp.url), resp.text


def _get_in(obj: Any, *keys: str) -> Any:
    cur = obj
    for k in keys:
        if not isinstance(cur, dict):
            return None
        cur = cur.get(k)
    return cur


def _extract_sjs_payloads(soup: BeautifulSoup) -> list[Any]:
    payloads: list[Any] = []
    for script in soup.find_all("script", attrs={"type": "application/json"}):
        raw = script.string
        if not raw or len(raw) < 50:
            continue
        if not any(
            marker in raw
            for marker in (
                "comet_sections",
                "creation_time",
                "all_subattachments",
                "photo_image",
                "currMedia",
                "attached_story",
                "RelayPrefetchedStreamCache",
            )
        ):
            continue
        try:
            payloads.append(json.loads(raw))
        except json.JSONDecodeError:
            continue
    return payloads


def _find_story_candidates(obj: Any, path: str = "") -> list[tuple[int, str, dict[str, Any]]]:
    found: list[tuple[int, str, dict[str, Any]]] = []
    if isinstance(obj, dict):
        cs = obj.get("comet_sections")
        if isinstance(cs, dict) and (
            "content" in cs or "context_layout" in cs or "timestamp" in cs
        ):
            score = 0
            if path.endswith(".node_v2"):
                score += 100
            elif path.endswith(".node") or path.endswith(".hoisted_story"):
                score += 70
            if obj.get("post_id"):
                score += 30
            if obj.get("creation_time") or _get_in(cs, "timestamp", "story", "creation_time"):
                score += 20
            if obj.get("permalink_url"):
                score += 20
            if obj.get("actors"):
                score += 15
            if _get_in(cs, "content", "story"):
                score += 25
            if _get_in(cs, "feedback"):
                score += 10
            found.append((score, path, obj))
            return found

        for k, v in obj.items():
            if k in ("comment_list_renderer", "interesting_top_level_comments"):
                continue
            found.extend(_find_story_candidates(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            found.extend(_find_story_candidates(v, f"{path}[{i}]"))
    return found


def _extract_text(story: dict[str, Any]) -> str | None:
    cs = story.get("comet_sections") or {}
    cstory = _get_in(cs, "content", "story") or {}
    cstory_cs = cstory.get("comet_sections") or {}

    candidates: list[str] = []
    for txt in (
        _get_in(cstory, "message", "text"),
        _get_in(cstory_cs, "message", "story", "message", "text"),
        _get_in(cstory_cs, "message_container", "story", "message", "text"),
        _get_in(story, "message", "text"),
    ):
        if isinstance(txt, str) and txt.strip():
            candidates.append(txt.strip())

    if not candidates and isinstance(cstory, dict):
        stack: list[Any] = [cstory]
        while stack:
            cur = stack.pop()
            if isinstance(cur, dict):
                if cur.get("__typename") == "TextWithEntities" and isinstance(cur.get("text"), str):
                    t = cur["text"].strip()
                    if t:
                        candidates.append(t)
                else:
                    for k, v in cur.items():
                        if k not in ("attached_story", "feedback", "attachments"):
                            stack.append(v)
            elif isinstance(cur, list):
                stack.extend(cur)

    return max(candidates, key=len) if candidates else None


def _extract_timestamp(story: dict[str, Any]) -> int | None:
    for val in (
        story.get("creation_time"),
        _get_in(story, "comet_sections", "timestamp", "story", "creation_time"),
        _get_in(story, "comet_sections", "content", "story", "creation_time"),
    ):
        if isinstance(val, int) and val > 1_000_000_000:
            return val

    metadata = _get_in(
        story, "comet_sections", "context_layout", "story", "comet_sections", "metadata"
    )
    if isinstance(metadata, list):
        for item in metadata:
            ct = _get_in(item, "story", "creation_time")
            if isinstance(ct, int) and ct > 1_000_000_000:
                return ct
    return None


def _extract_author(story: dict[str, Any]) -> tuple[str | None, str | None, str | None]:
    actor_lists = [
        _get_in(
            story,
            "comet_sections",
            "context_layout",
            "story",
            "comet_sections",
            "actor_photo",
            "story",
            "actors",
        ),
        _get_in(story, "comet_sections", "content", "story", "actors"),
        story.get("actors"),
    ]
    name: str | None = None
    url: str | None = None
    avatar: str | None = None
    actor_id: str | None = None

    for actors in actor_lists:
        if not isinstance(actors, list) or not actors:
            continue
        actor = actors[0]
        if not isinstance(actor, dict):
            continue
        if not name and isinstance(actor.get("name"), str):
            name = actor["name"]
        if not url:
            u = actor.get("profile_url") or actor.get("url")
            if isinstance(u, str) and u.startswith("http"):
                url = u
        if not actor_id and actor.get("id"):
            actor_id = str(actor["id"])
        if not avatar:
            av = _get_in(actor, "profile_picture", "uri")
            if isinstance(av, str) and av.startswith("http"):
                avatar = av

    if not url and actor_id and actor_id.isdigit():
        url = f"https://www.facebook.com/profile.php?id={actor_id}"

    return name, url, avatar


def _extract_group(story: dict[str, Any]) -> tuple[str | None, str | None]:
    for grp in (
        _get_in(story, "comet_sections", "content", "story", "target_group"),
        story.get("target_group"),
        story.get("to"),
    ):
        if isinstance(grp, dict) and grp.get("__typename") == "Group":
            return grp.get("name"), grp.get("url")
    return None, None


def _best_image_from_media(media: dict[str, Any]) -> MediaImage | None:
    best: tuple[int, str, int | None, int | None] | None = None
    for key in (
        "viewer_image",
        "photo_image",
        "image",
        "large_share_image",
        "flexible_height_share_image",
    ):
        obj = media.get(key)
        if not isinstance(obj, dict):
            continue
        uri = obj.get("uri")
        if not isinstance(uri, str) or not uri.startswith("http"):
            continue
        w = obj.get("width") if isinstance(obj.get("width"), int) else None
        h = obj.get("height") if isinstance(obj.get("height"), int) else None
        area = (w or 0) * (h or 0)
        priority = area * 10 + (5 if key == "viewer_image" else 2 if key == "photo_image" else 1)
        if best is None or priority > best[0]:
            best = (priority, uri, w, h)

    if best is None:
        return None
    _, uri, w, h = best
    alt = media.get("accessibility_caption")
    return MediaImage(
        url=uri,
        width=w,
        height=h,
        alt=alt if isinstance(alt, str) else None,
        media_id=str(media["id"]) if media.get("id") else None,
    )


def _image_dedup_key(img: MediaImage) -> str:
    if img.media_id:
        return f"id:{img.media_id}"
    return f"path:{urlparse(img.url).path}"


def _extract_attachments(
    story: dict[str, Any],
) -> tuple[list[MediaImage], int | None, bool, ExternalLink | None]:
    cstory = _get_in(story, "comet_sections", "content", "story") or {}
    attachments = cstory.get("attachments") or story.get("attachments") or []

    images: list[MediaImage] = []
    seen: set[str] = set()
    total_media_count: int | None = None
    has_video = False
    external_link: ExternalLink | None = None

    def add_image(img: MediaImage | None) -> None:
        if img is None:
            return
        k = _image_dedup_key(img)
        if k in seen:
            return
        seen.add(k)
        images.append(img)

    for att in attachments:
        if not isinstance(att, dict):
            continue

        style_list = att.get("style_list") or []
        styles = att.get("styles") or {}
        renderer = styles.get("__typename") or ""
        inner = styles.get("attachment") or {}
        target = att.get("target") or {}

        if (
            "video" in style_list
            or "video_inline" in style_list
            or "Video" in renderer
            or _get_in(inner, "media", "__typename") == "Video"
            or _get_in(att, "media", "__typename") == "Video"
        ):
            has_video = True

        sub = inner.get("all_subattachments") or att.get("all_subattachments")
        if isinstance(sub, dict):
            cnt = sub.get("count")
            if isinstance(cnt, int) and cnt > 0:
                total_media_count = max(total_media_count or 0, cnt)
            for node in sub.get("nodes") or []:
                if not isinstance(node, dict):
                    continue
                media = node.get("media")
                if not isinstance(media, dict):
                    continue
                mtype = media.get("__typename") or ""
                if mtype == "Video" or media.get("is_playable") is True:
                    has_video = True
                    continue
                add_image(_best_image_from_media(media))

        for media_candidate in (inner.get("media"), att.get("media")):
            if not isinstance(media_candidate, dict):
                continue
            mtype = media_candidate.get("__typename") or ""
            if mtype == "Video" or media_candidate.get("is_playable") is True:
                has_video = True
                continue
            if mtype in ("Photo", "GenericAttachmentMedia", "Image"):
                add_image(_best_image_from_media(media_candidate))

        if external_link is None and (
            "share" in style_list or target.get("__typename") == "ExternalUrl"
        ):
            ext_url = (
                _get_in(inner, "story_attachment_link_renderer", "attachment", "web_link", "url")
                or _get_in(inner, "story_attachment_link_renderer", "attachment", "url")
                or inner.get("url")
                or target.get("url")
                or att.get("url")
            )
            title = _get_in(inner, "title_with_entities", "text") or inner.get("title")
            source = _get_in(inner, "source", "text")
            if isinstance(ext_url, str) and ext_url.startswith("http"):
                if "l.facebook.com/l.php" in ext_url:
                    qs = parse_qs(urlparse(ext_url).query)
                    if "u" in qs and qs["u"]:
                        ext_url = qs["u"][0]
                external_link = ExternalLink(
                    url=clean_url(ext_url),
                    title=title if isinstance(title, str) else None,
                    source=source if isinstance(source, str) else None,
                )

    if total_media_count is None and images:
        total_media_count = len(images)

    return images, total_media_count, has_video, external_link


def _extract_stats(story: dict[str, Any]) -> PostStats:
    fb_section = _get_in(story, "comet_sections", "feedback")
    if not isinstance(fb_section, dict):
        return PostStats()

    summary_fb: dict[str, Any] | None = None
    stack: list[Any] = [fb_section]
    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            if "comet_ufi_summary_and_actions_renderer" in cur:
                cand = _get_in(cur, "comet_ufi_summary_and_actions_renderer", "feedback")
                if isinstance(cand, dict):
                    summary_fb = cand
                    break
            for k, v in cur.items():
                if k not in ("comment_list_renderer", "interesting_top_level_comments"):
                    stack.append(v)
        elif isinstance(cur, list):
            stack.extend(cur)

    if not summary_fb:
        return PostStats()

    reactions = _get_in(summary_fb, "reaction_count", "count") or _get_in(
        summary_fb, "if_viewer_cannot_see_seen_by_member_list", "reaction_count", "count"
    )
    comments = _get_in(
        summary_fb, "comment_rendering_instance", "comments", "total_count"
    ) or _get_in(
        summary_fb,
        "comments_count_summary_renderer",
        "feedback",
        "comment_rendering_instance",
        "comments",
        "total_count",
    )
    shares = _get_in(summary_fb, "share_count", "count")

    return PostStats(
        reactions=reactions if isinstance(reactions, int) else None,
        comments=comments if isinstance(comments, int) else None,
        shares=shares if isinstance(shares, int) else None,
    )


def _parse_story_node(
    story: dict[str, Any],
    source_url: str,
    final_url: str,
    depth: int = 0,
) -> PostData:
    author_name, author_url, author_avatar = _extract_author(story)
    group_name, group_url = _extract_group(story)
    created_unix = _extract_timestamp(story)
    created_iso = (
        datetime.fromtimestamp(created_unix, tz=timezone.utc).astimezone().isoformat()
        if created_unix
        else None
    )
    text = _extract_text(story)
    images, total_media, has_video, ext_link = _extract_attachments(story)
    stats = _extract_stats(story)

    permalink = (
        story.get("permalink_url")
        or _get_in(story, "comet_sections", "timestamp", "story", "url")
        or _get_in(story, "comet_sections", "content", "story", "wwwURL")
    )

    shared_post: PostData | None = None
    if depth == 0:
        attached = (
            _get_in(story, "comet_sections", "content", "story", "attached_story")
            or story.get("attached_story")
        )
        if isinstance(attached, dict) and (
            attached.get("actors")
            or attached.get("message")
            or attached.get("attachments")
            or attached.get("comet_sections")
        ):
            shared_post = _parse_story_node(attached, source_url, final_url, depth=1)

    return PostData(
        platform="facebook",
        source_url=source_url,
        final_url=clean_url(final_url),
        permalink_url=clean_url(permalink) if isinstance(permalink, str) else None,
        post_id=str(story["post_id"]) if story.get("post_id") else None,
        author_name=author_name,
        author_url=clean_url(author_url) if author_url else None,
        author_avatar=author_avatar,
        group_name=group_name,
        group_url=clean_url(group_url) if group_url else None,
        created_at_unix=created_unix,
        created_at_iso=created_iso,
        text=text,
        images=images,
        total_media_count=total_media,
        has_video=has_video,
        external_link=ext_link,
        shared_post=shared_post,
        stats=stats,
        extractor="facebook_comet_sjs",
    )


_CTP_SIZE_RE = re.compile(r"^[ps](\d+)x(\d+)$", re.IGNORECASE)
_STP_SIZE_RE = re.compile(r"(?:^|_)[ps](\d+)x(\d+)(?:_|$)", re.IGNORECASE)
_PATH_SIZE_RE = re.compile(r"/[ps](\d+)x(\d+)/", re.IGNORECASE)
_GROUP_USER_RE = re.compile(r"/groups/\d+/user/(\d+)", re.IGNORECASE)


def _avatar_size_hint(url: str) -> int | None:
    """Return the output pixel size encoded in a Facebook CDN URL, or None if uncapped."""
    parsed = urlparse(url)
    qs = parse_qs(parsed.query)
    for ctp in qs.get("ctp", ()):
        m = _CTP_SIZE_RE.match(ctp)
        if m:
            return min(int(m.group(1)), int(m.group(2)))
    for stp in qs.get("stp", ()):
        m = _STP_SIZE_RE.search(stp)
        if m:
            return min(int(m.group(1)), int(m.group(2)))
    m = _PATH_SIZE_RE.search(parsed.path)
    if m:
        return min(int(m.group(1)), int(m.group(2)))
    return None


def _find_higher_res_avatar(current_url: str, raw_html: str) -> str:
    """Find the highest-resolution signed fbcdn URL for the same avatar file in raw_html."""
    filename = urlparse(current_url).path.rsplit("/", 1)[-1]
    if len(filename) < 8 or "." not in filename or filename not in raw_html:
        return current_url

    cur_hint = _avatar_size_hint(current_url)
    best_url = current_url
    best_score = 10_000 if cur_hint is None else cur_hint

    unescaped = raw_html.replace("\\/", "/").replace("\\u0026", "&").replace("&amp;", "&")
    pattern = re.compile(
        r"https://scontent[^\"'\\<>\s]+/" + re.escape(filename) + r"[^\"'\\<>\s]*"
    )
    for m in pattern.finditer(unescaped):
        candidate = m.group(0)
        if "oh=" not in candidate:
            continue
        hint = _avatar_size_hint(candidate)
        score = 10_000 if hint is None else hint
        if score > best_score:
            best_url = candidate
            best_score = score

    return best_url


async def _upgrade_avatar_via_profile(
    avatar_url: str, author_url: str, client: httpx.AsyncClient
) -> str:
    """Best-effort fetch of the author's public page to upgrade tiny (<120px) avatars."""
    parsed = urlparse(author_url)
    if parsed.netloc.lower() not in FB_HOSTS:
        return avatar_url

    target_url = author_url
    if "/groups/" in parsed.path.lower():
        m = _GROUP_USER_RE.search(parsed.path)
        if not m:
            return avatar_url
        target_url = f"https://www.facebook.com/profile.php?id={m.group(1)}"

    try:
        status, final_url, profile_html = await asyncio.wait_for(
            _fetch_html(target_url, client),
            timeout=4.0,
        )
    except Exception:
        return avatar_url

    if status != 200 or "/login" in urlparse(final_url.lower()).path:
        return avatar_url

    return await asyncio.to_thread(_find_higher_res_avatar, avatar_url, profile_html)


def _find_parent_post_url_in_photo_page(raw_html: str) -> str | None:
    patterns = (
        r'https:\\?/\\?/www\.facebook\.com\\?/[^"\\]+?\\?/posts\\?/pfbid[A-Za-z0-9]+',
        r'https:\\?/\\?/www\.facebook\.com\\?/groups\\?/[^"\\]+?\\?/(?:posts|permalink)\\?/[A-Za-z0-9]+',
    )
    for pat in patterns:
        m = re.search(pat, raw_html)
        if m:
            return m.group(0).replace("\\/", "/")
    return None


def _parse_opengraph_fallback(
    soup: BeautifulSoup, source_url: str, final_url: str
) -> PostData | None:
    meta: dict[str, str] = {}
    for tag in soup.find_all("meta"):
        prop = tag.get("property") or tag.get("name")
        content = tag.get("content")
        if prop and content:
            meta[str(prop)] = html_lib.unescape(str(content))

    title = meta.get("og:title")
    desc = meta.get("og:description") or meta.get("description")
    image = meta.get("og:image")
    og_url = meta.get("og:url")

    if not desc and not image:
        return None
    if title in ("Facebook", "Log into Facebook") and not desc:
        return None

    images = [MediaImage(url=image)] if image and image.startswith("http") else []
    return PostData(
        platform="facebook",
        source_url=source_url,
        final_url=clean_url(final_url),
        permalink_url=clean_url(og_url) if og_url else None,
        author_name=title,
        text=desc,
        images=images,
        total_media_count=len(images) if images else None,
        has_video=any(p in final_url.lower() for p in VIDEO_PATH_PATTERNS),
        extractor="facebook_opengraph_fallback",
    )


def _parse_html_sync(
    raw_html: str,
    *,
    source_url: str,
    final_url: str,
    debug_dump: Path | None = None,
) -> PostData | None:
    soup = BeautifulSoup(raw_html, "lxml")
    payloads = _extract_sjs_payloads(soup)
    candidates: list[tuple[int, str, dict[str, Any]]] = []
    for payload in payloads:
        candidates.extend(_find_story_candidates(payload))

    if candidates:
        candidates.sort(key=lambda item: item[0], reverse=True)
        _, best_path, best_story = candidates[0]
        if debug_dump is not None:
            debug_dump.write_text(
                json.dumps({"path": best_path, "story": best_story}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        post = _parse_story_node(best_story, source_url=source_url, final_url=final_url)
        if post.author_avatar:
            post.author_avatar = _find_higher_res_avatar(post.author_avatar, raw_html)
        if any(p in final_url.lower() for p in VIDEO_PATH_PATTERNS):
            post.has_video = True
        if len(post.images) == 1:
            og_img_tag = soup.find("meta", attrs={"property": "og:image"})
            og_img = og_img_tag.get("content") if og_img_tag else None
            if (
                isinstance(og_img, str)
                and og_img.startswith("http")
                and post.images[0].width
                and post.images[0].width < 600
                and ("p600x600" in og_img or "external." in og_img)
            ):
                post.images[0].url = html_lib.unescape(og_img)
                post.images[0].width = None
                post.images[0].height = None
        return post

    return _parse_opengraph_fallback(soup, source_url=source_url, final_url=final_url)


async def crawl_facebook_post(
    url: str,
    client: httpx.AsyncClient,
    *,
    debug_dump: Path | None = None,
    _depth: int = 0,
) -> PostData:
    norm_url = normalize_fb_url(url)
    status, final_url, raw_html = await _fetch_html(norm_url, client)

    if status != 200:
        raise CrawlError(f"HTTP {status} when fetching {final_url}", reason="http_error")

    final_path = urlparse(final_url.lower()).path
    if "/login" in final_path or "checkpoint" in final_path:
        raise CrawlError(
            "Facebook redirected to login/checkpoint (post may be private or IP rate-limited).",
            reason="login_required",
        )

    if _depth == 0 and final_path.rstrip("/") in ("/photo", "/photo.php"):
        parent_url = _find_parent_post_url_in_photo_page(raw_html)
        if parent_url:
            post = await crawl_facebook_post(
                parent_url, client, debug_dump=debug_dump, _depth=1
            )
            post.source_url = url
            return post

    post = await asyncio.to_thread(
        _parse_html_sync,
        raw_html,
        source_url=url,
        final_url=final_url,
        debug_dump=debug_dump,
    )
    if post is None:
        raise CrawlError(
            "Could not extract post data (post may be private, deleted, or behind a login wall).",
            reason="parse_failed",
        )
    if post.author_avatar and post.author_url:
        size_hint = _avatar_size_hint(post.author_avatar)
        if size_hint is not None and size_hint < 120:
            post.author_avatar = await _upgrade_avatar_via_profile(
                post.author_avatar, post.author_url, client
            )
    return post


PROVIDER = PlatformProvider(
    name="facebook",
    label="Facebook",
    color=0x1877F2,
    can_handle=can_handle_facebook,
    is_video_url=is_facebook_video_url,
    fetch=crawl_facebook_post,
)
