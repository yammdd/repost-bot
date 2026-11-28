"""Social media URL detection, routing, and provider registry."""

from __future__ import annotations

import re
from dataclasses import dataclass

import httpx

from http_utils import TTLCache, clean_url
from models import PostData
from providers.base import PlatformProvider
from providers.bluesky import PROVIDER as BLUESKY_PROVIDER
from providers.facebook import PROVIDER as FACEBOOK_PROVIDER
from providers.threads import PROVIDER as THREADS_PROVIDER
from providers.twitter import PROVIDER as TWITTER_PROVIDER

# Add new platforms here — bot.py picks up label, color, and routing automatically.
PROVIDERS: tuple[PlatformProvider, ...] = (
    FACEBOOK_PROVIDER,
    TWITTER_PROVIDER,
    THREADS_PROVIDER,
    BLUESKY_PROVIDER,
)

PROVIDERS_BY_NAME: dict[str, PlatformProvider] = {p.name: p for p in PROVIDERS}

_URL_RE = re.compile(
    r"(?P<open><)?(?P<url>https?://[^\s<>|\"'`\]]+)(?P<close>>)?",
    re.IGNORECASE,
)
_SPOILER_SPAN_RE = re.compile(r"\|\|.+?\|\|", re.DOTALL)
_TRAILING_PUNCT = ".,;:!?)'\""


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


def extract_supported_links(text: str, *, max_links: int = 3) -> list[MatchedLink]:
    """
    Extract supported social media URLs from a Discord message.
    - Respects Discord's `<https://...>` embed-suppression syntax.
    - Detects `||...||` spoiler spans so the reply container stays spoilered.
    - Skips video-only URLs (e.g. Facebook Reels and Watch links).
    - Deduplicates repeated URLs within the same message.
    """
    spoiler_spans = [(m.start(), m.end()) for m in _SPOILER_SPAN_RE.finditer(text)]
    matches: list[MatchedLink] = []
    seen: set[str] = set()

    for m in _URL_RE.finditer(text):
        if m.group("open") == "<" and m.group("close") == ">":
            continue

        raw_url = m.group("url").rstrip(_TRAILING_PUNCT)
        if not raw_url:
            continue

        cache_key = clean_url(raw_url)
        if cache_key in seen:
            continue

        provider = match_provider(raw_url)
        if provider is None or provider.is_video_url(raw_url):
            continue

        in_spoiler = any(start <= m.start() and m.end() <= end for start, end in spoiler_spans)
        seen.add(cache_key)
        matches.append(MatchedLink(provider=provider.name, url=raw_url, spoiler=in_spoiler))
        if len(matches) >= max_links:
            break

    return matches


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
