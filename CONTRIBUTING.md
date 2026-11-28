# Contributing Guide

This document defines how we plan work, branch, commit, open pull requests, and ship changes to `repost-bot`. Keep changes small, focused, and easy to review.

> **Production deploy note:** `main` auto-deploys to Railway on every push or merge. Never push untested code directly to `main`.

---

## 1. Workflow Overview

1. **Align first:** Open or claim a GitHub Issue before writing code for anything larger than a small typo or bug fix.
2. **Sync `main`:** Always branch from an up-to-date `main`.
3. **Work on a short-lived branch:** Keep each branch focused on one logical change (one provider, one bug fix, or one refactor).
4. **Verify locally:** Run bytecode compilation and the full offline test suite before pushing.
5. **Open a Pull Request:** Fill out the PR template, keep the diff focused, and wait for CI (Python 3.11 and 3.13) to pass.
6. **Squash and merge:** Use **Squash and merge** so `main` stays linear and easy to revert, then delete the merged branch.

```bash
git checkout main
git pull origin main
git checkout -b feat/short-description
```

---

## 2. Branch Naming

Use lowercase `kebab-case` with a clear prefix:

| Prefix | Use for | Example |
| :--- | :--- | :--- |
| `feat/` | New platform provider or user-facing capability | `feat/mastodon-provider` |
| `fix/` | Bug fixes | `fix/facebook-album-count` |
| `refactor/` | Internal cleanup without behavior change | `refactor/provider-registry` |
| `docs/` | Documentation, assets, and templates | `docs/railway-setup` |
| `test/` | Test additions or fixture cleanup | `test/ssrf-redirect-cases` |
| `chore/` | Dependencies, CI, Docker, or Railway config | `chore/bump-discord-py` |

---

## 3. Commit Messages (Conventional Commits)

Follow [Conventional Commits](https://www.conventionalcommits.org/) in plain English:

```text
<type>(<optional-scope>): <imperative lowercase summary>
```

**Allowed types:** `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`

**Common scopes:** `bot`, `core`, `providers`, `facebook`, `twitter`, `threads`, `bluesky`, `media`, `security`, `deploy`, `ci`

**Good examples:**
- `fix(threads): match exact shortcode instead of first feed item`
- `feat(providers): add Bluesky public thread extractor`
- `test(security): cover private IPv6 SSRF rejection`

---

## 4. Local Verification

Before opening a PR, verify that all automated checks pass locally:

```bash
python -m compileall -q bot.py cli.py health.py http_utils.py media.py models.py providers tests
python -m unittest discover -s tests -v
```

Verify `git status` never includes `.env`, `downloads/`, or temporary scratch files.

---

## 5. Adding a Platform Provider

1. Create `providers/<platform>.py` with `can_handle`, `is_video_url`, and an async `fetch(url, client) -> PostData` using `http_utils.safe_get`.
2. Export `PROVIDER = PlatformProvider(...)` with its name, display label, and accent color.
3. Register `PROVIDER` in `PROVIDERS` inside `providers/__init__.py`.
4. Add offline unit tests in `tests/test_bot.py` covering URL matching, parsing edge cases, and video detection.

---

## 6. Repository Map

| Path | Responsibility |
| :--- | :--- |
| `bot.py` | Discord client lifecycle, `/repost` slash command, persistent Delete handler, Components V2 card builder |
| `cli.py` | Standalone CLI inspector for testing extraction and image downloads offline from Discord |
| `health.py` | `GET /healthz` readiness server for Railway and Docker |
| `http_utils.py` | Shared `httpx.AsyncClient` factory, hop-by-hop SSRF guard, URL cleaner, single-flight TTL cache, per-user cooldown |
| `media.py` | Streaming image downloader, PIL pixel guard, and threaded Discord upload-budget compression |
| `models.py` | Shared `PostData`, `MediaImage`, `ExternalLink`, `PostStats`, and `CrawlError` types |
| `providers/` | Provider contract (`base.py`), registry (`__init__.py`), and platform extractors (`facebook.py`, `twitter.py`, `threads.py`, `bluesky.py`) |
| `scripts/` | Procedural asset generators (`generate_avatar.py`, `generate_banner.py`, `generate_preview.py`) |
| `tests/` | Offline unit tests covering routing, SSRF, caching, compression, Components V2 limits, and copy hygiene |

Read [CODING_STANDARDS.md](CODING_STANDARDS.md) before writing code and [SECURITY.md](SECURITY.md) when modifying HTTP, parsing, or permission paths.
