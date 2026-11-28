"""Async image downloader and smart compressor for Discord attachments.

Downloading images (especially from Facebook/Threads expiring CDNs) and
uploading them as Discord attachments ensures they never break after a few days,
while keeping the total payload safely below Discord's 10 MB upload limit.
"""

from __future__ import annotations

import asyncio
import io
import logging
from dataclasses import dataclass

import httpx
from PIL import Image

from http_utils import safe_get
from models import MediaImage

log = logging.getLogger(__name__)

# Guard against crafted decompression-bomb images (40 megapixels max)
Image.MAX_IMAGE_PIXELS = 40_000_000

# Discord free-tier limit is 10 MB per message; stay safely below for multipart overhead
MAX_TOTAL_BYTES = 8_500_000
MAX_SINGLE_DOWNLOAD_BYTES = 15_000_000
MAX_GALLERY_ITEMS = 10

IMAGE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
}


@dataclass
class DownloadedMedia:
    filename: str
    data: bytes
    alt: str | None = None


def _detect_extension(data: bytes, content_type: str) -> str | None:
    """Validate that bytes are a real image and return its file extension."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            fmt = (im.format or "").upper()
            return {
                "PNG": ".png",
                "WEBP": ".webp",
                "GIF": ".gif",
                "JPEG": ".jpg",
                "MPO": ".jpg",
            }.get(fmt, ".jpg")
    except Exception:
        return None


def _is_animated_gif(data: bytes) -> bool:
    try:
        with Image.open(io.BytesIO(data)) as im:
            return getattr(im, "is_animated", False) and (im.format or "").upper() == "GIF"
    except Exception:
        return False


def _compress_image(data: bytes, max_side: int, quality: int) -> tuple[bytes, str] | None:
    """Re-encode an image to JPEG within max_side."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            if getattr(im, "is_animated", False):
                return None
            im.load()
            if max(im.size) > max_side:
                im.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            if im.mode in ("RGBA", "LA", "P"):
                bg = Image.new("RGB", im.size, (255, 255, 255))
                converted = im.convert("RGBA")
                bg.paste(converted, mask=converted.split()[-1])
                out_im = bg
            else:
                out_im = im.convert("RGB")
            buf = io.BytesIO()
            out_im.save(buf, format="JPEG", quality=quality, optimize=True)
            return buf.getvalue(), ".jpg"
    except Exception as exc:
        log.debug("Image compression failed: %s", exc)
        return None


def _fit_within_budget(
    items: list[DownloadedMedia], budget_bytes: int = MAX_TOTAL_BYTES
) -> list[DownloadedMedia]:
    """Compress images (from originals) only if the combined size exceeds Discord's budget."""
    if not items:
        return items

    if sum(len(x.data) for x in items) <= budget_bytes:
        return items

    originals = list(items)
    current = originals
    for max_side, quality in ((1920, 85), (1440, 78), (1200, 70), (960, 62)):
        updated: list[DownloadedMedia] = []
        for item in originals:
            if _is_animated_gif(item.data):
                updated.append(item)
                continue
            compressed = _compress_image(item.data, max_side=max_side, quality=quality)
            if compressed is not None:
                new_bytes, new_ext = compressed
                if len(new_bytes) < len(item.data):
                    stem = item.filename.rsplit(".", 1)[0]
                    updated.append(
                        DownloadedMedia(
                            filename=f"{stem}{new_ext}",
                            data=new_bytes,
                            alt=item.alt,
                        )
                    )
                    continue
            updated.append(item)
        current = updated
        if sum(len(x.data) for x in current) <= budget_bytes:
            return current

    kept: list[DownloadedMedia] = []
    running = 0
    for item in current:
        if running + len(item.data) <= budget_bytes:
            kept.append(item)
            running += len(item.data)
    return kept


async def _download_one(
    client: httpx.AsyncClient,
    url: str,
    stem: str,
    alt: str | None = None,
) -> DownloadedMedia | None:
    try:
        resp = await safe_get(
            client,
            url,
            headers=IMAGE_HEADERS,
            max_bytes=MAX_SINGLE_DOWNLOAD_BYTES,
        )
        if resp.status_code != 200 or not resp.content:
            return None
        ctype = resp.headers.get("content-type", "")
        if "text/html" in ctype.lower():
            return None
        # Validate image header off the event loop so malformed/huge files stay safe
        ext = await asyncio.to_thread(_detect_extension, resp.content, ctype)
        if ext is None:
            return None
        return DownloadedMedia(filename=f"{stem}{ext}", data=resp.content, alt=alt)
    except Exception as exc:
        log.warning("Failed downloading media %s: %s", url[:80], exc)
        return None


async def download_post_media(
    images: list[MediaImage],
    *,
    client: httpx.AsyncClient,
    avatar_url: str | None = None,
    max_images: int = MAX_GALLERY_ITEMS,
) -> tuple[list[DownloadedMedia], DownloadedMedia | None]:
    """
    Download up to `max_images` post images (and author avatar if slots remain within
    Discord's 10-attachment cap) using a shared client, then fit within Discord's size limit.
    """
    selected = images[:max_images]
    download_avatar = bool(avatar_url) and len(selected) < MAX_GALLERY_ITEMS

    tasks = [
        _download_one(client, img.url, f"img_{idx}", alt=img.alt)
        for idx, img in enumerate(selected, start=1)
    ]
    if download_avatar and avatar_url:
        tasks.append(_download_one(client, avatar_url, "avatar"))

    results = await asyncio.gather(*tasks)

    avatar_file: DownloadedMedia | None = None
    if download_avatar and avatar_url:
        avatar_file = results[-1]
        img_results = results[:-1]
    else:
        img_results = results

    downloaded_images = [item for item in img_results if item is not None]

    combined = list(downloaded_images)
    if avatar_file is not None:
        combined.append(avatar_file)

    # Offload CPU-bound Pillow compression to a worker thread so Discord heartbeat never stalls
    fitted = await asyncio.to_thread(_fit_within_budget, combined, MAX_TOTAL_BYTES)

    final_avatar: DownloadedMedia | None = None
    final_images: list[DownloadedMedia] = []
    for item in fitted:
        if item.filename.startswith("avatar."):
            final_avatar = item
        else:
            final_images.append(item)

    return final_images, final_avatar
