"""Shared data models for social media post extraction."""

from __future__ import annotations

from dataclasses import dataclass, field


class CrawlError(Exception):
    """Raised when a post cannot be fetched or parsed."""

    def __init__(self, message: str, reason: str = "error") -> None:
        super().__init__(message)
        self.reason = reason


@dataclass
class MediaImage:
    url: str
    width: int | None = None
    height: int | None = None
    alt: str | None = None
    media_id: str | None = None


@dataclass
class ExternalLink:
    url: str
    title: str | None = None
    source: str | None = None


@dataclass
class PostStats:
    reactions: int | None = None
    comments: int | None = None
    shares: int | None = None
    views: int | None = None


@dataclass
class PostData:
    platform: str  # "facebook", "twitter", ...
    source_url: str
    final_url: str
    permalink_url: str | None = None
    post_id: str | None = None
    author_name: str | None = None
    author_handle: str | None = None
    author_url: str | None = None
    author_avatar: str | None = None
    group_name: str | None = None
    group_url: str | None = None
    created_at_unix: int | None = None
    created_at_iso: str | None = None
    text: str | None = None
    images: list[MediaImage] = field(default_factory=list)
    total_media_count: int | None = None
    has_video: bool = False
    external_link: ExternalLink | None = None
    shared_post: PostData | None = None
    stats: PostStats = field(default_factory=PostStats)
    extractor: str = ""

    @property
    def best_url(self) -> str:
        return self.permalink_url or self.final_url or self.source_url
