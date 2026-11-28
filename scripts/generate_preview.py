"""Generate a synthetic Discord Components V2 preview image (assets/preview-repost.png).

Uses 100% fictitious authors, URLs, copy, and procedurally drawn SVG artwork so no
third-party photos or real social posts are committed to the repository.

Usage:
    python scripts/generate_preview.py
"""

from __future__ import annotations

import base64
from pathlib import Path
from playwright.sync_api import sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent


def _file_data_uri(path: Path) -> str:
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    ext = path.suffix.lstrip(".").lower()
    mime = "jpeg" if ext in ("jpg", "jpeg") else ext
    return f"data:image/{mime};base64,{b64}"


def _svg_data_uri(svg: str) -> str:
    b64 = base64.b64encode(svg.encode("utf-8")).decode("ascii")
    return f"data:image/svg+xml;base64,{b64}"


# 100% synthetic editorial architectural photograph illustration (for mock Facebook post)
ATRIUM_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="840" height="520" viewBox="0 0 840 520">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0.6" y2="1">
      <stop offset="0%" stop-color="#D8E8F8"/>
      <stop offset="60%" stop-color="#F7EBD8"/>
      <stop offset="100%" stop-color="#E7C9A4"/>
    </linearGradient>
    <linearGradient id="beam" x1="0" y1="0" x2="1" y2="0.8">
      <stop offset="0%" stop-color="#8C5B3C"/>
      <stop offset="100%" stop-color="#5B3924"/>
    </linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#D9D3C7"/>
      <stop offset="100%" stop-color="#B5ADA0"/>
    </linearGradient>
  </defs>
  <rect width="840" height="520" fill="url(#sky)"/>
  <!-- Sunlight shafts streaming through skylight -->
  <polygon points="180,0 380,0 590,520 340,520" fill="#FFF7E4" opacity="0.42"/>
  <polygon points="440,0 590,0 820,520 620,520" fill="#FFF7E4" opacity="0.28"/>
  <!-- Interior wall & mezzanine -->
  <rect x="0" y="290" width="840" height="230" fill="url(#floor)"/>
  <rect x="0" y="0" width="210" height="340" fill="#EFEAE0"/>
  <rect x="650" y="0" width="190" height="340" fill="#E5DFD4"/>
  <!-- Timber skylight louvers -->
  <g fill="url(#beam)">
    <polygon points="210,0 242,0 210,160 184,160"/>
    <polygon points="290,0 322,0 282,190 256,190"/>
    <polygon points="370,0 402,0 356,220 330,220"/>
    <polygon points="450,0 482,0 432,240 406,240"/>
    <polygon points="530,0 562,0 510,250 484,250"/>
    <polygon points="610,0 642,0 590,250 564,250"/>
  </g>
  <!-- Tall arched glass atrium windows -->
  <rect x="235" y="180" width="120" height="170" rx="60" fill="#C7DCF0" stroke="#7A6B5C" stroke-width="4"/>
  <rect x="380" y="180" width="120" height="170" rx="60" fill="#D5E6F5" stroke="#7A6B5C" stroke-width="4"/>
  <rect x="525" y="180" width="100" height="170" rx="50" fill="#C7DCF0" stroke="#7A6B5C" stroke-width="4"/>
  <!-- Reading terrace balustrade & benches -->
  <rect x="190" y="340" width="480" height="14" fill="#6E4A32"/>
  <rect x="260" y="405" width="170" height="24" rx="4" fill="#7D5338"/>
  <rect x="275" y="429" width="14" height="36" fill="#4E3321"/>
  <rect x="400" y="429" width="14" height="36" fill="#4E3321"/>
  <!-- Potted indoor fig tree silhouette -->
  <rect x="678" y="378" width="54" height="62" rx="6" fill="#A66D4F"/>
  <circle cx="705" cy="336" r="44" fill="#3B6E52"/>
  <circle cx="678" cy="350" r="30" fill="#4E8566"/>
  <circle cx="732" cy="352" r="28" fill="#2F5942"/>
