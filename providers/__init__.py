"""Social media URL routing and provider registry."""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from http_utils import TTLCache, clean_url
from models import PostData
from providers.base import PlatformProvider
from providers.bluesky import PROVIDER as BLUESKY_PROVIDER
from providers.facebook import PROVIDER as FACEBOOK_PROVIDER
from providers.threads import PROVIDER as THREADS_PROVIDER
from providers.twitter import PROVIDER as TWITTER_PROVIDER

# Add new platforms here; bot.py picks up label, color, and routing automatically.
PROVIDERS: tuple[PlatformProvider, ...] = (
    FACEBOOK_PROVIDER,
    TWITTER_PROVIDER,
    THREADS_PROVIDER,
    BLUESKY_PROVIDER,
)

PROVIDERS_BY_NAME: dict[str, PlatformProvider] = {p.name: p for p in PROVIDERS}


@dataclass(frozen=True)
class MatchedLink:
    provider: str
    url: str
    spoiler: bool = False


def get_provider(name: str) -> PlatformProvider | None:
    return PROVIDERS_BY_NAME.get(name)


def match_provider(url: str) -> PlatformProvider | None:
    for provider in PROVIDERS:
        if provider.can_handle(url):
            return provider
    return None


def resolve_link(
    raw: str,
    *,
    spoiler: bool = False,
    skip_video: bool = True,
) -> tuple[MatchedLink | None, str | None]:
    """Validate and route a single user-supplied URL for /repost.

    Returns (MatchedLink, None) on success or (None, reason) where reason is
    one of: "invalid_url", "unsupported", "video".
    """
    text = raw.strip()
    effective_spoiler = spoiler

    if text.startswith("||") and text.endswith("||") and len(text) > 4:
        text = text[2:-2].strip()
        effective_spoiler = True
    if text.startswith("<") and text.endswith(">") and len(text) > 2:
        text = text[1:-1].strip()

    if (
        not text
        or any(ch.isspace() for ch in text)
        or not text.startswith(("http://", "https://"))
    ):
        return None, "invalid_url"

    if skip_video and any(p.is_video_url(text) for p in PROVIDERS):
        return None, "video"

    provider = match_provider(text)
    if provider is None:
        return None, "unsupported"

    return MatchedLink(provider=provider.name, url=text, spoiler=effective_spoiler), None


async def fetch_post(
    link: MatchedLink,
    client: httpx.AsyncClient,
    *,
    cache: TTLCache[PostData] | None = None,
) -> PostData:
    """Dispatch a matched link to its provider, with optional single-flight TTL caching."""
    provider = PROVIDERS_BY_NAME[link.provider]
    if cache is None:
        return await provider.fetch(link.url, client)

    cache_key = f"{provider.name}:{clean_url(link.url)}"
    return await cache.get_or_fetch(cache_key, lambda: provider.fetch(link.url, client))
