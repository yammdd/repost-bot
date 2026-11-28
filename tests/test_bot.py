"""Automated offline unit tests for repost-bot (stdlib unittest)."""

from __future__ import annotations

import asyncio
import io
import json
import re
import unittest
from pathlib import Path

from PIL import Image

import bot
from health import HealthServer
from http_utils import CooldownTracker, TTLCache, clean_url, is_safe_public_url
from media import DownloadedMedia, _fit_within_budget
from models import ExternalLink, MediaImage, PostData, PostStats
from providers import resolve_link
from providers.facebook import _avatar_size_hint, _find_higher_res_avatar
from providers.threads import _parse_html_sync as parse_threads_html

REPO_ROOT = Path(__file__).resolve().parent.parent


def _count_components(comps: list) -> int:
    total = 0
    for c in comps:
        total += 1
        if "components" in c:
            total += _count_components(c["components"])
        if "accessory" in c and isinstance(c["accessory"], dict):
            total += 1
    return total


def _sum_text_len(comps: list) -> int:
    total = 0
    for c in comps:
        if c.get("type") == 10 and isinstance(c.get("content"), str):
            total += len(c["content"])
        if "components" in c:
            total += _sum_text_len(c["components"])
    return total


class LinkResolutionTests(unittest.TestCase):
    def test_multi_platform_routing_wrappers_spoiler_and_video_skip(self) -> None:
        cases = [
            (
                "https://www.facebook.com/share/p/examplePost01/?fbclid=abc",
                False,
                "facebook",
                False,
            ),
            (
                "<https://www.facebook.com/share/p/examplePost02/>",
                False,
                "facebook",
                False,
            ),
            (
                "||https://x.com/example_user/status/1900000000000000001?s=20&t=abc||",
                False,
                "twitter",
                True,
            ),
            (
                "https://www.threads.com/@example_user/post/AbCdEfGhIjK",
                True,
                "threads",
                True,
            ),
            (
                "https://www.facebook.com/watchshop/posts/pfbid0example123",
                False,
                "facebook",
                False,
            ),
            (
                "https://x.com/watch_news/status/1900000000000000002",
                False,
                "twitter",
                False,
            ),
            (
                "https://bsky.app/profile/example.bsky.social/post/3abc123def456",
                False,
                "bluesky",
                False,
            ),
        ]
        for raw, spoiler_flag, expected_provider, expected_spoiler in cases:
            link, err = resolve_link(raw, spoiler=spoiler_flag)
            self.assertIsNone(err, f"Unexpected error for {raw}: {err}")
            assert link is not None
            self.assertEqual(link.provider, expected_provider)
            self.assertEqual(link.spoiler, expected_spoiler)

        # Video URLs skipped when skip_video=True
        for video_url in (
            "https://www.facebook.com/reel/1234567890123456/",
            "https://fb.watch/xyz123/",
        ):
            link, err = resolve_link(video_url, skip_video=True)
            self.assertIsNone(link)
            self.assertEqual(err, "video")

        # Invalid & unsupported URLs
        self.assertEqual(resolve_link("not-a-url"), (None, "invalid_url"))
        self.assertEqual(resolve_link("check https://x.com/a/status/1"), (None, "invalid_url"))
        self.assertEqual(
            resolve_link("https://fxtwitter.com/example_user/status/1900000000000000001"),
            (None, "unsupported"),
        )
        self.assertEqual(resolve_link("https://example.com/post/1"), (None, "unsupported"))


class SlashCommandSetupTests(unittest.TestCase):
    def test_repost_command_registered_without_message_content_intent(self) -> None:
        client = bot.RepostBot()
        self.assertFalse(client.intents.message_content)
        self.assertFalse(hasattr(client, "on_message"))

        cmd = client.tree.get_command("repost")
        self.assertIsNotNone(cmd)
        assert cmd is not None
        param_names = [p.name for p in cmd.parameters]
        self.assertEqual(param_names, ["url", "spoiler"])
        self.assertTrue(cmd.parameters[0].required)
        self.assertFalse(cmd.parameters[1].required)