</svg>"""

# 3 synthetic coastal observatory illustrations (for mock X 3-image gallery)
COAST_1_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
  <defs>
    <linearGradient id="s1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1E3A68"/><stop offset="55%" stop-color="#5893C8"/><stop offset="100%" stop-color="#F2CFA8"/>
    </linearGradient>
    <linearGradient id="w1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2D5F92"/><stop offset="100%" stop-color="#142C4C"/>
    </linearGradient>
  </defs>
  <rect width="600" height="370" fill="url(#s1)"/>
  <circle cx="430" cy="245" r="56" fill="#FFF4D6" opacity="0.92"/>
  <rect y="365" width="600" height="235" fill="url(#w1)"/>
  <rect x="374" y="388" width="112" height="6" rx="3" fill="#FBE5BE" opacity="0.65"/>
  <rect x="392" y="410" width="76" height="5" rx="2.5" fill="#FBE5BE" opacity="0.45"/>
  <path d="M0 370 Q110 270 230 330 Q290 355 340 370 Z" fill="#1C2C42"/>
  <!-- Observatory dome on headland -->
  <path d="M126 300 A38 38 0 0 1 202 300 Z" fill="#F2F6FA"/>
  <rect x="122" y="298" width="84" height="26" fill="#D5DFE9"/>
  <rect x="158" y="264" width="12" height="34" fill="#2C4264"/>
</svg>"""

COAST_2_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="520" height="300" viewBox="0 0 520 300">
  <defs>
    <linearGradient id="s2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#285082"/><stop offset="100%" stop-color="#88BEDF"/>
    </linearGradient>
  </defs>
  <rect width="520" height="300" fill="url(#s2)"/>
  <path d="M0 215 Q130 160 270 198 T520 180 L520 300 L0 300 Z" fill="#234873"/>
  <path d="M0 245 Q170 215 350 245 T520 236 L520 300 L0 300 Z" fill="#173254"/>
  <!-- Horizon telemetry ring overlay -->
  <circle cx="260" cy="145" r="72" fill="none" stroke="#EAF6FF" stroke-width="2" stroke-dasharray="14 8" opacity="0.65"/>
  <line x1="170" y1="145" x2="350" y2="145" stroke="#EAF6FF" stroke-width="1.5" opacity="0.5"/>
  <circle cx="260" cy="145" r="6" fill="#3EC2AE"/>
</svg>"""

COAST_3_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="520" height="300" viewBox="0 0 520 300">
  <defs>
    <linearGradient id="s3" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#192A48"/><stop offset="65%" stop-color="#4874A6"/><stop offset="100%" stop-color="#D9E8F6"/>
    </linearGradient>
  </defs>
  <rect width="520" height="300" fill="url(#s3)"/>
  <path d="M0 220 L120 135 L235 198 L360 112 L520 210 L520 300 L0 300 Z" fill="#243A5E"/>
  <path d="M0 250 L170 186 L310 232 L440 176 L520 235 L520 300 L0 300 Z" fill="#172742"/>
  <circle cx="110" cy="72" r="24" fill="#F8FAFC" opacity="0.9"/>
</svg>"""


