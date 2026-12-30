# Coding Standards & Clean Code Rules

These standards keep `repost-bot` fast, secure, dependency-free, and reliable on the Cloudflare Workers Free Tier.

## 1. Core Principles

- **Zero runtime npm dependencies:** Only native Web APIs (`fetch`, `crypto.subtle`, `FormData`, `Blob`, `URL`, `AbortSignal.timeout`) may be imported in `src/`. Development/test tooling lives strictly in `devDependencies`.
- **Stay within Workers Free Tier limits:** Keep parsing lightweight (avoid DOM libraries like cheerio/jsdom so CPU stays under 10 ms/request) and stream heavy videos zero-copy via `src/proxy.ts`.
- **Strict module boundaries:** Each social platform lives in a single self-contained file under `src/providers/` implementing `PlatformProvider` and registered in `src/providers/index.ts`.

## 2. TypeScript Style

- Strict mode enabled (`strict: true`, `noUnusedLocals`, `noUnusedParameters`, `verbatimModuleSyntax`).
- Use explicit `.js` extensions on relative ESM imports.
- Prefer explicit typed error reasons via `CrawlError` instead of silent failure swallowing on top-level handlers.

## 3. Security Invariants (Non-Negotiable)

1. **Ed25519 signature verification first:** Always verify `X-Signature-Ed25519` + `X-Signature-Timestamp` on the raw request body text before parsing JSON.
2. **SSRF protection on all outbound fetches:** Use `safeFetch`/`safeHead` (hop-by-hop redirect validation against private/loopback/link-local/CGNAT/ULA/reserved IPs + streaming byte cap + timeout).
3. **Signed media proxy allowlist:** `/m/*` requests must pass constant-time HMAC-SHA256 verification, expiration check, SSRF guard, and CDN host allowlist (`isAllowedProxyUrl`).
4. **Safe Discord output:** Set `allowed_mentions: { parse: [] }`, neutralize `@everyone`/`@here`, escape Markdown link labels, auto-spoiler NSFW posts, and stay strictly inside Components V2 limits (`<= 3900` text chars, `<= 40` components, `<= 10` gallery items, `<= 512` button URL chars).
5. **BYOK AI translation safety:** Encrypt API keys and endpoint URLs with AES-256-GCM + HKDF-SHA256 and per-scope AAD (`src/security/vault.ts`), validate endpoints with `validateEndpointUrl`/`safeEndpointFetch` (`src/security/ssrf.ts`), redact secrets before logging or replying (`src/security/redactor.ts`), never expose keys or endpoint hosts in `/status`, and isolate untrusted post text in `<untrusted_post_json>` tags.
6. **No secrets in git:** Never commit `.dev.vars`, `.env`, tokens, signing keys, master keys, or cookies.

## 4. Testing Standards

- All tests in `tests/` must run 100% offline with zero live network calls.
- Run `npm run typecheck`, `npm test`, and `npx wrangler deploy --dry-run --outdir dist` before merging.
