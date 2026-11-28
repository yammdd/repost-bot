"""Procedural sunlit editorial anime mascot generator for repost-bot (100% pure Python SVG).

Art direction & procedural graphics techniques:
- Original bright daylight studio atmosphere with diagonal sunlit window shafts
- Graceful 3/4 portrait with refined Kyoto-style facial proportions, Frenet-frame
  tapered calligraphic ink on focal features, and luminous sky-sapphire eyes
- Long silky ash-silver / pearl-platinum hair flowing naturally around the shoulders with
  layered wispy parted bangs, radial bang-tip translucency, crown parting curves, satin
  sheen arcs, and backlit daylight rim bloom
- Tailored navy-slate blazer with notched lapels over a crisp white collared shirt,
  minimalist cobalt hairpin, silver ear stud, and matte charcoal camera strap
- Risograph paper micro-grain baked directly into the SVG filter graph

Usage:
    python scripts/generate_avatar.py
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Callable

Pt = tuple[float, float]
Cubic = tuple[Pt, Pt, Pt, Pt]


def eval_cubic(seg: Cubic, t: float) -> Pt:
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = seg
    u = 1.0 - t
    return (
        u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
    )


def eval_deriv(seg: Cubic, t: float) -> Pt:
    (x0, y0), (x1, y1), (x2, y2), (x3, y3) = seg
    u = 1.0 - t
    dx = 3 * u * u * (x1 - x0) + 6 * u * t * (x2 - x1) + 3 * t * t * (x3 - x2)
    dy = 3 * u * u * (y1 - y0) + 6 * u * t * (y2 - y1) + 3 * t * t * (y3 - y2)
    return dx, dy


def tapered_stroke_d(
    segments: list[Cubic],
    width_fn: Callable[[float], float],
    *,
    samples_per_seg: int = 24,
    offset_bias: float = 0.0,
) -> str:
    """Build a closed SVG polygon for a variable-width calligraphic stroke."""
    pts: list[tuple[Pt, Pt]] = []
    for si, seg in enumerate(segments):
        for k in range(0 if si == 0 else 1, samples_per_seg + 1):
            t = k / samples_per_seg
            p = eval_cubic(seg, t)
            dx, dy = eval_deriv(seg, t)
            mag = math.hypot(dx, dy) or 1.0
            pts.append((p, (-dy / mag, dx / mag)))

    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(
            cum[-1]
            + math.hypot(
                pts[i][0][0] - pts[i - 1][0][0],
                pts[i][0][1] - pts[i - 1][0][1],
            )
        )
    total = cum[-1] or 1.0

    left: list[Pt] = []
    right: list[Pt] = []
    for i, ((x, y), (nx, ny)) in enumerate(pts):
        u = cum[i] / total
        w = max(0.0, width_fn(u))
        left.append(
            (x + nx * w * (0.5 + 0.5 * offset_bias), y + ny * w * (0.5 + 0.5 * offset_bias))
        )
        right.append(
            (x - nx * w * (0.5 - 0.5 * offset_bias), y - ny * w * (0.5 - 0.5 * offset_bias))
        )
    poly = left + list(reversed(right))
    return (
        f"M {poly[0][0]:.1f},{poly[0][1]:.1f} L "
        + " L ".join(f"{x:.1f},{y:.1f}" for x, y in poly[1:])
        + " Z"
    )


def smooth_taper(
    u: float, *, peak_u: float = 0.45, start_w: float = 0.0, end_w: float = 0.0
) -> float:
    if u <= 0.0:
        return start_w
    if u >= 1.0:
        return end_w
    if u < peak_u:
        return start_w + (1.0 - start_w) * (math.sin((u / peak_u) * math.pi * 0.5) ** 1.15)
    return end_w + (1.0 - end_w) * (
        math.sin(((1.0 - u) / (1.0 - peak_u)) * math.pi * 0.5) ** 1.25
    )


def polybezier_d(segments: list[Cubic], close: bool = False) -> str:
    p0 = segments[0][0]
    parts = [f"M {p0[0]:.1f},{p0[1]:.1f}"]
    for _, c1, c2, p3 in segments:
        parts.append(f"C {c1[0]:.1f},{c1[1]:.1f} {c2[0]:.1f},{c2[1]:.1f} {p3[0]:.1f},{p3[1]:.1f}")
    if close:
        parts.append("Z")
    return " ".join(parts)


def sparkle_d(cx: float, cy: float, r: float) -> str:
    ri = r * 0.24
    return (
        f"M {cx:.1f},{cy - r:.1f} Q {cx + ri * 0.35:.1f},{cy - ri * 0.35:.1f} {cx + r:.1f},{cy:.1f} "
        f"Q {cx + ri * 0.35:.1f},{cy + ri * 0.35:.1f} {cx:.1f},{cy + r:.1f} "
        f"Q {cx - ri * 0.35:.1f},{cy + ri * 0.35:.1f} {cx - r:.1f},{cy:.1f} "
        f"Q {cx - ri * 0.35:.1f},{cy - ri * 0.35:.1f} {cx:.1f},{cy - r:.1f} Z"
    )


def build_sky_eye(
    uid: str,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    iris_rx: float,
    iris_ry: float,
    iris_dx: float,
    tilt_deg: float,
    *,
    mirror: bool = False,
) -> tuple[str, str]:
    """Soft, expressive anime eye with delicate lashes and luminous sky-sapphire iris."""
    s = -1.0 if mirror else 1.0
    w, h = rx, ry
    outer = (-s * w * 1.04, h * 0.06)
    inner = (s * w * 0.92, h * 0.14)
    upper: Cubic = (outer, (-s * w * 0.62, -h * 1.06), (s * w * 0.46, -h * 0.96), inner)
    lower: Cubic = (inner, (s * w * 0.44, h * 0.76), (-s * w * 0.54, h * 0.82), outer)
    sclera_d = polybezier_d([upper, lower], close=True)

    lash = tapered_stroke_d(
        [upper],
        lambda u: 12.6 * smooth_taper(u, peak_u=0.30, start_w=0.14, end_w=0.06),
        samples_per_seg=32,
        offset_bias=0.72 * s,
    )
    wing = tapered_stroke_d(
        [
            (
                (-s * w * 0.78, -h * 0.22),
                (-s * w * 1.08, -h * 0.36),
                (-s * w * 1.26, -h * 0.54),
                (-s * w * 1.38, -h * 0.66),
            )
        ],
        lambda u: 6.4 * ((1.0 - u) ** 1.3),
        samples_per_seg=14,
    )
    sub_lash = tapered_stroke_d(
        [
            (
                (-s * w * 0.60, -h * 0.48),
                (-s * w * 0.88, -h * 0.66),
                (-s * w * 1.02, -h * 0.84),
                (-s * w * 1.10, -h * 0.94),
            )
        ],
        lambda u: 3.2 * ((1.0 - u) ** 1.4),
        samples_per_seg=12,
    )
    crease = tapered_stroke_d(
        [
            (
                (-s * w * 0.84, -h * 0.64),
                (-s * w * 0.30, -h * 1.34),
                (s * w * 0.42, -h * 1.22),
                (s * w * 0.82, -h * 0.42),
            )
        ],
        lambda u: 1.7 * smooth_taper(u, peak_u=0.45),
        samples_per_seg=16,
    )
    lower_accent = tapered_stroke_d(
        [
            (
                (-s * w * 0.82, h * 0.28),
                (-s * w * 0.46, h * 0.72),
                (-s * w * 0.04, h * 0.76),
                (s * w * 0.24, h * 0.72),
            )
        ],
        lambda u: 2.0 * smooth_taper(u, peak_u=0.35),
        samples_per_seg=16,
    )

    ix, iy = iris_dx, h * 0.02
    irx, iry = iris_rx, iris_ry
    caustic_d = (
        f"M {ix - irx * 0.76:.1f},{iy + iry * 0.14:.1f} "
        f"Q {ix:.1f},{iy + iry * 0.98:.1f} {ix + irx * 0.76:.1f},{iy + iry * 0.14:.1f} "
        f"Q {ix:.1f},{iy + iry * 0.56:.1f} {ix - irx * 0.76:.1f},{iy + iry * 0.14:.1f} Z"
    )
    iris_ring_d = (
        f"M {ix - irx * 0.54:.1f},{iy + iry * 0.02:.1f} "
        f"A {irx * 0.54:.1f},{iry * 0.56:.1f} 0 1 0 {ix + irx * 0.54:.1f},{iy + iry * 0.02:.1f}"
    )

    defs = f"""
    <clipPath id="clip-{uid}"><path d="{sclera_d}" /></clipPath>
    <clipPath id="iclip-{uid}"><ellipse cx="{ix:.1f}" cy="{iy:.1f}" rx="{irx:.1f}" ry="{iry:.1f}" /></clipPath>
    <linearGradient id="igrad-{uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#142A56" />
      <stop offset="32%" stop-color="#2864BE" />
      <stop offset="70%" stop-color="#64B8FA" />
      <stop offset="100%" stop-color="#D8F4FF" />
    </linearGradient>
    """
    hl1x, hl1y = ix - irx * 0.34, iy - iry * 0.28
    hl2x, hl2y = ix + irx * 0.34, iy + iry * 0.36
    star_x, star_y = ix + irx * 0.36, iy - iry * 0.22
    group = f"""
    <g transform="translate({cx:.1f},{cy:.1f}) rotate({tilt_deg:.1f})">
      <ellipse cx="{-s * w * 0.16:.1f}" cy="{-h * 0.76:.1f}" rx="{w * 0.90:.1f}" ry="{h * 0.42:.1f}" fill="#F69CA6" opacity="0.22" />
      <path d="{sclera_d}" fill="#FCFDFF" />
      <g clip-path="url(#clip-{uid})">
        <rect x="{-w * 1.2:.1f}" y="{-h * 1.2:.1f}" width="{w * 2.4:.1f}" height="{h * 1.04:.1f}" fill="#C8D4E8" opacity="0.40" />
        <ellipse cx="{ix:.1f}" cy="{iy:.1f}" rx="{irx:.1f}" ry="{iry:.1f}" fill="url(#igrad-{uid})" />
        <g clip-path="url(#iclip-{uid})">
          <path d="{caustic_d}" fill="#E2F8FF" opacity="0.96" />
          <path d="{iris_ring_d}" fill="none" stroke="#1E4C9A" stroke-width="2.0" opacity="0.44" />
          <ellipse cx="{ix:.1f}" cy="{iy + 1.0:.1f}" rx="{irx * 0.33:.1f}" ry="{iry * 0.35:.1f}" fill="#122142" opacity="0.88" />
          <ellipse cx="{ix:.1f}" cy="{iy - iry * 0.76:.1f}" rx="{irx * 1.3:.1f}" ry="{iry * 0.74:.1f}" fill="#14244A" opacity="0.50" />
        </g>
        <ellipse cx="{ix:.1f}" cy="{iy:.1f}" rx="{irx:.1f}" ry="{iry:.1f}" fill="none" stroke="#182C56" stroke-width="1.6" opacity="0.60" />
      </g>
      <path d="{lash}" fill="#22283A" />
      <path d="{wing}" fill="#22283A" />
      <path d="{sub_lash}" fill="#2E364D" opacity="0.82" />
      <path d="{lower_accent}" fill="#6F7A94" opacity="0.52" />
      <path d="{crease}" fill="#826D76" opacity="0.46" />
      <ellipse cx="{hl1x:.1f}" cy="{hl1y:.1f}" rx="{irx * 0.28:.1f}" ry="{iry * 0.21:.1f}" transform="rotate(-20 {hl1x:.1f} {hl1y:.1f})" fill="#FFFFFF" opacity="0.98" />
      <circle cx="{hl2x:.1f}" cy="{hl2y:.1f}" r="{irx * 0.125:.1f}" fill="#F6FCFF" opacity="0.96" />
      <path d="{sparkle_d(star_x, star_y, irx * 0.16)}" fill="#FFFFFF" opacity="0.88" />
    </g>
    """
    return defs, group


def build_avatar_svg() -> str:
    # ---- 1. Graceful 3/4 Face (near ear on LEFT, soft chin & cheek) ----
    face_d = (
        "M 632,310 "
        "C 656,372 666,434 660,478 "
        "C 664,512 658,550 638,580 "
        "C 620,610 590,636 560,642 "
        "C 504,638 438,602 398,548 "
        "C 374,510 360,448 362,380 "
        "C 364,296 434,240 528,242 "
        "C 590,244 620,274 632,310 Z"
    )
    cheek_ink = tapered_stroke_d(
        [
            ((662, 490), (662, 534), (646, 574), (620, 602)),
            ((620, 602), (600, 626), (578, 639), (558, 642)),
            ((558, 642), (520, 638), (470, 616), (432, 584)),
        ],
        lambda u: 2.2 * smooth_taper(u, peak_u=0.45),
        samples_per_seg=20,
    )
    ear_d = "M 382,476 C 352,462 332,486 342,522 C 350,548 372,562 394,552 Z"

    # ---- 2. Soft Luminous Eyes & Brows (slightly fuller vertical iris for gentle gaze) ----
    e_near_defs, e_near_g = build_sky_eye(
        "e-near",
        cx=484.0,
        cy=472.0,
        rx=46.5,
        ry=38.0,
        iris_rx=34.0,
        iris_ry=37.5,
        iris_dx=3.5,
        tilt_deg=1.4,
        mirror=False,
    )
    e_far_defs, e_far_g = build_sky_eye(
        "e-far",
        cx=616.0,
        cy=470.0,
        rx=39.0,
        ry=35.5,
        iris_rx=29.5,
        iris_ry=34.0,
        iris_dx=1.0,
        tilt_deg=-1.8,
        mirror=True,
    )

    brow_near = tapered_stroke_d(
        [((420, 408), (452, 394), (494, 394), (530, 406))],
        lambda u: 3.8 * smooth_taper(u, peak_u=0.42, start_w=0.08, end_w=0.12),
    )
    brow_far = tapered_stroke_d(
        [((588, 406), (608, 396), (638, 396), (658, 408))],
        lambda u: 3.6 * smooth_taper(u, peak_u=0.58, start_w=0.12, end_w=0.10),
    )

    nose_shadow_d = "M 564,488 L 574,524 L 558,528 C 562,512 563,500 564,488 Z"
    nose_tip_ink = tapered_stroke_d(
        [((572, 520), (576, 526), (573, 530), (566, 531))],
        lambda u: 1.7 * smooth_taper(u, peak_u=0.5),
    )
    lip_upper = (
        "M 586,576 C 576,568 566,568 560,572 C 552,568 540,568 528,575 "
        "C 540,582 552,583 560,581 C 568,583 578,581 586,576 Z"
    )
    lip_lower = "M 582,578 C 570,593 542,593 532,577 C 546,583 570,583 582,578 Z"
    mouth_ink = tapered_stroke_d(
        [((588, 574), (572, 582), (544, 582), (526, 573))],
        lambda u: 1.8 * smooth_taper(u, peak_u=0.5, start_w=0.10, end_w=0.10),
    )

    # ---- 3. Soft Wavy Shoulder-Length Ash-Silver Hair (Natural S-Curves, NO Cone Pyramid!) ----
    back_hair_d = (
        "M 516,162 "
        "C 398,164 304,234 274,364 "
        "C 246,484 252,618 282,726 "
        "C 302,796 344,852 406,876 "
        "L 622,876 "
        "C 686,850 726,792 742,720 "
        "C 766,612 762,482 730,362 "
        "C 696,236 620,162 516,162 Z"
    )
    # Soft outer wavy hair ends curling delicately around shoulders
    wave_end_l = (
        "M 278,686 C 266,758 284,824 334,864 "
        "C 324,812 328,760 344,712 Z"
    )
    wave_end_r = (
        "M 738,676 C 756,748 742,818 692,864 "
        "C 702,810 698,756 680,708 Z"
    )

    # Continuous flowing front hair + fuller wispy layered bangs gently grazing brows
    front_hair_d = (
        "M 586,184 "
        # Smooth right temple & cheek-framing wave draping naturally inward over right collarbone
        "C 662,202 722,282 740,398 "
        "C 756,500 748,622 712,732 "
        "C 692,792 660,842 618,872 "
        "C 652,806 672,720 676,632 "
        "C 680,546 676,456 654,386 "
        # Fuller, softer layered bangs with natural curved wisps reaching brow line
        "C 644,352 628,326 608,314 "
        "C 626,356 632,402 622,442 "
        "C 610,404 598,364 578,328 "
        "C 582,374 574,416 552,448 "
        "C 550,406 542,366 524,328 "
        "C 514,370 500,412 476,444 "
        "C 478,402 478,362 470,328 "
        "C 452,362 436,398 418,432 "
        "C 418,398 420,364 426,336 "
        # Left temple sweep tucking cleanly behind near ear
        "C 398,366 386,408 384,454 "
        "C 382,482 386,506 394,524 "
        "C 366,484 334,474 328,506 "
        "C 324,540 344,570 374,576 "
        # Lush continuous left side-hair curving gracefully inward over left blazer shoulder
        "C 340,642 332,728 362,812 "
        "C 374,846 394,876 420,894 "
        "C 362,866 312,814 286,742 "
        "C 254,654 248,542 262,430 "
        "C 278,312 326,226 398,184 "
        "C 456,152 526,156 586,184 Z"
    )
    # Soft face-framing left cheek tendril + airy center micro-wisp + soft shoulder ribbon-locks
    ear_tendril = (
        "M 394,450 C 388,522 406,600 452,664 "
        "C 420,612 408,542 410,478 Z"
    )
    center_wisp_1 = (
        "M 538,328 C 532,372 522,412 504,442 "
        "C 516,406 524,368 526,330 Z"
    )
    center_wisp_2 = (
        "M 454,332 C 440,368 428,402 414,428 "
        "C 424,398 434,366 442,334 Z"
    )
    front_shoulder_lock_r = (
        "M 664,578 C 686,674 676,772 624,854 "
        "C 650,784 656,704 646,626 Z"
    )
    # Playful tiny loose hair strand drifting softly near crown
    crown_wisp = tapered_stroke_d(
        [((544, 170), (508, 134), (452, 134), (416, 158))],
        lambda u: 5.5 * smooth_taper(u, peak_u=0.30, start_w=0.35),
    )

    # Silky white-silver crown sheen ribbons + delicate hair part accents
    hl_arc1 = "M 652,292 C 622,258 580,240 534,238 C 568,254 606,274 638,300 Z"
    hl_arc2 = "M 516,238 C 458,238 398,260 348,302 C 390,282 448,266 510,262 Z"
    hl_arc3 = "M 332,318 C 304,346 286,382 274,420 C 296,388 318,356 342,332 Z"
    hl_sub1 = "M 596,284 Q 560,274 524,276 Q 558,288 590,292 Z"
    hl_sub2 = "M 470,282 Q 424,292 384,314 Q 424,306 466,294 Z"
    hl_side_l = "M 314,478 C 292,566 296,668 338,764 C 314,668 310,568 330,488 Z"
    hl_side_r = "M 700,434 C 720,520 712,616 676,704 C 698,618 704,524 686,444 Z"

    # Subtle tapered hair-flow interior strokes (lineless elegance, zero harsh black border!)
    flow_1 = tapered_stroke_d(
        [((522, 184), (464, 212), (402, 266), (366, 336))],
        lambda u: 2.2 * smooth_taper(u, peak_u=0.4),
    )
    flow_2 = tapered_stroke_d(
        [((528, 184), (586, 210), (644, 262), (682, 336))],
        lambda u: 2.2 * smooth_taper(u, peak_u=0.4),
    )
    flow_3 = tapered_stroke_d(
        [((354, 622), (344, 706), (364, 790), (408, 862))],
        lambda u: 2.0 * smooth_taper(u, peak_u=0.5),
    )
    flow_4 = tapered_stroke_d(
        [((682, 608), (692, 694), (674, 780), (632, 850))],
        lambda u: 2.0 * smooth_taper(u, peak_u=0.5),
    )
    hair_rim_top = tapered_stroke_d(
        [
            ((622, 198), (530, 156), (402, 168), (318, 242)),
            ((318, 242), (274, 290), (254, 360), (248, 444)),
        ],
        lambda u: 10.5 * smooth_taper(u, peak_u=0.45),
    )

    # ---- 4. Neck, Crisp Collared Shirt, Tailored Navy-Slate Blazer & Camera Strap ----
    neck_d = (
        "M 568,616 C 568,684 582,742 628,782 "
        "C 566,838 470,838 414,778 "
        "C 450,734 464,676 464,606 Z"
    )
    neck_cast_shadow = "M 572,618 C 548,692 502,714 456,674 L 458,602 L 572,612 Z"
    shirt_d = (
        "M 232,1024 C 266,876 334,792 420,758 "
        "C 476,832 562,832 614,758 "
        "C 706,792 774,876 810,1024 Z"
    )
    collar_l = "M 424,748 L 480,858 L 520,820 L 444,736 Z"
    collar_r = "M 608,748 L 558,856 L 520,820 L 592,736 Z"
    blazer_l = (
        "M 134,1024 C 168,862 244,772 372,740 "
        "L 426,762 C 376,850 346,938 326,1024 Z"
    )
    blazer_r = (
        "M 896,1024 C 862,862 784,772 656,740 "
        "L 604,762 C 654,850 684,938 704,1024 Z"
    )
    lapel_l = "M 372,740 L 430,762 L 384,884 L 326,842 Z"
    lapel_r = "M 656,740 L 600,762 L 646,884 L 704,842 Z"
    strap_d = (
        "M 664,744 C 630,810 596,910 572,1024 "
        "L 622,1024 C 644,918 674,824 704,760 Z"
    )

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" role="img" aria-label="repost-bot original sunlit editorial anime mascot">
  <defs>
    <!-- Bright Daylight Studio Wall -->
    <linearGradient id="studio-wall" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#EFF5FD" />
      <stop offset="52%" stop-color="#DDE9F7" />
      <stop offset="100%" stop-color="#C2D6EE" />
    </linearGradient>
    <linearGradient id="sun-shaft" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.74" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0" />
    </linearGradient>

    <!-- Silky Ash-Silver / Pearl-Platinum Hair -->
    <linearGradient id="hair-base" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#F2F5FA" />
      <stop offset="40%" stop-color="#D7DFEC" />
      <stop offset="80%" stop-color="#B0BDD2" />
      <stop offset="100%" stop-color="#8C9BB6" />
    </linearGradient>
    <linearGradient id="hair-back" x1="0.2" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="#BAC6DA" />
      <stop offset="55%" stop-color="#96A5BF" />
      <stop offset="100%" stop-color="#7685A2" />
    </linearGradient>
    <linearGradient id="hair-hl" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.96" />
      <stop offset="60%" stop-color="#F4F8FF" stop-opacity="0.62" />
      <stop offset="100%" stop-color="#D7DFEC" stop-opacity="0" />
    </linearGradient>
    <radialGradient id="bang-tip-velvet" cx="50%" cy="62%" r="50%">
      <stop offset="0%" stop-color="#FDE3D9" stop-opacity="0.36" />
      <stop offset="64%" stop-color="#F3D2CC" stop-opacity="0.14" />
      <stop offset="100%" stop-color="#F3D2CC" stop-opacity="0" />
    </radialGradient>

    <!-- Luminous Porcelain Skin -->
    <linearGradient id="skin-grad" x1="0.85" y1="0.08" x2="0.12" y2="0.95">
      <stop offset="0%" stop-color="#FFF9F5" />
      <stop offset="64%" stop-color="#FDE8DF" />
      <stop offset="100%" stop-color="#EFC6BE" />
    </linearGradient>
    <radialGradient id="blush" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#F98E98" stop-opacity="0.40" />
      <stop offset="62%" stop-color="#F98E98" stop-opacity="0.13" />
      <stop offset="100%" stop-color="#F98E98" stop-opacity="0" />
    </radialGradient>

    <!-- Tailored Navy-Slate Blazer -->
    <linearGradient id="blazer-grad" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0%" stop-color="#485B7B" />
      <stop offset="55%" stop-color="#354561" />
      <stop offset="100%" stop-color="#243047" />
    </linearGradient>
    <linearGradient id="clip-cobalt" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#60A5FA" />
      <stop offset="52%" stop-color="#2563EB" />
      <stop offset="100%" stop-color="#1D4ED8" />
    </linearGradient>

    <clipPath id="clip-face"><path d="{face_d}" /></clipPath>
    <clipPath id="clip-neck"><path d="{neck_d}" /></clipPath>
    <clipPath id="clip-shirt"><path d="{shirt_d}" /></clipPath>
    <clipPath id="clip-fhair"><path d="{front_hair_d}" /></clipPath>

    <filter id="blur-soft" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="4.5" />
    </filter>
    <filter id="sun-soft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="14" />
    </filter>
    <filter id="riso-grain" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.80" numOctaves="2" seed="31" result="noise" />
      <feColorMatrix type="saturate" values="0" in="noise" result="mono" />
      <feComponentTransfer in="mono" result="faint">
        <feFuncA type="linear" slope="0.022" />
      </feComponentTransfer>
      <feBlend in="SourceGraphic" in2="faint" mode="overlay" />
    </filter>
    {e_near_defs}
    {e_far_defs}
  </defs>

  <g filter="url(#riso-grain)">
    <!-- LAYER 1: Sunlit Architectural Studio Backdrop -->
    <rect width="1024" height="1024" fill="url(#studio-wall)" />
    <rect x="816" y="0" width="208" height="1024" fill="#B5CBE5" opacity="0.56" />
    <rect x="116" y="0" width="28" height="1024" fill="#C4D6EC" opacity="0.62" />
    <polygon points="0,120 420,0 760,1024 180,1024" fill="url(#sun-shaft)" filter="url(#sun-soft)" />
    <polygon points="0,240 240,140 520,1024 0,1024" fill="#FFFFFF" opacity="0.22" filter="url(#sun-soft)" />

    <!-- LAYER 2: Soft Wavy Shoulder-Length Back Hair -->
    <path d="{back_hair_d}" fill="url(#hair-back)" />
    <path d="{wave_end_l}" fill="#9AA8C2" />
    <path d="{wave_end_r}" fill="#8C9BB6" />
    <path d="M 294,284 C 248,386 244,510 272,630 C 266,516 276,404 314,304 Z" fill="#FFFFFF" opacity="0.46" />

    <!-- LAYER 3: Crisp White Collared Shirt, Tailored Navy-Slate Blazer & Camera Strap -->
    <path d="{shirt_d}" fill="#FFFFFF" />
    <g clip-path="url(#clip-shirt)">
      <path d="M 498,812 L 382,1024 L 204,1024 L 204,760 L 420,758 Z" fill="#DFE7F2" opacity="0.72" />
      <line x1="518" y1="836" x2="508" y2="1024" stroke="#CBD6E6" stroke-width="2.4" />
      <circle cx="515" cy="894" r="4.8" fill="#DCE5F2" stroke="#B6C4D8" stroke-width="1.4" />
      <circle cx="511" cy="966" r="4.8" fill="#DCE5F2" stroke="#B6C4D8" stroke-width="1.4" />
    </g>

    <path d="{blazer_l}" fill="url(#blazer-grad)" />
    <path d="{blazer_r}" fill="url(#blazer-grad)" />
    <path d="{lapel_l}" fill="#53688B" />
    <path d="{lapel_r}" fill="#44587A" />
    <path d="M 144,1024 C 176,874 248,784 372,746 C 260,796 192,884 162,1024 Z" fill="#A9C4E8" opacity="0.46" />

    <path d="{collar_l}" fill="#FFFFFF" stroke="#B6C4D8" stroke-width="1.8" stroke-linejoin="round" />
    <path d="{collar_r}" fill="#F2F6FC" stroke="#B6C4D8" stroke-width="1.8" stroke-linejoin="round" />

    <!-- Matte charcoal camera strap -->
    <path d="{strap_d}" fill="#262E3D" />
    <path d="M 676,752 C 644,816 612,914 588,1024" fill="none" stroke="#47556E" stroke-width="3" opacity="0.72" />
    <rect x="576" y="948" width="44" height="30" rx="7" transform="rotate(14 598 963)" fill="#1C2330" stroke="#4B5B76" stroke-width="2" />

    <!-- Neck + Crisp Chin Shadow -->
    <path d="{neck_d}" fill="url(#skin-grad)" />
    <g clip-path="url(#clip-neck)">
      <path d="{neck_cast_shadow}" fill="#D6A4A4" opacity="0.80" />
      <path d="M 508,764 Q 474,762 444,740" fill="none" stroke="#C69498" stroke-width="2.0" stroke-linecap="round" opacity="0.54" />
    </g>

    <!-- LAYER 4: Graceful 3/4 Face & Luminous Sky-Sapphire Eyes -->
    <g id="face-group">
      <path d="{ear_d}" fill="#F2CBC1" />
      <path d="M 372,494 C 354,488 346,502 354,524" fill="none" stroke="#AE7A7A" stroke-width="1.8" stroke-linecap="round" opacity="0.65" />
      <circle cx="362" cy="552" r="6.2" fill="#DCE8F8" stroke="#6E82A4" stroke-width="1.5" />
      <circle cx="360" cy="550" r="2.2" fill="#FFFFFF" opacity="0.96" />

      <path d="{face_d}" fill="url(#skin-grad)" />
      <g clip-path="url(#clip-face)">
        <path d="M 436,338 C 392,434 402,542 464,608 C 502,636 536,644 568,646 L 344,650 L 344,324 Z" fill="#E3B6B8" opacity="0.34" />
        <path d="M 658,464 C 660,530 636,586 586,630 C 620,588 642,534 642,472 Z" fill="#FFFFFF" opacity="0.78" />
        <ellipse cx="468" cy="532" rx="52" ry="26" fill="url(#blush)" />
        <ellipse cx="622" cy="530" rx="44" ry="24" fill="url(#blush)" />
        <path d="{front_hair_d}" fill="#C89DA6" opacity="0.28" transform="translate(-4, 14)" />
      </g>

      <path d="{cheek_ink}" fill="#825358" />
      {e_near_g}
      {e_far_g}
      <path d="{nose_shadow_d}" fill="#DFB0B2" opacity="0.62" />
      <path d="{nose_tip_ink}" fill="#8C595E" />
      <ellipse cx="566" cy="522" rx="2.8" ry="1.6" fill="#FFFFFF" opacity="0.88" />

      <path d="{lip_lower}" fill="#F6A2A6" />
      <path d="{lip_upper}" fill="#DE7B84" opacity="0.86" />
      <path d="{mouth_ink}" fill="#9A4E5A" />
      <ellipse cx="554" cy="584" rx="6.4" ry="2.0" fill="#FFF8FA" opacity="0.86" />
      <path d="M 570,597 Q 558,602 544,597 Q 558,600 570,597 Z" fill="#DDA8A8" opacity="0.66" />
    </g>

    <!-- LAYER 5: Silky Layered Ash-Silver Front Hair (Lineless Editorial Planes + Soft Flow Lines) -->
    <g id="front-hair">
      <path d="{ear_tendril}" fill="#B4C0D4" />
      <path d="{front_shoulder_lock_r}" fill="url(#hair-base)" />
      <path d="{front_hair_d}" fill="url(#hair-base)" />
      <path d="{center_wisp_1}" fill="url(#hair-base)" />
      <path d="{center_wisp_2}" fill="url(#hair-base)" />
      <g clip-path="url(#clip-fhair)">
        <path d="M 406,256 C 328,318 286,428 288,556 C 290,664 332,764 402,846 C 314,782 260,676 252,550 C 244,418 294,302 406,256 Z" fill="#7D8CA8" opacity="0.44" />
        <ellipse cx="526" cy="432" rx="164" ry="54" fill="url(#bang-tip-velvet)" />
        <path d="{hl_arc1}" fill="url(#hair-hl)" opacity="0.94" />
        <path d="{hl_arc2}" fill="url(#hair-hl)" opacity="0.94" />
        <path d="{hl_arc3}" fill="url(#hair-hl)" opacity="0.82" />
        <path d="{hl_sub1}" fill="#FFFFFF" opacity="0.54" />
        <path d="{hl_sub2}" fill="#FFFFFF" opacity="0.54" />
        <path d="{hl_side_l}" fill="url(#hair-hl)" opacity="0.72" />
        <path d="{hl_side_r}" fill="url(#hair-hl)" opacity="0.64" />
        <path d="{hair_rim_top}" fill="#FFFFFF" opacity="0.92" filter="url(#blur-soft)" />
      </g>
      <path d="{crown_wisp}" fill="#CED7E6" />
      <path d="{flow_1}" fill="#8290AC" opacity="0.48" />
      <path d="{flow_2}" fill="#8290AC" opacity="0.44" />
      <path d="{flow_3}" fill="#7C8AA6" opacity="0.42" />
      <path d="{flow_4}" fill="#7C8AA6" opacity="0.42" />

      <path d="{brow_near}" fill="#6F7D96" opacity="0.66" />
      <path d="{brow_far}" fill="#6F7D96" opacity="0.66" />

      <!-- Minimalist Sleek Cobalt Hairpin -->
      <g transform="translate(364, 380) rotate(-28)">
        <path d="M -30,-7 L 26,-11 C 32,-11 34,-3 28,-2 L -28,7 C -36,8 -37,-7 -30,-7 Z" fill="#1E2942" opacity="0.26" transform="translate(2, 4)" />
        <path d="M -30,-7 L 26,-11 C 32,-11 34,-3 28,-2 L -28,7 C -36,8 -37,-7 -30,-7 Z" fill="url(#clip-cobalt)" stroke="#1E3A8A" stroke-width="2.0" />
        <path d="M -22,-3 L 18,-6" fill="none" stroke="#DBEAFE" stroke-width="2.6" stroke-linecap="round" opacity="0.86" />
      </g>
    </g>

    <!-- LAYER 6: Soft Morning Sunlight Atmospheric Lift -->
    <circle cx="340" cy="220" r="460" fill="url(#sun-shaft)" opacity="0.26" style="mix-blend-mode: screen;" />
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