def build_html() -> str:
    bot_av = _file_data_uri(REPO_ROOT / "assets" / "bot-avatar.png")
    img_atrium = _svg_data_uri(ATRIUM_SVG)
    img_c1 = _svg_data_uri(COAST_1_SVG)
    img_c2 = _svg_data_uri(COAST_2_SVG)
    img_c3 = _svg_data_uri(COAST_3_SVG)

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    background: #313338;
    color: #DBDEE1;
    font-family: "gg sans", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
    font-size: 15px;
    line-height: 1.375;
    width: 780px;
    -webkit-font-smoothing: antialiased;
  }}
  .channel-bar {{
    background: #313338;
    border-bottom: 1px solid #26282C;
    padding: 13px 20px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    font-size: 15px;
    color: #F2F3F5;
  }}
  .channel-hash {{ color: #80848E; font-size: 20px; font-weight: 500; line-height: 1; }}
  .channel-topic {{
    color: #949BA4; font-size: 13px; font-weight: 400;
    margin-left: 8px; padding-left: 12px; border-left: 1px solid #3F4147;
  }}
  .chat {{ padding: 18px 20px 24px 20px; display: flex; flex-direction: column; gap: 22px; }}
  .msg-group {{ display: flex; flex-direction: column; gap: 6px; }}
  .msg {{ display: flex; gap: 14px; align-items: flex-start; }}
  .avatar {{
    width: 40px; height: 40px; border-radius: 50%; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    font-weight: 700; font-size: 15px; color: #FFFFFF; overflow: hidden;
  }}
  .avatar-user {{ background: #5865F2; }}
  .avatar-bot {{ background: #EEF2F7; }}
  .avatar-bot img {{ width: 40px; height: 40px; object-fit: cover; display: block; }}
  .msg-body {{ flex: 1; min-width: 0; }}
  .msg-header {{ display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }}
  .username {{ font-weight: 600; color: #F2F3F5; font-size: 15px; }}
  .app-badge {{
    background: #5865F2; color: #FFFFFF; font-size: 10px; font-weight: 700;
    padding: 1px 5px; border-radius: 3px; letter-spacing: 0.3px; line-height: 1.4;
  }}
  .ts {{ color: #949BA4; font-size: 12px; margin-left: 2px; }}
  .user-link {{ color: #00A8FC; font-size: 14.5px; word-break: break-all; }}
  .reply-context {{
    display: flex; align-items: center; gap: 6px;
    margin-left: 18px; margin-bottom: 2px; font-size: 12.5px; color: #949BA4;
  }}
  .reply-spine {{
    width: 28px; height: 12px; border-top: 2px solid #4E5058; border-left: 2px solid #4E5058;
    border-top-left-radius: 6px; margin-top: 6px; flex-shrink: 0;
  }}
  .reply-mini-av {{ width: 15px; height: 15px; border-radius: 50%; background: #5865F2; flex-shrink: 0; }}
  .reply-author {{ color: #B5BAC1; font-weight: 600; }}
  .reply-snippet {{ color: #949BA4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 440px; }}
  .v2-container {{
    background: #2B2D31; border: 1px solid #383A40; border-radius: 8px;
    padding: 14px 16px; max-width: 560px;
    display: flex; flex-direction: column; gap: 10px; margin-top: 4px;
  }}
  .accent-fb {{ border-left: 4px solid #1877F2; }}
  .accent-x {{ border-left: 4px solid #1D9BF0; }}
  .v2-section {{ display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; }}
  .v2-section-text {{ flex: 1; min-width: 0; }}
  .v2-h3 {{ font-size: 15.5px; font-weight: 700; line-height: 1.3; color: #F2F3F5; }}
  .v2-h3 a {{ color: #00A8FC; text-decoration: none; }}
  .v2-in {{ color: #B5BAC1; font-weight: 400; }}
  .inline-code {{
    background: #1E1F22; color: #DBDEE1; font-family: Consolas, "Courier New", monospace;
    font-size: 12.5px; font-weight: 500; padding: 1px 5px; border-radius: 4px; margin-left: 4px;
  }}
  .v2-subtext {{ color: #949BA4; font-size: 12.5px; margin-top: 3px; }}
  .v2-thumb {{
    width: 50px; height: 50px; border-radius: 8px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    font-weight: 700; color: #F2F3F5; font-size: 15px;
  }}
  .v2-text {{ color: #DBDEE1; font-size: 14.5px; line-height: 1.45; }}
  .v2-sep {{ height: 1px; background: #3F4147; width: 100%; }}
  .v2-quote-header {{ color: #949BA4; font-size: 12.5px; margin-bottom: 4px; }}
  .v2-quote-header strong {{ color: #DBDEE1; font-weight: 600; }}
  .v2-blockquote {{ border-left: 3px solid #4E5058; padding-left: 10px; color: #C4C9CE; font-size: 13.8px; line-height: 1.42; }}
  .v2-gallery-1 {{ border-radius: 8px; overflow: hidden; display: inline-block; max-width: 100%; align-self: flex-start; }}
  .v2-gallery-1 img {{ display: block; width: 100%; max-height: 310px; object-fit: cover; border-radius: 8px; }}
  .v2-gallery-3 {{
    display: grid; grid-template-columns: 1.35fr 1fr; grid-template-rows: 130px 130px;
    gap: 4px; border-radius: 8px; overflow: hidden;
  }}
  .v2-gallery-3 img {{ width: 100%; height: 100%; object-fit: cover; display: block; }}
  .v2-gallery-3 .span-2 {{ grid-row: span 2; }}
  .v2-actions {{ display: flex; gap: 8px; align-items: center; margin-top: 2px; }}
  .btn {{
    display: inline-flex; align-items: center; gap: 6px;
    background: #4E5058; color: #F2F3F5; font-size: 13.5px; font-weight: 500;
    padding: 6px 14px; border-radius: 4px; line-height: 1.2;
  }}
  .btn svg {{ width: 13px; height: 13px; stroke: #DBDEE1; fill: none; stroke-width: 2; }}
</style>
</head>
<body>
  <div class="channel-bar">
    <span class="channel-hash">#</span>
    <span>links</span>
    <span class="channel-topic">Discord Components V2 preview</span>
  </div>

  <div class="chat">
    <!-- Synthetic Example 1: Public Facebook group post -->
    <div class="msg-group">
      <div class="msg">
        <div class="avatar avatar-user">M</div>
        <div class="msg-body">
          <div class="msg-header">
            <span class="username">maya</span>
            <span class="ts">Today at 9:42 AM</span>
          </div>
          <div class="user-link">https://www.facebook.com/share/p/examplePost01/</div>
        </div>
      </div>

      <div>
        <div class="reply-context">
          <div class="reply-spine"></div>
          <span class="reply-mini-av"></span>
          <span class="reply-author">maya</span>
          <span class="reply-snippet">https://www.facebook.com/share/p/examplePost01/</span>
        </div>
        <div class="msg">
          <div class="avatar avatar-bot"><img src="{bot_av}" alt="repost-bot" /></div>
          <div class="msg-body">
            <div class="msg-header">
              <span class="username">repost-bot</span>
              <span class="app-badge">APP</span>
              <span class="ts">Today at 9:42 AM</span>
            </div>

            <div class="v2-container accent-fb">
              <div class="v2-section">
                <div class="v2-section-text">
                  <div class="v2-h3">
                    <a href="#">Clara Lin</a><span class="v2-in"> in </span><a href="#">Urban Architecture Club</a>
                  </div>
                  <div class="v2-subtext">Facebook · November 28, 2026 9:40 AM</div>
                </div>
                <div class="v2-thumb" style="background:#3B5998;">CL</div>
              </div>

              <div class="v2-text">Morning light through the timber atrium at the new riverside library. The cedar louvers diffuse glare completely without needing blinds.</div>

              <div class="v2-gallery-1">
                <img src="{img_atrium}" alt="Timber atrium illustration" />
              </div>

              <div class="v2-sep"></div>
              <div class="v2-subtext" style="margin-top:0;">482 reactions · 29 comments · 14 shares</div>

              <div class="v2-actions">
                <div class="btn">
                  <span>View original</span>
                  <svg viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                </div>
                <div class="btn"><span>Delete</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Synthetic Example 2: X multi-image post with quoted repost -->
    <div class="msg-group">
      <div class="msg">
        <div class="avatar avatar-user">M</div>
        <div class="msg-body">
          <div class="msg-header">
            <span class="username">maya</span>
            <span class="ts">Today at 11:18 AM</span>
          </div>
          <div class="user-link">https://x.com/fieldnotes_lab/status/1900000000000000001</div>
        </div>
      </div>

      <div>
        <div class="reply-context">
          <div class="reply-spine"></div>
          <span class="reply-mini-av"></span>
          <span class="reply-author">maya</span>
          <span class="reply-snippet">https://x.com/fieldnotes_lab/status/1900000000000000001</span>
        </div>
        <div class="msg">
          <div class="avatar avatar-bot"><img src="{bot_av}" alt="repost-bot" /></div>
          <div class="msg-body">
            <div class="msg-header">
              <span class="username">repost-bot</span>
              <span class="app-badge">APP</span>
              <span class="ts">Today at 11:18 AM</span>
            </div>

            <div class="v2-container accent-x">
              <div class="v2-section">
                <div class="v2-section-text">
                  <div class="v2-h3">
                    <a href="#">Field Notes</a><span class="inline-code">@fieldnotes_lab</span>
                  </div>
                  <div class="v2-subtext">X · November 28, 2026 11:15 AM</div>
                </div>
                <div class="v2-thumb" style="background:#1A4E8A;">FN</div>
              </div>

              <div class="v2-text">Three views from today's coastal observatory calibration run. Visibility cleared right after sunrise.</div>

              <div class="v2-sep"></div>
              <div>
                <div class="v2-quote-header">Reposted from <strong>Coastal Station (@coastal_obs)</strong> · 2 hours ago</div>
                <div class="v2-blockquote">Sensor array online. Optical clarity reached 98% across all three horizon sectors.</div>
              </div>

              <div class="v2-gallery-3">
                <img class="span-2" src="{img_c1}" alt="Coastal observatory sunrise" />
                <img src="{img_c2}" alt="Horizon calibration view" />
                <img src="{img_c3}" alt="Ridge silhouette" />
              </div>

              <div class="v2-sep"></div>
              <div class="v2-subtext" style="margin-top:0;">1.4K likes · 62 replies · 190 reposts · 31.5K views</div>

              <div class="v2-actions">
                <div class="btn">
                  <span>View original</span>
                  <svg viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                </div>
                <div class="btn"><span>Delete</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>
"""


def main() -> None:
    out_png = REPO_ROOT / "assets" / "preview-repost.png"
    out_png.parent.mkdir(parents=True, exist_ok=True)
    html = build_html()

    with sync_playwright() as p:
        browser = None
        for ch in ("chrome", "msedge", None):
            try:
                browser = p.chromium.launch(channel=ch) if ch else p.chromium.launch()
                break
            except Exception:
                continue
        assert browser is not None, "No Chromium/Chrome/Edge browser found"
        page = browser.new_page(viewport={"width": 780, "height": 1200}, device_scale_factor=2)
        page.set_content(html, wait_until="load")
        page.screenshot(path=str(out_png), full_page=True)
        browser.close()

    print(f"Wrote {out_png} ({out_png.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