class SecurityAndHttpUtilsTests(unittest.TestCase):
    def test_ssrf_url_guard(self) -> None:
        self.assertTrue(is_safe_public_url("https://www.facebook.com/share/p/abc/"))
        self.assertTrue(is_safe_public_url("https://8.8.8.8/image.png"))

        unsafe = [
            "http://127.0.0.1/admin",
            "http://localhost:8080/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/internal",
            "http://192.168.1.1/router",
            "http://[::1]/",
            "http://metadata.google.internal/",
            "http://intranet/file",
            "file:///etc/passwd",
            "ftp://example.com/a.jpg",
        ]
        for url in unsafe:
            self.assertFalse(is_safe_public_url(url), f"Should reject unsafe URL: {url}")

    def test_clean_url_strips_tracking_only(self) -> None:
        cleaned = clean_url(
            "https://www.facebook.com/photo/?fbid=123&set=a.456&fbclid=TRACK&utm_source=x#frag"
        )
        self.assertEqual(cleaned, "https://www.facebook.com/photo/?fbid=123&set=a.456")

    def test_ttl_cache_single_flight_and_eviction(self) -> None:
        async def _run() -> None:
            cache: TTLCache[int] = TTLCache(max_items=2, ttl_seconds=60.0)
            calls = 0

            async def slow_fetch() -> int:
                nonlocal calls
                calls += 1
                await asyncio.sleep(0.03)
                return 42

            r1, r2 = await asyncio.gather(
                cache.get_or_fetch("k1", slow_fetch),
                cache.get_or_fetch("k1", slow_fetch),
            )
            self.assertEqual((r1, r2, calls), (42, 42, 1))

            cache.set("k2", 2)
            cache.set("k3", 3)
            self.assertIsNone(cache.get("k1"))
            self.assertEqual(cache.get("k3"), 3)

        asyncio.run(_run())

    def test_cooldown_tracker(self) -> None:
        cd = CooldownTracker(cooldown_seconds=5.0, max_keys=2)
        self.assertTrue(cd.allow(100))
        self.assertFalse(cd.allow(100))
        self.assertTrue(cd.allow(200))


class MediaAndViewTests(unittest.TestCase):
    def test_smart_compression_respects_budget_without_generation_loss(self) -> None:
        items = []
        for i in range(2):
            im = Image.effect_noise((1200, 1200), 80).convert("RGB")
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            items.append(DownloadedMedia(filename=f"img_{i+1}.png", data=buf.getvalue()))

        fitted = _fit_within_budget(items, budget_bytes=900_000)
        self.assertEqual(len(fitted), 2)
        self.assertLessEqual(sum(len(x.data) for x in fitted), 900_000)

    def test_components_v2_payload_extreme_edge_cases(self) -> None:
        im = Image.new("RGB", (200, 200), (24, 119, 242))
        buf = io.BytesIO()
        im.save(buf, format="JPEG")
        jpg = buf.getvalue()

        huge_url = "https://www.facebook.com/example/posts/" + ("a" * 600)
        post = PostData(
            platform="facebook",
            source_url="https://www.facebook.com/share/p/short/",
            final_url=huge_url,
            permalink_url=huge_url,
            post_id="123",
            author_name="Bad ] [Fake](https://evil.test)\n@everyone",
            author_url="https://www.facebook.com/profile.php?id=123",
            group_name="Example [Group]",
            group_url="https://www.facebook.com/groups/example.group/",
            created_at_unix=1795834656,
            text="Ping @here! " + ("Long multi-paragraph post body text. " * 350),
            images=[MediaImage(url="https://example.com/1.jpg")] * 12,
            total_media_count=12,
            external_link=ExternalLink(
                url="https://example.com/article?id=1(2)",
                title="Title [inject](https://bad.test)",
            ),
            shared_post=PostData(
                platform="facebook",
                source_url="https://www.facebook.com/share/p/orig/",
                final_url="https://www.facebook.com/share/p/orig/",
                author_name="Original Author",
                created_at_unix=1795800000,
                text="Quoted post text. " * 200,
            ),
            stats=PostStats(reactions=1500, comments=42, shares=12),
        )

        dl_imgs = [DownloadedMedia(filename=f"img_{i}.jpg", data=jpg) for i in range(1, 10)]
        dl_avatar = DownloadedMedia(filename="avatar.jpg", data=jpg)

        view, files = bot.build_post_view(
            post,
            requester_id=999999999,
            downloaded_images=dl_imgs,
            downloaded_avatar=dl_avatar,
            spoiler=True,
        )

        self.assertTrue(view.has_components_v2())
        self.assertEqual(len(files), 10)

        comps = view.to_components()
        self.assertTrue(comps[0].get("spoiler"))
        self.assertLessEqual(_count_components(comps), 40)
        self.assertLessEqual(_sum_text_len(comps), 4000)

        serialized = json.dumps(comps, ensure_ascii=False)
        self.assertNotIn("@everyone", serialized)
        self.assertNotIn("@here", serialized)
        self.assertIn("https://www.facebook.com/share/p/short/", serialized)
        self.assertNotIn(huge_url, serialized)

    def test_facebook_avatar_upgrade_prefers_higher_res_same_file(self) -> None:
        tiny = (
            "https://scontent.example.fbcdn.net/v/t39.30808-1/12345678_n.jpg"
            "?stp=cp0_dst-jpg_tt6&cstp=mx2048x2048&ctp=s40x40&oh=00_TINY&oe=1234"
        )
        hd = (
            "https://scontent.example.fbcdn.net/v/t39.30808-1/12345678_n.jpg"
            "?stp=dst-jpg_tt6&cstp=mx2048x2048&ctp=s200x200&oh=00_HD&oe=1234"
        )
        other_user = (
            "https://scontent.example.fbcdn.net/v/t39.30808-1/99999999_n.jpg"
            "?stp=dst-jpg_tt6&ctp=s720x720&oh=00_OTHER&oe=1234"
        )
        tiny_esc = tiny.replace("/", "\\/")
        hd_esc = hd.replace("/", "\\/").replace("&", "\\u0026")
        other_esc = other_user.replace("/", "\\/")
        raw_html = f'{{"a":"{tiny_esc}","b":"{hd_esc}","c":"{other_esc}"}}'
        self.assertEqual(_avatar_size_hint(tiny), 40)
        self.assertEqual(_avatar_size_hint(hd), 200)
        self.assertEqual(
            _avatar_size_hint(
                "https://scontent.example.fbcdn.net/v/t39.30808-1/12345678_n.jpg?stp=cp0_dst-jpg_p50x50_tt6&oh=1"
            ),
            50,
        )
        self.assertEqual(_find_higher_res_avatar(tiny, raw_html), hd)

    def test_threads_parser_never_returns_wrong_recommended_post(self) -> None:
        html = """
        <html><head>
          <meta property="og:title" content="Target (@target) on Threads" />
          <meta property="og:description" content="Actual target post" />
        </head><body>
          <script type="application/json">
            {"thread_items":[{"post":{"code":"WRONG123","caption":{"text":"Unrelated explore post"},"user":{"username":"stranger"}}}]}
          </script>
        </body></html>
        """
        post = parse_threads_html(html, "https://www.threads.com/@target/post/WANTED99", "WANTED99")
        self.assertIsNotNone(post)
        assert post is not None
        self.assertEqual(post.extractor, "threads_opengraph_fallback")
        self.assertEqual(post.text, "Actual target post")


