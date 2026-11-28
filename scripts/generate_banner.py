"""Procedural sunlit editorial studio Discord profile banner for repost-bot (100% pure Python SVG).

Target spec:
- Discord Bot Profile Banner ratio: 17:6 (rendered at 2x HiDPI: 1360x480 px, minimum 680x240 px)
- Safe-zone aware: keeps bottom-left light and calm so Discord's circular avatar blends seamlessly
- Palette and lighting matched directly to assets/bot-avatar.svg (bright daylight architectural
  studio wall, diagonal morning sunlight shafts, deep navy-slate ink, cobalt hairpin accent,
  frosted Discord Components V2 card preview on the right, and risograph paper micro-grain)

Usage:
    python scripts/generate_banner.py
"""

from __future__ import annotations

from pathlib import Path


def build_banner_svg() -> str:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" width="1360" height="480" viewBox="0 0 1360 480" role="img" aria-label="repost-bot sunlit studio Discord profile banner">
  <defs>
    <!-- Sunlit Daylight Architectural Studio Wall (Matches bot-avatar.svg) -->
    <linearGradient id="studio-wall" x1="0.04" y1="0" x2="0.96" y2="1">
      <stop offset="0%" stop-color="#F2F7FE" />
      <stop offset="48%" stop-color="#DFECF9" />
      <stop offset="100%" stop-color="#C0D5EE" />
    </linearGradient>
    <linearGradient id="sun-shaft" x1="0" y1="0" x2="0.7" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.82" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="cobalt-bar" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#60A5FA" />
      <stop offset="52%" stop-color="#2563EB" />
      <stop offset="100%" stop-color="#1D4ED8" />
    </linearGradient>
    <linearGradient id="discord-card" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2E323C" />
      <stop offset="100%" stop-color="#23262E" />
    </linearGradient>

    <pattern id="studio-grid" width="44" height="44" patternUnits="userSpaceOnUse">
      <path d="M 44 0 L 0 0 0 44" fill="none" stroke="#9CB6D6" stroke-width="1" opacity="0.24" />
    </pattern>

    <filter id="sun-blur" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="14" />
    </filter>
    <filter id="card-shadow" x="-15%" y="-15%" width="135%" height="135%">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#1E3557" flood-opacity="0.28" />
    </filter>
    <filter id="pill-shadow" x="-10%" y="-10%" width="120%" height="130%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#1E3557" flood-opacity="0.08" />
    </filter>
    <!-- Matching tactile risograph paper micro-grain -->
    <filter id="riso-grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.80" numOctaves="2" seed="31" result="noise" />
      <feColorMatrix type="saturate" values="0" in="noise" result="mono" />
      <feComponentTransfer in="mono" result="faint">
        <feFuncA type="linear" slope="0.022" />
      </feComponentTransfer>
      <feBlend in="SourceGraphic" in2="faint" mode="overlay" />
    </filter>
  </defs>

  <g filter="url(#riso-grain)">
    <!-- LAYER 1: Daylight Architectural Studio Wall -->
    <rect width="1360" height="480" fill="url(#studio-wall)" />
    <rect width="1360" height="480" fill="url(#studio-grid)" />

    <!-- Subtle architectural studio wall panels & left window mullion echoing avatar -->
    <rect x="86" y="0" width="22" height="480" fill="#C2D5EC" opacity="0.62" />
    <polygon points="824,0 1360,0 1360,480 734,480" fill="#B5CCE8" opacity="0.46" />
    <line x1="824" y1="0" x2="734" y2="480" stroke="#A6C0DF" stroke-width="1.5" opacity="0.72" />

    <!-- Soft diagonal morning window sunlight beams -->
    <polygon points="0,40 430,0 640,480 120,480" fill="url(#sun-shaft)" filter="url(#sun-blur)" />
    <polygon points="480,0 710,0 910,480 650,480" fill="url(#sun-shaft)" opacity="0.58" filter="url(#sun-blur)" />

    <!-- Top cobalt hairline accent rule -->
    <rect x="0" y="0" width="1360" height="5" fill="#2563EB" />

    <!-- Minimalist camera viewfinder corner crop brackets -->
    <g stroke="#2563EB" stroke-width="3" stroke-linecap="round" fill="none" opacity="0.52">
      <path d="M 42,70 L 42,40 L 72,40" />
      <path d="M 1318,70 L 1318,40 L 1288,40" />
      <path d="M 1318,410 L 1318,440 L 1288,440" />
    </g>

    <!-- LAYER 2: Center-Left Editorial Typography (Clear of Discord's bottom-left circular avatar) -->
    <g transform="translate(328, 128)">
      <!-- Compact cobalt-bar photo card emblem -->
      <g transform="translate(0, 2)" filter="url(#pill-shadow)">
        <rect x="0" y="0" width="54" height="56" rx="11" fill="#FFFFFF" stroke="#B4C8E2" stroke-width="1.8" />
        <clipPath id="emblem-clip"><rect x="0" y="0" width="54" height="56" rx="11" /></clipPath>
        <rect x="0" y="0" width="8" height="56" fill="url(#cobalt-bar)" clip-path="url(#emblem-clip)" />
        <rect x="15" y="12" width="22" height="5" rx="2.5" fill="#1F2E48" />
        <rect x="15" y="22" width="31" height="24" rx="4.5" fill="#E5EFFB" stroke="#BFD3EC" stroke-width="1.2" />
        <circle cx="38" cy="29" r="3" fill="#2563EB" />
        <path d="M 16 45 L 27 33 L 34 40 L 39 36 L 45 45 Z" fill="#89A9D4" />
      </g>

      <text x="72" y="46" fill="#162238" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="54" font-weight="800" letter-spacing="-1.4">repost-bot</text>
      <text x="2" y="92" fill="#425573" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif" font-size="21" font-weight="500">Clean text and image post cards for Discord.</text>

      <!-- Clean daylight platform chips -->
      <g transform="translate(0, 122)" filter="url(#pill-shadow)">
        <rect x="0" y="0" width="102" height="32" rx="7" fill="#FFFFFF" fill-opacity="0.86" stroke="#B6CBE4" stroke-width="1.3" />
        <text x="51" y="21" text-anchor="middle" fill="#1F3457" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">Facebook</text>

        <rect x="114" y="0" width="46" height="32" rx="7" fill="#FFFFFF" fill-opacity="0.86" stroke="#B6CBE4" stroke-width="1.3" />
        <text x="137" y="21" text-anchor="middle" fill="#1F3457" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">X</text>

        <rect x="172" y="0" width="88" height="32" rx="7" fill="#FFFFFF" fill-opacity="0.86" stroke="#B6CBE4" stroke-width="1.3" />
        <text x="216" y="21" text-anchor="middle" fill="#1F3457" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">Threads</text>

        <rect x="272" y="0" width="88" height="32" rx="7" fill="#FFFFFF" fill-opacity="0.86" stroke="#B6CBE4" stroke-width="1.3" />
        <text x="316" y="21" text-anchor="middle" fill="#1F3457" font-family="'Segoe UI', Arial, sans-serif" font-size="14" font-weight="600">Bluesky</text>
      </g>
    </g>

    <!-- LAYER 3: Contrasting Dark-Discord Components V2 Gallery Card Preview on Right -->
    <g transform="translate(862, 96)">
      <!-- Soft frosted studio shadow-sheet behind card -->
      <rect x="22" y="-14" width="388" height="282" rx="14" fill="#FFFFFF" fill-opacity="0.55" stroke="#B2C7E2" stroke-width="1.5" transform="rotate(2.2 216 126)" />

      <g filter="url(#card-shadow)">
        <rect x="0" y="0" width="398" height="282" rx="13" fill="url(#discord-card)" stroke="#3D4250" stroke-width="1.4" />
        <clipPath id="card-clip"><rect x="0" y="0" width="398" height="282" rx="13" /></clipPath>
        <rect x="0" y="0" width="7" height="282" fill="url(#cobalt-bar)" clip-path="url(#card-clip)" />

        <!-- Header row + avatar thumbnail -->
        <rect x="26" y="24" width="154" height="12" rx="6" fill="#F2F4F8" />
        <rect x="26" y="45" width="114" height="8" rx="4" fill="#8C96A8" />
        <rect x="334" y="20" width="40" height="40" rx="9" fill="#3B4252" stroke="#535D73" stroke-width="1.3" />
        <circle cx="354" cy="36" r="6" fill="#9FB4D6" />
        <path d="M 343 52 C 343 45 365 45 365 52" fill="#9FB4D6" />

        <!-- Caption text bars -->
        <rect x="26" y="74" width="292" height="8" rx="4" fill="#D2D8E4" />
        <rect x="26" y="92" width="214" height="8" rx="4" fill="#9BA4B5" />

        <!-- 3-image MediaGallery schematic (daylight & coastal hues echoing mascot) -->
        <g transform="translate(26, 114)">
          <rect x="0" y="0" width="198" height="106" rx="8" fill="#1C222E" stroke="#3B4354" stroke-width="1.2" />
          <clipPath id="g1"><rect x="0" y="0" width="198" height="106" rx="8" /></clipPath>
          <g clip-path="url(#g1)">
            <rect width="198" height="106" fill="#253859" />
            <circle cx="152" cy="30" r="13" fill="#60A5FA" />
            <path d="M 0 106 L 68 48 L 126 82 L 158 58 L 198 106 Z" fill="#3A5585" />
            <path d="M 0 106 L 68 48 L 116 106 Z" fill="#4B6CA3" />
          </g>

          <rect x="206" y="0" width="142" height="49" rx="7" fill="#1C222E" stroke="#3B4354" stroke-width="1.2" />
          <clipPath id="g2"><rect x="206" y="0" width="142" height="49" rx="7" /></clipPath>
          <g clip-path="url(#g2)">
            <rect x="206" y="0" width="142" height="49" fill="#2A4066" />
            <path d="M 206 49 L 256 18 L 298 36 L 322 22 L 348 49 Z" fill="#46689E" />
          </g>

          <rect x="206" y="57" width="142" height="49" rx="7" fill="#1C222E" stroke="#3B4354" stroke-width="1.2" />
          <clipPath id="g3"><rect x="206" y="57" width="142" height="49" rx="7" /></clipPath>
          <g clip-path="url(#g3)">
            <rect x="206" y="57" width="142" height="49" fill="#223454" />
            <circle cx="242" cy="74" r="6.5" fill="#93C5FD" />
            <path d="M 206 106 L 280 74 L 348 106 Z" fill="#375180" />
          </g>
        </g>

        <!-- Action buttons schematic -->
        <line x1="26" y1="234" x2="374" y2="234" stroke="#3D4250" stroke-width="1.2" />
        <rect x="26" y="246" width="88" height="21" rx="5" fill="#4E5058" />
        <rect x="122" y="246" width="56" height="21" rx="5" fill="#4E5058" />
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
