#!/usr/bin/env python3
"""
CLI utility for testing post extraction across supported platforms without Discord.

Usage:
    python cli.py "https://www.facebook.com/share/p/..."
    python cli.py "https://x.com/X/status/20" --json
    python cli.py "https://www.threads.com/@user/post/..."
    python cli.py "https://bsky.app/profile/handle/post/..." --download ./downloads
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from dataclasses import asdict
from pathlib import Path
from typing import Any

from http_utils import create_http_client
from media import download_post_media
from models import CrawlError, PostData
from providers import match_provider
from providers.facebook import crawl_facebook_post


def _print_post(post: PostData, indent: str = "") -> None:
    if not indent:
        print(f"\n{'=' * 72}")
        print(f"Platform  : {post.platform} (extractor: {post.extractor})")
        print(f"Source URL: {post.source_url}")
        if post.permalink_url:
            print(f"Permalink : {post.permalink_url}")
    handle = f" ({post.author_handle})" if post.author_handle else ""
    print(f"{indent}Author    : {post.author_name or '(unknown)'}{handle} -> {post.author_url or '-'}")
    if post.group_name:
        print(f"{indent}Group     : {post.group_name} ({post.group_url or '-'})")
    if post.author_avatar:
        print(f"{indent}Avatar    : {post.author_avatar[:90]}...")
    print(f"{indent}Time      : {post.created_at_iso or '(unknown)'} (unix={post.created_at_unix})")
    print(
        f"{indent}Stats     : reactions={post.stats.reactions} | "
        f"comments={post.stats.comments} | shares={post.stats.shares}"
        + (f" | views={post.stats.views}" if post.stats.views is not None else "")
    )
    print(
        f"{indent}Media     : {len(post.images)} image(s) extracted "
        f"(total_count={post.total_media_count}) | has_video={post.has_video}"
    )
    if post.external_link:
        print(f"{indent}Ext Link  : {post.external_link.title or ''} -> {post.external_link.url}")
    print(f"{indent}--- Text ---")
    print(f"{indent}{post.text or '(no text)'}")
    if post.images:
        print(f"{indent}--- Images ---")
        for i, img in enumerate(post.images, start=1):
            dims = f"{img.width}x{img.height}" if img.width and img.height else "?x?"
            print(f"{indent}  [{i}] ({dims}) {img.url[:110]}...")
    if post.shared_post:
        print(f"{indent}--- Reposted / Quoted ---")
        _print_post(post.shared_post, indent=indent + "  ")


async def _run(args: argparse.Namespace) -> int:
    exit_code = 0
    results: list[dict[str, Any]] = []

    async with create_http_client() as client:
        for url in args.urls:
            try:
                provider = match_provider(url)
                if provider is None:
                    raise CrawlError(f"Unsupported URL: {url}", reason="unsupported")

                if provider.name == "facebook" and args.debug_dump is not None:
                    post = await crawl_facebook_post(url, client, debug_dump=args.debug_dump)
                else:
                    post = await provider.fetch(url, client)

                if args.json:
                    results.append(asdict(post))
                else:
                    _print_post(post)
                    if args.download and post.images:
                        args.download.mkdir(parents=True, exist_ok=True)
                        imgs, _ = await download_post_media(post.images, client=client)
                        print("--- Downloaded ---")
                        prefix = post.post_id or post.platform
                        for item in imgs:
                            out = args.download / f"{prefix}_{item.filename}"
                            out.write_bytes(item.data)
                            print(f"  Saved {out} ({len(item.data) / 1024:.1f} KB)")
            except CrawlError as exc:
                exit_code = 1
                if args.json:
                    results.append({"source_url": url, "error": str(exc), "reason": exc.reason})
                else:
                    print(f"\n[ERROR] ({exc.reason}) {url}\n  -> {exc}", file=sys.stderr)
            except Exception as exc:
                exit_code = 1
                if args.json:
                    results.append({"source_url": url, "error": str(exc), "reason": "unexpected"})
                else:
                    print(f"\n[ERROR] {url}\n  -> {type(exc).__name__}: {exc}", file=sys.stderr)

    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
    return exit_code


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(
        description="Inspect extracted post data from Facebook, X, Threads, and Bluesky."
    )
    parser.add_argument("urls", nargs="+", help="One or more public post URLs")
    parser.add_argument("--json", action="store_true", help="Output extracted data as JSON")
    parser.add_argument(
        "--download",
        type=Path,
        default=None,
        help="Optional directory to download extracted images",
    )
    parser.add_argument(
        "--debug-dump",
        type=Path,
        default=None,
        help="Optional file path to dump raw matched Facebook Story JSON",
    )
    return asyncio.run(_run(parser.parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
