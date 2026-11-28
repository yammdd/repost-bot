"""Provider contract so adding a new social platform is a single self-contained module."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Awaitable, Callable

import httpx

from models import PostData


@dataclass(frozen=True)
class PlatformProvider:
    name: str
    label: str
    color: int
    can_handle: Callable[[str], bool]
    is_video_url: Callable[[str], bool]
    fetch: Callable[[str, httpx.AsyncClient], Awaitable[PostData]]
