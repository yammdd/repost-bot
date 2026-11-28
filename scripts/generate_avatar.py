"""Procedural editorial-studio anime female mascot generator for repost-bot (100% pure code).

Original art direction:
- Bright daylight studio portrait with graphic viewfinder crop marks and offset editorial frame
- Front-facing lively expression with slight head tilt, warm amber-ginger hair styled in a
  high topknot bun with blunt-wispy bangs and soft shoulder waves, vivid emerald-teal eyes,
  and a crisp cobalt-accented utility jacket over a cream mock-neck top
- Outputs vector SVG (`assets/bot-avatar.svg`) and renders `assets/bot-avatar.png` (1024x1024)

Usage:
    python scripts/generate_avatar.py
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Callable

Pt = tuple[float, float]
Cubic = tuple[Pt, Pt, Pt, Pt]


def _eval_cubic(seg: Cubic, t: float) -> Pt:
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = seg
    u = 1.0 - t
    return (
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
    )


def _eval_deriv(seg: Cubic, t: float) -> Pt:
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = seg
    u = 1.0 - t
    dx = 3 * u * u * (x1 - x0) + 6 * u * t * (x2 - x1) + 3 * t * t * (x3 - x2)
    dy = 3 * u * u * (y1 - y0) + 6 * u * t * (y2 - y1) + 3 * t * t * (y3 - y2)
    return dx, dy


def stroke_polygon(
    segments: list[Cubic],
    width_fn: Callable[[float], float],
    *,
    samples: int = 24,
    bias: float = 0.0,
) -> str:
    """Build a closed tapered stroke polygon along cubic Bezier segments."""
    pts: list[tuple[Pt, Pt]] = []
    for si, seg in enumerate(segments):
        for k in range(0 if si == 0 else 1, samples + 1):
            t = k / samples
            p = _eval_cubic(seg, t)
            dx, dy = _eval_deriv(seg, t)
            mag = math.hypot(dx, dy) or 1.0
            pts.append((p, (-dy / mag, dx / mag)))
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(
            cum[-1] + math.hypot(pts[i][0][0] - pts[i - 1][0][0], pts[i][0][1] - pts[i - 1][0][1])
        )
    total = cum[-1] or 1.0
    left: list[Pt] = []
    right: list[Pt] = []
    for i, ((x, y), (nx, ny)) in enumerate(pts):
        u = cum[i] / total
        w = max(0.0, width_fn(u))
        left.append((x + nx * w * (0.5 + 0.5 * bias), y + ny * w * (0.5 + 0.5 * bias)))
        right.append((x - nx * w * (0.5 - 0.5 * bias), y - ny * w * (0.5 - 0.5 * bias)))
    poly = left + list(reversed(right))
    return (
        f"M {poly[0][0]:.1f},{poly[0][1]:.1f} L "
        + " L ".join(f"{x:.1f},{y:.1f}" for x, y in poly[1:])
        + " Z"
    )


def taper(u: float, *, peak: float = 0.45, start: float = 0.0, end: float = 0.0) -> float:
    if u <= 0.0:
        return start
    if u >= 1.0:
        return end
    if u < peak:
        return start + (1.0 - start) * (math.sin((u / peak) * math.pi * 0.5) ** 1.15)
    return end + (1.0 - end) * (math.sin(((1.0 - u) / (1.0 - peak)) * math.pi * 0.5) ** 1.25)


def bezier_path(segments: list[Cubic], close: bool = False) -> str:
    p0 = segments[0][0]
    parts = [f"M {p0[0]:.1f},{p0[1]:.1f}"]
    for _, c1, c2, p3 in segments:
        parts.append(f"C {c1[0]:.1f},{c1[1]:.1f} {c2[0]:.1f},{c2[1]:.1f} {p3[0]:.1f},{p3[1]:.1f}")
    if close:
        parts.append("Z")
    return " ".join(parts)


def build_emerald_eye(uid: str, cx: float, cy: float, *, flip: bool = False) -> tuple[str, str]:
    """Bright front-facing emerald-teal editorial anime eye."""
    s = -1.0 if flip else 1.0
    w, h = 46.0, 38.0
    outer = (-s * w * 1.04, h * 0.06)
    inner = (s * w * 0.94, h * 0.14)
    upper: Cubic = (outer, (-s * w * 0.58, -h * 1.12), (s * w * 0.48, -h * 0.98), inner)
    lower: Cubic = (inner, (s * w * 0.44, h * 0.78), (-s * w * 0.54, h * 0.84), outer)
    sclera = bezier_path([upper, lower], close=True)

    lash = stroke_polygon(
        [upper],
        lambda u: 13.5 * taper(u, peak=0.30, start=0.14, end=0.06),
        samples=30,
        bias=0.72 * s,
    )
    wing = stroke_polygon(
        [((-s * w * 0.78, -h * 0.24), (-s * w * 1.10, -h * 0.44), (-s * w * 1.28, -h * 0.64), (-s * w * 1.40, -h * 0.78))],
        lambda u: 7.0 * ((1.0 - u) ** 1.25),
        samples=14,
    )
    crease = stroke_polygon(
        [((-s * w * 0.84, -h * 0.68), (-s * w * 0.28, -h * 1.38), (s * w * 0.42, -h * 1.26), (s * w * 0.82, -h * 0.44))],
        lambda u: 1.8 * taper(u, peak=0.45),
        samples=16,
    )
    lower_line = stroke_polygon(
        [((-s * w * 0.80, h * 0.30), (-s * w * 0.42, h * 0.72), (s * w * 0.02, h * 0.78), (s * w * 0.30, h * 0.72))],
        lambda u: 2.0 * taper(u, peak=0.35),
        samples=14,
    )

    ix, iy = s * 2.0, 2.0
    irx, iry = 32.5, 36.5
    crescent = (
        f"M {ix - irx * 0.74:.1f},{iy + iry * 0.14:.1f} "
        f"Q {ix:.1f},{iy + iry * 0.98:.1f} {ix + irx * 0.74:.1f},{iy + iry * 0.14:.1f} "
        f"Q {ix:.1f},{iy + iry * 0.56:.1f} {ix - irx * 0.74:.1f},{iy + iry * 0.14:.1f} Z"
    )
    defs = f"""
    <clipPath id="sc-{uid}"><path d="{sclera}" /></clipPath>
    <clipPath id="ic-{uid}"><ellipse cx="{ix:.1f}" cy="{iy:.1f}" rx="{irx:.1f}" ry="{iry:.1f}" /></clipPath>
    <linearGradient id="ig-{uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0E2C30" />
      <stop offset="34%" stop-color="#196A6E" />
      <stop offset="72%" stop-color="#3EC2AE" />
      <stop offset="100%" stop-color="#C8FAEA" />
    </linearGradient>
    """
    group = f"""
    <g transform="translate({cx:.1f},{cy:.1f})">
      <ellipse cx="{-s * 6:.1f}" cy="{-h * 0.82:.1f}" rx="{w * 0.88:.1f}" ry="{h * 0.42:.1f}" fill="#F6A29A" opacity="0.22" />
      <path d="{sclera}" fill="#FFFFFF" />
      <g clip-path="url(#sc-{uid})">
        <rect x="-60" y="-48" width="120" height="40" fill="#CBD8DF" opacity="0.40" />
        <ellipse cx="{ix:.1f}" cy="{iy:.1f}" rx="{irx:.1f}" ry="{iry:.1f}" fill="url(#ig-{uid})" />
        <g clip-path="url(#ic-{uid})">
          <path d="{crescent}" fill="#D8FFF0" opacity="0.94" />
          <ellipse cx="{ix:.1f}" cy="{iy + 1.5:.1f}" rx="11.5" ry="13.5" fill="#0B2226" opacity="0.90" />
          <ellipse cx="{ix:.1f}" cy="{iy - 28:.1f}" rx="42" ry="26" fill="#0D262B" opacity="0.54" />
        </g>
      </g>
      <path d="{lash}" fill="#241D22" />
      <path d="{wing}" fill="#241D22" />
      <path d="{lower_line}" fill="#7C5E64" opacity="0.54" />
      <path d="{crease}" fill="#866260" opacity="0.46" />
      <ellipse cx="{ix - 11:.1f}" cy="{iy - 11:.1f}" rx="9.5" ry="7.4" transform="rotate(-18 {ix - 11:.1f} {iy - 11:.1f})" fill="#FFFFFF" opacity="0.98" />
      <circle cx="{ix + 11:.1f}" cy="{iy + 12:.1f}" r="4.3" fill="#F4FFFA" opacity="0.96" />
    </g>
    """
    return defs, group


def build_avatar_svg() -> str:
    # Subtle head tilt (-3.5 deg) for lively, confident front-facing portrait
    face_d = (
        "M 374,394 "
        "C 368,466 376,536 400,588 "
        "C 424,638 466,670 512,674 "
        "C 558,670 600,638 624,588 "
        "C 648,536 656,466 650,394 "
        "C 644,306 588,260 512,260 "
        "C 436,260 380,306 374,394 Z"
    )
    jaw_ink = stroke_polygon(
        [
            ((376, 514), (384, 566), (410, 616), (452, 650)),
            ((452, 650), (478, 668), (496, 674), (512, 674)),
            ((512, 674), (528, 674), (546, 668), (572, 650)),
            ((572, 650), (614, 616), (640, 566), (648, 514)),
        ],
        lambda u: 2.3 * taper(u, peak=0.50),
        samples=16,
    )
    ear_l = "M 378,494 C 348,484 334,510 344,544 C 352,568 372,578 390,566 Z"
    ear_r = "M 646,494 C 676,484 690,510 680,544 C 672,568 652,578 634,566 Z"

    e_l_defs, e_l_g = build_emerald_eye("left", 442.0, 502.0, flip=False)
    e_r_defs, e_r_g = build_emerald_eye("right", 582.0, 502.0, flip=True)

    brow_l = stroke_polygon(
        [((394, 434), (420, 420), (454, 420), (480, 432))],
        lambda u: 4.2 * taper(u, peak=0.45, start=0.10, end=0.10),
    )
    brow_r = stroke_polygon(
        [((544, 432), (570, 420), (604, 420), (630, 434))],
        lambda u: 4.2 * taper(u, peak=0.55, start=0.10, end=0.10),
    )

    nose_ink = stroke_polygon(
        [((510, 540), (506, 548), (509, 553), (516, 553))],
        lambda u: 1.9 * taper(u, peak=0.5),
    )
    # Bright cheerful open-hint smile
    smile_top = (
        "M 476,600 C 492,606 504,606 512,606 C 520,606 532,606 548,600 "
        "C 538,620 526,626 512,626 C 498,626 486,620 476,600 Z"
    )
    smile_ink = stroke_polygon(
        [((474, 598), (492, 608), (532, 608), (550, 598))],
        lambda u: 2.4 * taper(u, peak=0.5, start=0.12, end=0.12),
    )

    # ---- High Playful Topknot Bun + Wavy Shoulder-Length Ginger-Amber Hair ----
    bun_d = (
        "M 432,202 "
        "C 412,134 452,82 518,82 "
        "C 584,82 624,132 604,202 "
        "C 588,236 552,250 518,248 "
        "C 482,250 448,234 432,202 Z"
    )
    bun_wisp = stroke_polygon(
        [((596, 128), (634, 108), (664, 126), (676, 160))],
        lambda u: 9.0 * taper(u, peak=0.30, start=0.35),
    )
    scrunchie_d = (
        "M 436,216 C 454,194 486,192 518,194 C 550,192 582,194 600,216 "
        "C 584,234 550,236 518,234 C 486,236 452,234 436,216 Z"
    )

    back_hair_d = (
        "M 340,320 "
        "C 288,412 276,544 302,664 "
        "C 320,746 356,804 416,832 "
        "L 608,832 "
        "C 668,804 704,746 722,664 "
        "C 748,544 736,412 684,320 "
        "C 638,236 576,204 512,204 "
        "C 448,204 386,236 340,320 Z"
    )
    front_hair_d = (
        "M 512,216 "
        "C 424,216 354,264 324,352 "
        "C 296,434 294,548 318,656 "
        "C 332,718 358,768 394,798 "
        "C 366,732 356,652 356,576 "
        "C 356,506 364,442 380,398 "
        # Soft curved wispy bangs across forehead
        "C 394,376 410,360 428,348 "
        "C 418,392 422,428 438,452 "
        "C 444,418 452,384 466,352 "
        "C 470,396 482,428 500,454 "
        "C 504,420 510,386 520,352 "
        "C 532,388 544,422 560,450 "
        "C 562,418 566,386 572,354 "
        "C 588,386 600,420 612,450 "
        "C 614,420 612,388 606,356 "
        "C 628,376 644,406 654,448 "
        "C 668,504 668,582 658,660 "
        "C 650,718 634,766 612,802 "
        "C 658,770 692,718 708,652 "
        "C 732,546 728,434 700,352 "
        "C 670,264 600,216 512,216 Z"
    )
    # Soft wavy cheek locks framing jaw cleanly
    lock_l = "M 366,464 C 350,554 358,644 396,718 C 378,646 376,562 384,486 Z"
    lock_r = "M 658,464 C 674,554 666,644 628,718 C 646,646 648,562 640,486 Z"

    # Glossy ginger-peach crown highlight segments
    hl_1 = "M 382,332 C 414,294 456,276 500,274 C 464,290 426,308 396,340 Z"
    hl_2 = "M 522,274 C 568,276 610,294 642,332 C 612,308 572,290 526,288 Z"
    hl_bun = "M 454,148 C 482,110 544,108 578,142 C 546,126 488,128 458,158 Z"

    # ---- Neck, Crisp Cream Mock-Neck Sweater, Slate-Cobalt Utility Jacket & Camera Strap ----
    neck_d = (
        "M 464,650 C 464,708 452,756 414,790 "
        "C 464,834 560,834 610,790 "
        "C 572,756 560,708 560,650 Z"
    )
    neck_shadow = "M 460,652 C 486,712 538,716 566,684 L 566,644 L 460,644 Z"
    mock_neck_d = (
        "M 434,768 C 478,798 546,798 590,768 "
        "L 604,804 C 552,836 472,836 420,804 Z"
    )
    sweater_d = (
        "M 220,1080 C 254,904 324,808 426,784 "
        "C 478,818 546,818 598,784 "
        "C 700,808 770,904 804,1080 Z"
    )
    jacket_l = (
        "M 118,1080 C 156,884 238,784 366,756 "
        "L 422,782 C 374,864 342,962 322,1080 Z"
    )
    jacket_r = (
        "M 906,1080 C 868,884 786,784 658,756 "
        "L 602,782 C 650,864 682,962 702,1080 Z"
    )
    lapel_l = "M 366,756 L 424,782 L 382,866 L 336,834 Z"
    lapel_r = "M 658,756 L 600,782 L 642,866 L 688,834 Z"
    # Minimalist cross-body matte camera strap across left shoulder (editorial curator cue)
    strap_d = "M 340,762 L 380,774 L 548,1080 L 490,1080 Z"

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" role="img" aria-label="repost-bot original daylight studio anime mascot">
  <defs>
    <!-- Crisp Daylight Studio Canvas (Zero twilight sky or sun disc) -->
    <linearGradient id="studio-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#F2F6FB" />
      <stop offset="100%" stop-color="#DCE7F5" />
    </linearGradient>

    <!-- Warm Ginger-Amber Hair Gradients -->
    <linearGradient id="hair-grad" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="#E58B58" />
      <stop offset="50%" stop-color="#C9643C" />
      <stop offset="100%" stop-color="#8B3B2B" />
    </linearGradient>
    <linearGradient id="hair-deep" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="#9A452E" />
      <stop offset="100%" stop-color="#612722" />
    </linearGradient>
    <linearGradient id="hair-sheen" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0%" stop-color="#FFE4B8" stop-opacity="0.92" />
      <stop offset="65%" stop-color="#F5AC78" stop-opacity="0.58" />
      <stop offset="100%" stop-color="#C9643C" stop-opacity="0" />
    </linearGradient>

    <!-- Luminous Fair-Warm Studio Skin -->
    <linearGradient id="skin-grad" x1="0.2" y1="0.05" x2="0.85" y2="0.95">
      <stop offset="0%" stop-color="#FFF9F5" />
      <stop offset="65%" stop-color="#FDE8DD" />
      <stop offset="100%" stop-color="#F0C7BA" />
    </linearGradient>
    <radialGradient id="cheek-blush" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#F88B86" stop-opacity="0.40" />
      <stop offset="62%" stop-color="#F88B86" stop-opacity="0.12" />
      <stop offset="100%" stop-color="#F88B86" stop-opacity="0" />
    </radialGradient>

    <!-- Cobalt Utility Jacket -->
    <linearGradient id="jacket-grad" x1="0" y1="0" x2="0.5" y2="1">
      <stop offset="0%" stop-color="#274B8C" />
      <stop offset="100%" stop-color="#19315E" />
    </linearGradient>

    <clipPath id="clip-face"><path d="{face_d}" /></clipPath>
    <clipPath id="clip-neck"><path d="{neck_d}" /></clipPath>
    <clipPath id="clip-fhair"><path d="{front_hair_d}" /></clipPath>

    <pattern id="studio-grid" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#B9CCE4" stroke-width="1" opacity="0.45" />
    </pattern>

    <filter id="paper-grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.78" numOctaves="2" seed="17" result="noise" />
      <feColorMatrix type="saturate" values="0" in="noise" result="mono" />
      <feComponentTransfer in="mono" result="faint">
        <feFuncA type="linear" slope="0.022" />
      </feComponentTransfer>
      <feBlend in="SourceGraphic" in2="faint" mode="overlay" />
    </filter>
    {e_l_defs}
    {e_r_defs}
  </defs>

  <g filter="url(#paper-grain)">
    <!-- LAYER 1: Daylight Editorial Studio Backdrop & Graphic Framing -->
    <rect width="1024" height="1024" fill="url(#studio-bg)" />
    <rect width="1024" height="1024" fill="url(#studio-grid)" />

    <!-- Bold architectural offset accent panels behind character -->
    <rect x="196" y="156" width="632" height="712" rx="44" fill="#FFFFFF" opacity="0.72" stroke="#C5D5E8" stroke-width="2.5" />
    <rect x="196" y="156" width="20" height="712" rx="10" fill="#2563EB" />

    <!-- Minimalist camera viewfinder corner crop marks -->
    <g stroke="#2563EB" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.75">
      <path d="M 118,176 L 118,122 L 172,122" />
      <path d="M 906,176 L 906,122 L 852,122" />
      <path d="M 118,848 L 118,902 L 172,902" />
      <path d="M 906,848 L 906,902 L 852,902" />
    </g>

    <!-- LAYER 2: Character Group with Lively Slight Head/Portrait Tilt -->
    <g transform="rotate(-2.4 512 640)">
      <!-- High Topknot Bun & Scrunchie -->
      <path d="{bun_d}" fill="url(#hair-grad)" />
      <path d="{hl_bun}" fill="url(#hair-sheen)" opacity="0.88" />
      <path d="{bun_wisp}" fill="#C9643C" />
      <path d="{scrunchie_d}" fill="#2563EB" />
      <path d="M 454,210 Q 518,200 582,210" fill="none" stroke="#93C5FD" stroke-width="4" stroke-linecap="round" opacity="0.72" />

      <!-- Back Hair Mass -->
      <path d="{back_hair_d}" fill="url(#hair-deep)" />

      <!-- Sweater, Jacket & Camera Strap -->
      <path d="{sweater_d}" fill="#FAF7F2" />
      <path d="{jacket_l}" fill="url(#jacket-grad)" />
      <path d="{jacket_r}" fill="url(#jacket-grad)" />
      <path d="{lapel_l}" fill="#3561B0" />
      <path d="{lapel_r}" fill="#3561B0" />
      <path d="{strap_d}" fill="#1E2532" />
      <line x1="358" y1="768" x2="520" y2="1080" stroke="#3B82F6" stroke-width="3.5" opacity="0.85" />
      <path d="{mock_neck_d}" fill="#FFFFFF" stroke="#E6DFD6" stroke-width="2" />

      <!-- Neck & Soft Chin Shadow -->
      <path d="{neck_d}" fill="url(#skin-grad)" />
      <g clip-path="url(#clip-neck)">
        <path d="{neck_shadow}" fill="#DAA69C" opacity="0.78" />
      </g>

      <!-- Ears & Minimal Silver Hoop Studs -->
      <path d="{ear_l}" fill="#F3CBBF" />
      <path d="{ear_r}" fill="#F3CBBF" />
      <circle cx="358" cy="566" r="7.5" fill="none" stroke="#2563EB" stroke-width="3.8" />
      <circle cx="666" cy="566" r="7.5" fill="none" stroke="#2563EB" stroke-width="3.8" />

      <!-- Face Plane -->
      <path d="{face_d}" fill="url(#skin-grad)" />
      <g clip-path="url(#clip-face)">
        <ellipse cx="420" cy="562" rx="46" ry="24" fill="url(#cheek-blush)" />
        <ellipse cx="604" cy="562" rx="46" ry="24" fill="url(#cheek-blush)" />
        <path d="{front_hair_d}" fill="#D6A49B" opacity="0.28" transform="translate(0, 14)" />
      </g>
      <path d="{jaw_ink}" fill="#84524E" />

      <!-- Luminous Emerald-Teal Eyes -->
      {e_l_g}
      {e_r_g}

      <!-- Nose & Bright Cheerful Smile -->
      <path d="{nose_ink}" fill="#8C5954" />
      <ellipse cx="513" cy="547" rx="2.8" ry="1.6" fill="#FFFFFF" opacity="0.90" />
      <path d="{smile_top}" fill="#F28A88" />
      <path d="M 484,603 Q 512,612 540,603 Q 526,612 512,612 Q 498,612 484,603 Z" fill="#FFFFFF" opacity="0.96" />
      <path d="{smile_ink}" fill="#8F4348" />
      <ellipse cx="512" cy="621" rx="7.5" ry="2.4" fill="#FFF2F2" opacity="0.80" />

      <!-- Front Layered Hair, Cheek Locks & Brows -->
      <path d="{lock_l}" fill="#B95636" />
      <path d="{lock_r}" fill="#B95636" />
      <path d="{front_hair_d}" fill="url(#hair-grad)" />
      <g clip-path="url(#clip-fhair)">
        <path d="{hl_1}" fill="url(#hair-sheen)" opacity="0.90" />
        <path d="{hl_2}" fill="url(#hair-sheen)" opacity="0.90" />
        <path d="M 314,440 C 304,548 318,660 364,756 C 334,660 326,552 336,448 Z" fill="url(#hair-sheen)" opacity="0.56" />
        <path d="M 710,440 C 720,548 706,660 660,756 C 690,660 698,552 688,448 Z" fill="url(#hair-sheen)" opacity="0.56" />
      </g>
      <path d="{brow_l}" fill="#7D3725" opacity="0.72" />
      <path d="{brow_r}" fill="#7D3725" opacity="0.72" />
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
    svg_out = repo_root / "assets" / "bot-avatar.svg"
    png_out = repo_root / "assets" / "bot-avatar.png"
    svg_out.parent.mkdir(parents=True, exist_ok=True)

    svg_text = build_avatar_svg()
    svg_out.write_text(svg_text, encoding="utf-8")
    print(f"Wrote {svg_out} ({len(svg_text):,} bytes)")

    _render_png(svg_out, png_out, 1024, 1024)
    if png_out.exists():
        print(f"Wrote {png_out} ({png_out.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