class HealthAndCopyHygieneTests(unittest.TestCase):
    def test_health_handler_reflects_readiness(self) -> None:
        class _DummyBot:
            def __init__(self, ready: bool) -> None:
                self._ready = ready
                self.guilds = [1, 2]
                self.latency = 0.042
                self._tasks = set()

            def is_ready(self) -> bool:
                return self._ready

        async def _run() -> None:
            starting = HealthServer(_DummyBot(ready=False))
            r1 = await starting._handle_healthz(None)  # type: ignore[arg-type]
            self.assertEqual(r1.status, 503)

            ready = HealthServer(_DummyBot(ready=True))
            r2 = await ready._handle_healthz(None)  # type: ignore[arg-type]
            self.assertEqual(r2.status, 200)
            body = json.loads(r2.text)
            self.assertEqual(body["status"], "ok")
            self.assertEqual(body["guilds"], 2)

        asyncio.run(_run())

    def test_docs_and_ui_copy_hygiene(self) -> None:
        """Enforce English-only docs/UI with no em/en-dashes, emojis, or exclamation UI strings."""
        checked_docs = [
            "README.md",
            "CONTRIBUTING.md",
            "CODING_STANDARDS.md",
            "PRIVACY.md",
            "TERMS.md",
            "SECURITY.md",
        ]
        emoji_re = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
        for rel in checked_docs:
            text = (REPO_ROOT / rel).read_text(encoding="utf-8")
            self.assertNotIn("\u2014", text, f"Em-dash found in {rel}")
            self.assertNotIn("\u2013", text, f"En-dash found in {rel}")
            self.assertIsNone(emoji_re.search(text), f"Decorative emoji found in {rel}")

        readme = (REPO_ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn(
            "https://discord.com/oauth2/authorize?client_id=1576127448100110507",
            readme,
        )

        bot_src = (REPO_ROOT / "bot.py").read_text(encoding="utf-8")
        self.assertNotIn("\u2014", bot_src, "Em-dash found in bot.py")
        self.assertNotIn("\u2013", bot_src, "En-dash found in bot.py")
        self.assertIsNone(emoji_re.search(bot_src), "Decorative emoji found in bot.py")

        for msg in list(bot._INVALID_LINK_MESSAGES.values()) + list(
            bot._CRAWL_ERROR_MESSAGES.values()
        ):
            self.assertNotIn("!", msg, f"Exclamation mark in bot UI copy: {msg}")


if __name__ == "__main__":
    unittest.main()
