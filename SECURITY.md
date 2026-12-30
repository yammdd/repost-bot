# Security Policy

## Core Security Guarantees

`repost-bot` runs on Cloudflare Workers and processes untrusted URLs and remote media submitted via Discord interactions. Every path enforces these boundaries:

- **Discord Ed25519 verification:** Incoming POST requests to `/` and `/interactions` are verified against `DISCORD_PUBLIC_KEY` on the raw body bytes using Web Crypto `Ed25519` before JSON parsing.
- **SSRF protection:** All outbound HTTP calls and redirect hops pass through `src/http.ts` (`safeFetch` / `safeHead`), allowing only public `http://` and `https://` targets and blocking loopback, RFC1918, CGNAT, link-local, ULA, multicast, reserved, metadata, single-label intranet, and credentialed URLs.
- **Bounded streaming reads:** API/HTML/image/video downloads enforce both upfront `Content-Length` checks and mid-stream byte counters plus hard timeouts (`AbortSignal.timeout`).
- **HMAC-signed zero-copy media proxy:** `/m/*` requires a valid, unexpired HMAC-SHA256 signature (constant-time hex check), restricts upstream hosts to an explicit CDN allowlist (plus Worker-signed Bluesky PDS blob endpoints and optional `COBALT_API_URL` host), and sets `X-Content-Type-Options: nosniff`.
- **Safe Discord output:** All responses use `allowed_mentions: { parse: [] }`, neutralize `@everyone` and `@here`, escape Markdown labels, validate Link Button URLs, and wrap sensitive/NSFW posts in spoilers.
- **BYOK AI translation vault (`src/security/vault.ts`):** When D1 (`DB`) and `VAULT_MASTER_KEY` are configured, user/server API keys and endpoint URLs are encrypted with **AES-256-GCM** using **HKDF-SHA256** key derivation and per-scope AAD binding (`repost-bot-v1-scope-<scopeId>`). Credentials are write-only and `/status` never exposes API keys or endpoint hosts.
- **AI endpoint SSRF & redaction (`src/security/ssrf.ts`, `src/security/redactor.ts`):** Custom LLM endpoints must use `https://`, cannot contain credentials/queries/fragments, cannot target private/local/single-label/numeric-IP hosts, and strip `Authorization`/`Cookie` headers on cross-origin redirects. Error strings and logs redact Bearer tokens, known API key formats, and raw secrets.
- **Prompt-injection isolation (`src/llm/translator.ts`):** Third-party post text is enclosed in `<untrusted_post_json>` tags and treated strictly as data; translated outputs are re-sanitized before rendering.
- **Minimal access:** No Discord Gateway connection and no `MESSAGE CONTENT INTENT`. D1 is only used when optional AI translation is enabled.

## Reporting a Vulnerability

Please report security vulnerabilities, SSRF bypasses, signature bypasses, or proxy abuse vectors privately via **GitHub Security Advisories** instead of opening a public issue.
