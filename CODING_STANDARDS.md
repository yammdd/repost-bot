# Coding Standards & Clean Code Rules

These standards keep `repost-bot` fast, predictable, secure, and easy to maintain without accumulating bloat.

---

## 1. Core Principles

- **Simplicity over features:** Every new option, flag, or provider carries ongoing maintenance cost. Only ship providers that work reliably without brittle login workarounds.
- **Strict module boundaries:** Keep extraction, networking, and image processing decoupled from `discord.py` so every layer is unit-testable offline.
  - `models.py`, `http_utils.py`, `media.py`, and `providers/` must not import `discord`.
  - `bot.py` owns Discord gateway events, interaction authorization, and Components V2 layout assembly.
- **Delete dead code:** Do not leave commented-out blocks, unused imports, or speculative wrappers.

---

## 2. Python Style & Typing

- Target **Python 3.11+** compatibility (CI tests both 3.11 and 3.13).
- Start every module with `from __future__ import annotations`.
- Type-annotate function signatures and non-trivial attributes using modern built-in generics (`list[str]`, `dict[str, Any]`, `str | None`).
- Use `logging.getLogger(__name__)` with `%s` formatting rather than f-strings inside log calls.
- Never swallow exceptions silently unless handling expected benign Discord race conditions (such as `discord.NotFound` when a source message was deleted mid-fetch).

---

## 3. Async & Discord.py Rules

- **Never block the event loop:** Offload BeautifulSoup HTML parsing, DNS lookups, and Pillow image compression/validation to worker threads via `asyncio.to_thread`.
- **Track background tasks:** Store `asyncio.create_task` handles in a set with a done callback and cancel them cleanly in `close()`.
- **Prevent accidental pings:** Always pass `allowed_mentions=discord.AllowedMentions.none()` and sanitize `@everyone` / `@here` in scraped text.
- **Authorize interactions at execution time:** Verify requester ID or `manage_messages` permission on every `Delete` button click before deleting a message.
- **Respect Components V2 limits:** Keep total `TextDisplay` characters strictly under 4,000 (budgeted at 3,900), Link Button URLs under 512 chars, total components under 40, and total attachments at most 10 (under 8.5 MB combined).

---

## 4. Security Invariants (Non-Negotiable)

Any PR that weakens these invariants will be rejected:

1. **SSRF protection on all fetches:** Every HTTP request and redirect hop must validate public IP resolution via `http_utils.safe_get`.
2. **Bounded streaming reads:** Never buffer arbitrary remote responses without upfront and mid-stream byte caps (`10 MB` HTML, `15 MB` per image).
3. **Decompression-bomb guard:** Keep `Image.MAX_IMAGE_PIXELS` bounded before decoding untrusted images.
4. **Markdown link safety:** Escape Markdown syntax characters in untrusted author names, group names, and link titles, and sanitize URLs before interpolation.
5. **No secrets in git:** Never commit `.env`, Discord tokens, or session cookies.

---

## 5. UI, Language, and Copy Discipline

- **100% English repo and bot UI:** All code, comments, commit messages, docs, tests, buttons, labels, and error strings live in plain English.
- **Minimalist copy hygiene (enforced in tests):**
  - No exclamation marks (`!`) in bot UI labels or error messages.
  - No em-dashes (`\u2014`) or en-dashes (`\u2013`) in UI copy or documentation.
  - No decorative emojis in bot UI labels, buttons, or footers.
  - Focus all descriptions strictly on `repost-bot` and its text-and-image rendering scope.

---

## 6. Testing Standards

- Every bug fix must include an offline regression test in `tests/`.
- All tests in `tests/` must run 100% offline with zero live network calls.
- Keep copy-hygiene and Components V2 limit tests green on every change.

---

## 7. Deployment Rules

- **Railway Dockerfile rules:** Do not add `VOLUME` or `HEALTHCHECK` instructions inside `Dockerfile` (Railway's build validator rejects them). Health probing belongs in `railway.toml` and `docker-compose.yml`, served by `health.py` on `HEALTH_PORT` (with `PORT` fallback).
- **Non-root container:** Run the container process as unprivileged `botuser` (UID `10001`).
