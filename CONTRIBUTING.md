# Contributing Guide

This document defines how we plan work, branch, commit, open pull requests, and ship changes to `repost-bot`. Keep changes small, focused, dependency-free, and easy to review.

## 1. Workflow Overview

1. **Align first:** Open or claim a GitHub Issue before writing code for anything larger than a small typo or bug fix.
2. **Sync `main`:** Always branch from an up-to-date `main`.
3. **Work on a short-lived branch:** Keep each branch focused on one logical change (one provider, one bug fix, or one refactor).
4. **Verify locally:** Run TypeScript typechecking, the offline Vitest suite, and a Wrangler bundle dry-run before pushing.
5. **Open a Pull Request:** Fill out the PR template, keep the diff focused, and wait for CI (Node.js 22) to pass.
6. **Squash and merge:** Use **Squash and merge** so `main` stays linear and easy to revert, then delete the merged branch.

```bash
git checkout main
git pull origin main
git checkout -b feat/short-description
```

## 2. Branch Naming

Use lowercase `kebab-case` with a clear prefix:

| Prefix | Use for | Example |
| :--- | :--- | :--- |
| `feat/` | New platform provider or user-facing capability | `feat/bilibili-provider` |
| `fix/` | Bug fixes | `fix/threads-video-selection` |
| `refactor/` | Internal cleanup without behavior change | `refactor/media-budget` |
| `docs/` | Documentation, assets, and templates | `docs/workers-setup` |
| `test/` | Test additions or fixture cleanup | `test/proxy-range-cases` |
| `chore/` | Dev tooling, CI, or Wrangler config | `chore/bump-wrangler` |

## 3. Commit Messages (Conventional Commits)

Follow [Conventional Commits](https://www.conventionalcommits.org/) in plain English:

```text
<type>(<optional-scope>): <imperative lowercase summary>
```

**Allowed types:** `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`

## 4. Local Verification

Before opening a PR, verify that all automated checks pass locally:

```bash
npm run typecheck
npm test
npx wrangler deploy --dry-run --outdir dist
```

Verify `git status` never includes `.dev.vars`, `.env`, `dist/`, `node_modules/`, or temporary scratch files.

## 5. Adding a Platform Provider

1. Create `src/providers/<platform>.ts` implementing `PlatformProvider` (`name`, `label`, `color`, `domainsSummary`, `supportsVideo`, `canHandle`, `fetch`) using `src/http.ts` (`safeFetch` / `safeHead`).
2. Register the provider in `PROVIDERS` inside `src/providers/index.ts`.
3. Add any required CDN host suffixes to `ALLOWED_PROXY_SUFFIXES` inside `src/proxy.ts`.
4. Add offline synthetic unit tests in `tests/providers.test.ts` covering URL matching, parsing edge cases, and video/image selection.

## 6. Repository Map

| Path | Responsibility |
| :--- | :--- |
| `src/index.ts` | Cloudflare Worker entrypoint: `/healthz`, `/m/*` proxy route, Discord Ed25519 HTTP Interactions (`/repost`, `/supported`, Message Context Menu `Repost`, `Delete` button) |
| `src/discord.ts` | Native Web Crypto Ed25519 verification, Components V2 payload builder, Webhook REST helpers |
| `src/http.ts` | Hop-by-hop SSRF-guarded `safeFetch`/`safeHead`, URL cleaner, lightweight HTML/JSON scanners |
| `src/media.ts` | Magic-byte detectors and dual-mode HQ image / 1080p video preparer (attachments + signed proxy fallback) |
| `src/proxy.ts` | HMAC-SHA256 signed zero-copy media stream proxy with CDN host allowlist and `Range` forwarding |
| `src/types.ts` | Shared `Env`, `PostData`, `MediaImage`, `MediaVideo`, `CrawlError`, and `PlatformProvider` types |
| `src/providers/` | Registry (`index.ts`) and 11 platform extractors (`twitter`, `tiktok`, `instagram`, `facebook`, `threads`, `reddit`, `bluesky`, `pixiv`, `twitch`, `tumblr`, `youtube`) |
| `src/scripts/` | Local utilities: `register-commands.ts` and `inspect.ts` |
| `tests/` | Offline Vitest unit tests covering Ed25519, SSRF, proxy signing/streaming, all 11 providers, Components V2 limits, and Worker routing |

Read [CODING_STANDARDS.md](CODING_STANDARDS.md) before writing code and [SECURITY.md](SECURITY.md) when modifying verification, HTTP, proxy, or permission paths.
