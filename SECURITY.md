# Security Policy

## Core Security Guarantees

`repost-bot` fetches untrusted URLs and remote media submitted through `/repost`. Every extraction and rendering path enforces the following boundaries:

- **SSRF protection:** All outbound HTTP requests and redirect hops pass through `http_utils.safe_get`, enforcing `http://` or `https://` schemes, rejecting `localhost` and internal host suffixes, and verifying DNS resolution targets only public IP addresses.
- **Bounded streaming downloads:** HTML responses are capped at 10 MB and individual images at 15 MB during streaming before full payload buffering.
- **Image safety:** Pillow enforces a 40-megapixel decompression limit (`Image.MAX_IMAGE_PIXELS`), validates image headers off the event loop, and performs resizing/compression on worker threads.
- **Safe Discord output:** All bot responses pass `allowed_mentions=discord.AllowedMentions.none()`, neutralize `@everyone` and `@here`, escape Markdown link labels, validate URLs, and stay strictly within Discord Components V2 character and attachment limits.
- **Minimal gateway access & zero persistent storage:** The bot does not request `MESSAGE CONTENT INTENT` and never writes Discord messages, user metadata, or scraped images to disk.

## Reporting a Vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities, SSRF bypasses, denial-of-service vectors, or permission bypasses.

Instead, report the issue privately using **GitHub Security Advisories** (Repository **Security** tab > **Report a vulnerability**) or contact the repository maintainer directly.

Include:
- Affected file or provider
- Minimal reproduction steps or proof of concept
- Potential impact and any suggested fix

We will acknowledge reports promptly and coordinate a fix before public disclosure.
