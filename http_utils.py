"""Shared HTTP client, SSRF protection, URL hygiene, TTL cache, and cooldown helpers."""

from __future__ import annotations

import asyncio
import ipaddress
import socket
import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable, Generic, TypeVar
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

import httpx

T = TypeVar("T")

BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/avif,image/webp,*/*;q=0.8"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Sec-Ch-Ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    "Sec-Ch-Ua-Mobile": "?0",
    "Sec-Ch-Ua-Platform": '"Windows"',
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
}

_TRACKING_PARAMS = {
    "fbclid",
    "rdid",
    "share_url",
    "mibextid",
    "__cft__[0]",
    "__tn__",
    "igsh",
    "igshid",
    "xmt",
    "slof",
    "ref",
    "ref_src",
    "ref_url",
    "s",
    "t",
}

_BLOCKED_HOSTNAMES = {"localhost", "localhost.localdomain", "metadata.google.internal"}


def create_http_client(timeout: float = 20.0) -> httpx.AsyncClient:
    """Create a pooled AsyncClient shared across providers and media downloads."""
    return httpx.AsyncClient(
        follow_redirects=False,  # Redirects are validated hop-by-hop via safe_get/safe_download
        timeout=httpx.Timeout(timeout, connect=10.0),
        limits=httpx.Limits(max_connections=30, max_keepalive_connections=15),
    )


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def is_safe_public_url(url: str) -> bool:
    """
    Fast syntactic SSRF guard: allow only http(s) URLs targeting public hostnames/IPs.
    Blocks localhost, .local/.internal, and private/loopback/link-local IP literals.
    """
    try:
        parsed = urlparse(url)
    except Exception:
        return False

    if parsed.scheme.lower() not in ("http", "https"):
        return False
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or host in _BLOCKED_HOSTNAMES:
        return False
    if host.endswith((".local", ".internal", ".localhost")):
        return False

    # Check raw IP literals (IPv4 / IPv6)
    try:
        ipaddress.ip_address(host)
        return _is_public_ip(host)
    except ValueError:
        # Domain name must contain at least one dot (reject single-label intranet hosts)
        return "." in host


async def _resolve_and_verify_public(url: str) -> bool:
    """Verify syntactic safety and ensure DNS does not resolve to private/internal IPs."""
    if not is_safe_public_url(url):
        return False
    host = (urlparse(url).hostname or "").strip()
    try:
        ipaddress.ip_address(host)
        return _is_public_ip(host)
    except ValueError:
        pass

    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, host, None, type=socket.SOCK_STREAM)
    except OSError:
        return False
    if not infos:
        return False
    return all(_is_public_ip(info[4][0]) for info in infos)


async def safe_get(
    client: httpx.AsyncClient,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    max_redirects: int = 6,
    max_bytes: int = 10_000_000,
) -> httpx.Response:
    """
    GET with hop-by-hop SSRF validation on redirects and a hard response size cap.
    """
    current = url
    for _ in range(max_redirects + 1):
        if not await _resolve_and_verify_public(current):
            raise ValueError(f"Blocked unsafe or non-public URL: {current}")

        async with client.stream("GET", current, headers=headers) as resp:
            if resp.status_code in (301, 302, 303, 307, 308):
                location = resp.headers.get("location")
                if not location:
                    await resp.aread()
                    return resp
                current = urljoin(current, location)
                continue

            content_length = resp.headers.get("content-length")
            if content_length and content_length.isdigit() and int(content_length) > max_bytes:
                raise ValueError(f"Response exceeds max size ({max_bytes} bytes)")

            chunks: list[bytes] = []
            total = 0
            async for chunk in resp.aiter_bytes():
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"Response stream exceeded max size ({max_bytes} bytes)")
                chunks.append(chunk)

            # Populate resp._content cleanly so resp.text / resp.json() / resp.content work
            resp._content = b"".join(chunks)
            return resp

    raise ValueError(f"Too many redirects fetching {url}")


def clean_url(url: str) -> str:
    """Strip common tracking query parameters while preserving essential post IDs."""
    try:
        parsed = urlparse(url)
    except Exception:
        return url
    if not parsed.query:
        return urlunparse(parsed._replace(fragment=""))
    kept = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in _TRACKING_PARAMS and not k.lower().startswith("utm_")
    ]
    return urlunparse(parsed._replace(query=urlencode(kept), fragment=""))


class TTLCache(Generic[T]):
    """Bounded in-memory TTL cache with per-key single-flight deduplication."""

    def __init__(self, *, max_items: int = 128, ttl_seconds: float = 300.0) -> None:
        self._max_items = max_items
        self._ttl = ttl_seconds
        self._store: OrderedDict[str, tuple[float, T]] = OrderedDict()
        self._inflight: dict[str, asyncio.Lock] = {}

    def get(self, key: str) -> T | None:
        entry = self._store.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        if time.monotonic() >= expires_at:
            self._store.pop(key, None)
            return None
        self._store.move_to_end(key)
        return value

    def set(self, key: str, value: T) -> None:
        now = time.monotonic()
        self._store[key] = (now + self._ttl, value)
        self._store.move_to_end(key)
        while len(self._store) > self._max_items:
            self._store.popitem(last=False)

    async def get_or_fetch(self, key: str, fetcher: Callable[[], Awaitable[T]]) -> T:
        cached = self.get(key)
        if cached is not None:
            return cached

        lock = self._inflight.setdefault(key, asyncio.Lock())
        try:
            async with lock:
                cached = self.get(key)
                if cached is not None:
                    return cached
                value = await fetcher()
                self.set(key, value)
                return value
        finally:
            # Clean up lock when nobody else is waiting so _inflight stays bounded
            if not lock.locked() and self._inflight.get(key) is lock:
                self._inflight.pop(key, None)


class CooldownTracker:
    """Bounded per-key cooldown to prevent link-spam bursts."""

    def __init__(self, *, cooldown_seconds: float = 3.0, max_keys: int = 1024) -> None:
        self._cooldown = cooldown_seconds
        self._max_keys = max_keys
        self._last_seen: OrderedDict[Any, float] = OrderedDict()

    def allow(self, key: Any) -> bool:
        if self._cooldown <= 0:
            return True
        now = time.monotonic()
        prev = self._last_seen.get(key)
        if prev is not None and (now - prev) < self._cooldown:
            return False
        self._last_seen[key] = now
        self._last_seen.move_to_end(key)
        while len(self._last_seen) > self._max_keys:
            self._last_seen.popitem(last=False)
        return True
