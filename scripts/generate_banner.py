"""Procedural editorial-studio Discord profile banner for repost-bot (100% pure code).

Target spec:
- Discord Bot Profile Banner ratio: 17:6 (rendered at 2x HiDPI: 1360x480 px, minimum 680x240 px)
- Safe-zone aware: keeps bottom-left quiet for Discord's circular avatar overlay
- Original daylight-slate studio graphic system matching assets/bot-avatar.svg (viewfinder crop
  brackets, crisp geometric grid, cobalt accent strip, and Components V2 gallery card schematic)

Usage:
    python scripts/generate_banner.py
"""

from __future__ import annotations

from pathlib import Path


def build_banner_svg() -> str:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" width="1360" height="480" viewBox="0 0 1360 480" role="img" aria-label="repost-bot Discord profile banner">
  <defs>
    <linearGradient id="bg-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#111620" />
      <stop offset="58%" stop-color="#171E2C" />
      <stop offset="100%" stop-color="#1D273B" />
    </linearGradient>
    <linearGradient id="card-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#20293B" />
      <stop offset="100%" stop-color="#192130" />
    </linearGradient>
    <pattern id="grid-pat" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#2B374E" stroke-width="1" opacity="0.42" />
    </pattern>
    <filter id="card-shadow" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#050810" flood-opacity="0.52" />
    </filter>
    <filter id="grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.80" numOctaves="2" seed="11" result="noise" />
      <feColorMatrix type="saturate" values="0" in="noise" result="mono" />
      <feComponentTransfer in="mono" result="faint">
        <feFuncA type="linear" slope="0.022" />
      </feComponentTransfer>
      <feBlend in="SourceGraphic" in2="faint" mode="overlay" />
    </filter>
  </defs>

  <g filter="url(#grain)">
    <!-- Architectural matte slate studio canvas -->
    <rect width="1360" height="480" fill="url(#bg-grad)" />
    <rect width="1360" height="480" fill="url(#grid-pat)" />

    <!-- Top cobalt editorial rule -->
    <rect x="0" y="0" width="1360" height="6" fill="#2563EB" />

    <!-- Subtle viewfinder crop marks framing the composition -->
    <g stroke="#3B82F6" stroke-width="3" stroke-linecap="round" fill="none" opacity="0.55">
      <path d="M 46,74 L 46,44 L 76,44" />
      <path d="M 1314,74 L 1314,44 L 1284,44" />
      <path d="M 1314,406 L 1314,436 L 1284,436" />
    </g>

    <!-- Diagonal crisp editorial split accent on right backdrop -->
    <polygon points="820,6 1360,6 1360,480 720,480" fill="#1E2A42" opacity="0.55" />
    <line x1="820" y1="6" x2="720" y2="480" stroke="#2D3D5C" stroke-width="1.5" />

    <!-- Center-left typography (positioned clear of Discord's bottom-left avatar overlay) -->
    <g transform="translate(332, 128)">
      <!-- Crisp photo-card emblem -->
      <g transform="translate(0, 2)">
        <rect x="0" y="0" width="54" height="56" rx="10" fill="#1D2638" stroke="#3B82F6" stroke-width="2" />
        <clipPath id="emblem-clip"><rect x="0" y="0" width="54" height="56" rx="10" /></clipPath>
        <rect x="0" y="0" width="7" height="56" fill="#2563EB" clip-path="url(#emblem-clip)" />
        <rect x="14" y="12" width="22" height="5" rx="2.5" fill="#F3F6FA" />
        <rect x="14" y="22" width="32" height="24" rx="4" fill="#111724" stroke="#364869" stroke-width="1.4" />
        <circle cx="38" cy="29" r="3" fill="#3B82F6" />
        <path d="M 15 45 L 26 33 L 34 40 L 39 36 L 45 45 Z" fill="#2A3A58" />
      </g>

      <text x="72" y="46" fill="#F4F7FB" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="54" font-weight="800" letter-spacing="-1.4">repost-bot</text>
      <text x="2" y="92" fill="#9FB0C9" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="21" font-weight="500">Clean text and image post cards for Discord.</text>

      <!-- Platform chips -->
      <g transform="translate(0, 122)">
        <rect x="0" y="0" width="102" height="32" rx="6" fill="#1A2233" stroke="#32415E" stroke-width="1.4" />
        <text x="51" y="21" text-anchor="middle" fill="#DBE7F8" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">Facebook</text>

        <rect x="114" y="0" width="46" height="32" rx="6" fill="#1A2233" stroke="#32415E" stroke-width="1.4" />
        <text x="137" y="21" text-anchor="middle" fill="#DBE7F8" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">X</text>

        <rect x="172" y="0" width="88" height="32" rx="6" fill="#1A2233" stroke="#32415E" stroke-width="1.4" />
        <text x="216" y="21" text-anchor="middle" fill="#DBE7F8" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">Threads</text>

        <rect x="272" y="0" width="88" height="32" rx="6" fill="#1A2233" stroke="#32415E" stroke-width="1.4" />
        <text x="316" y="21" text-anchor="middle" fill="#DBE7F8" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">Bluesky</text>
      </g>
    </g>

    <!-- Right side: stacked Components V2 gallery card graphic -->
    <g transform="translate(866, 98)">
      <rect x="22" y="-16" width="388" height="280" rx="14" fill="#171F30" stroke="#2A3752" stroke-width="1.5" transform="rotate(2.2 216 124)" />
      <g filter="url(#card-shadow)">
        <rect x="0" y="0" width="396" height="278" rx="14" fill="url(#card-grad)" stroke="#354666" stroke-width="1.5" />
        <clipPath id="card-clip"><rect x="0" y="0" width="396" height="278" rx="14" /></clipPath>
        <rect x="0" y="0" width="7" height="278" fill="#2563EB" clip-path="url(#card-clip)" />

        <!-- Header row -->
        <rect x="26" y="24" width="154" height="12" rx="6" fill="#F2F6FC" />
        <rect x="26" y="45" width="108" height="8" rx="4" fill="#7B8EAD" />
        <rect x="332" y="20" width="40" height="40" rx="9" fill="#283652" stroke="#425880" stroke-width="1.4" />

        <!-- Body lines -->
        <rect x="26" y="74" width="290" height="8" rx="4" fill="#C9D6EA" />
        <rect x="26" y="92" width="218" height="8" rx="4" fill="#8C9EBA" />

        <!-- 3-image MediaGallery schematic -->
        <g transform="translate(26, 116)">
          <rect x="0" y="0" width="198" height="104" rx="8" fill="#111724" stroke="#314160" stroke-width="1.2" />
          <circle cx="154" cy="30" r="12" fill="#3B82F6" />
          <path d="M 1 103 L 70 46 L 128 80 L 160 58 L 197 103 Z" fill="#273859" />

          <rect x="206" y="0" width="140" height="48" rx="7" fill="#111724" stroke="#314160" stroke-width="1.2" />
          <path d="M 207 47 L 256 18 L 298 36 L 322 22 L 345 47 Z" fill="#2B3E62" />

          <rect x="206" y="56" width="140" height="48" rx="7" fill="#111724" stroke="#314160" stroke-width="1.2" />
          <circle cx="242" cy="74" r="6" fill="#3EC2AE" opacity="0.9" />
          <path d="M 207 103 L 280 74 L 345 103 Z" fill="#233352" />
        </g>

        <!-- Action buttons schematic -->
        <line x1="26" y1="234" x2="372" y2="234" stroke="#2D3C58" stroke-width="1.2" />
        <rect x="26" y="246" width="84" height="20" rx="5" fill="#2F3F5E" />
        <rect x="118" y="246" width="54" height="20" rx="5" fill="#2F3F5E" />
      </g>
    </g>
  </g>
</svg>
"""
    return svg


def _render_png(svg_path: Path, png_path: Path, width: int, height: int) -> None:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright not installed; skipping PNG render (SVG written).")
        return

    with sync_playwright() as p:
        browser = None
        for ch in ("chrome", "msedge", None):
            try:
                browser = p.chromium.launch(channel=ch) if ch else p.chromium.launch()
                break
            except Exception:
                continue
        if browser is None:
            print("No Chromium browser found; skipping PNG render.")
            return
        page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        page.set_content(
            f'<html><body style="margin:0;padding:0;overflow:hidden;">'
            f'{svg_path.read_text(encoding="utf-8")}</body></html>',
            wait_until="load",
        )
        page.screenshot(path=str(png_path))
        browser.close()


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    svg_out = repo_root / "assets" / "bot-banner.svg"
    png_out = repo_root / "assets" / "bot-banner.png"
    svg_out.parent.mkdir(parents=True, exist_ok=True)

    svg_text = build_banner_svg()
    svg_out.write_text(svg_text, encoding="utf-8")
    print(f"Wrote {svg_out} ({len(svg_text):,} bytes)")

    _render_png(svg_out, png_out, 1360, 480)
    if png_out.exists():
        print(f"Wrote {png_out} ({png_out.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
