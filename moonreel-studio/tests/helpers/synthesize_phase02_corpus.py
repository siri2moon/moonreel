#!/usr/bin/env python3
"""
Synthesizes 8 legally reusable, 100% studio-generated ground-truth reference videos
covering all 8 required Phase 02 test categories:
  1. live_action       — simulated natural optics, depth-of-field gradient, sensor grain, handheld micro-jitter & camera metadata
  2. ai_animation      — vivid 24fps stylized CG/cel shaded multi-cut fantasy scene with zero sensor grain
  3. stickman          — monochrome articulated stick-figure walking & gesturing across 3 cuts on clean light ground
  4. hand_drawn        — 9:16 warm cream paper (#F8F6EF) with jittered ink outlines & 3 wax-crayon accents, 15% bottom safe zone
  5. motion_graphics   — bold kinetic typography & animated bar chart cards with cut-aligned audio transients
  6. stock_footage     — 16:9 multi-shot smooth gimbal-pan natural landscape/skyline texture without camera EXIF tags
  7. mixed_media       — 3-shot hybrid alternating kinetic title card -> #F8F6EF hand-drawn diagram -> grainy camera shot
  8. ambiguous         — ultra-low-contrast misty gray hold with near-zero motion & silent audio (must abstain -> UNKNOWN)
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
from pathlib import Path

import cv2
import numpy as np


def encode_frames_to_mp4(
    frames_bgr: list[np.ndarray],
    fps: int,
    out_path: Path,
    *,
    audio_mode: str = "music",
    camera_meta: bool = False,
    subtitle_text: str | None = None,
) -> None:
    h, w = frames_bgr[0].shape[:2]
    dur = len(frames_bgr) / float(fps)
    raw_vid = out_path.with_suffix(".raw.avi")
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    vw = cv2.VideoWriter(str(raw_vid), fourcc, float(fps), (w, h))
    for frm in frames_bgr:
        vw.write(frm)
    vw.release()

    cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(raw_vid)]
    if audio_mode == "speech_like":
        # Modulated broadband speech-formant-like noise (350-2800Hz modulated at 4.5Hz syllabic rate)
        af = "anoisesrc=d={d}:c=pink:r=16000:a=0.18,highpass=f=320,lowpass=f=2900,tremolo=f=4.5:d=0.85".format(
            d=f"{dur:.2f}"
        )
        cmd += ["-f", "lavfi", "-i", af]
    elif audio_mode == "music":
        af = f"sine=frequency=330:duration={dur:.2f}:sample_rate=16000,volume=0.12"
        cmd += ["-f", "lavfi", "-i", af]

    srt_file: Path | None = None
    if subtitle_text:
        srt_file = out_path.with_suffix(".tmp.srt")
        srt_file.write_text(
            f"1\n00:00:00,200 --> 00:00:{min(9, int(dur)):02d},000\n{subtitle_text}\n\n",
            encoding="utf-8",
        )
        cmd += ["-i", str(srt_file)]

    cmd += ["-map", "0:v:0"]
    if audio_mode != "silent":
        cmd += ["-map", "1:a:0", "-c:a", "aac", "-b:a", "96k"]
    if srt_file is not None:
        sub_idx = 2 if audio_mode != "silent" else 1
        cmd += ["-map", f"{sub_idx}:s:0", "-c:s", "mov_text"]

    if camera_meta:
        cmd += [
            "-metadata",
            "make=MoonReelOptics",
            "-metadata",
            "model=PocketCinema30",
        ]

    cmd += [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-shortest",
        str(out_path),
    ]
    subprocess.run(cmd, check=True)
    raw_vid.unlink(missing_ok=True)
    if srt_file is not None:
        srt_file.unlink(missing_ok=True)


def make_natural_photo_frame(w: int, h: int, t: float, rng: np.random.Generator, scene_seed: int, handheld: bool) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    jx = math.sin(t * 7.3 + scene_seed) * (3.5 if handheld else 0.0) + (t * 14.0 if not handheld else 0.0)
    jy = math.cos(t * 5.9 + scene_seed) * (2.5 if handheld else 0.0)
    x_s = xx + jx
    y_s = yy + jy

    # Rich multi-frequency natural sky/foliage/architecture continuous tonal field
    b = 95 + 55 * np.sin(x_s / 55.0 + scene_seed) + 35 * np.cos(y_s / 42.0)
    g = 110 + 50 * np.cos((x_s + y_s) / 48.0 + scene_seed) + 28 * np.sin(y_s / 27.0)
    r = 125 + 60 * np.sin(y_s / 64.0 + scene_seed * 0.7) + 30 * np.cos(x_s / 33.0)
    img = np.stack([b, g, r], axis=-1)

    # Moving foreground subject with soft bokeh edge + realistic ISO sensor grain
    cx = int(w * (0.38 + 0.14 * math.sin(t * 1.4 + scene_seed)))
    cy = int(h * 0.56)
    subj = np.zeros((h, w, 3), dtype=np.float32)
    cv2.ellipse(subj, (cx, cy), (int(w * 0.16), int(h * 0.24)), 0, 0, 360, (68, 96, 142), -1)
    cv2.circle(subj, (cx, int(h * 0.30)), int(w * 0.09), (142, 168, 208), -1)
    subj = cv2.GaussianBlur(subj, (15, 15), 4.0)
    mask = (np.sum(subj, axis=-1, keepdims=True) > 15).astype(np.float32)
    mask = cv2.GaussianBlur(mask, (11, 11), 3.0)[..., None] if mask.ndim == 2 else mask
    if mask.ndim == 2:
        mask = mask[..., None]
    img = img * (1.0 - 0.75 * mask) + subj * 0.75

    # Realistic optical sensor noise (sigma ~ 9 before H.264 -> ~4.5 after decode)
    noise = rng.normal(0.0, 9.5, size=(h, w, 3)).astype(np.float32)
    img = np.clip(img + noise, 8, 248).astype(np.uint8)
    return img


def draw_stickman(img: np.ndarray, cx: int, cy: int, scale: float, phase: float, color: tuple[int, int, int]) -> None:
    r_head = int(22 * scale)
    cv2.circle(img, (cx, cy - int(65 * scale)), r_head, color, 4, cv2.LINE_AA)
    hip_y = cy + int(15 * scale)
    neck_y = cy - int(43 * scale)
    cv2.line(img, (cx, neck_y), (cx, hip_y), color, 4, cv2.LINE_AA)
    swing = int(28 * scale * math.sin(phase))
    cv2.line(img, (cx, neck_y + int(12 * scale)), (cx - int(34 * scale), neck_y + int(34 * scale) - swing), color, 4, cv2.LINE_AA)
    cv2.line(img, (cx, neck_y + int(12 * scale)), (cx + int(36 * scale), neck_y + int(22 * scale) + swing), color, 4, cv2.LINE_AA)
    cv2.line(img, (cx, hip_y), (cx - int(24 * scale) + swing // 2, hip_y + int(56 * scale)), color, 4, cv2.LINE_AA)
    cv2.line(img, (cx, hip_y), (cx + int(24 * scale) - swing // 2, hip_y + int(56 * scale)), color, 4, cv2.LINE_AA)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(20261209)

    manifest: list[dict] = []

    # 1. Live-Action Reference (30fps, 3 shots, camera metadata + embedded speech subtitle)
    f1: list[np.ndarray] = []
    for shot_i in range(3):
        for k in range(45):  # 1.5s * 3 = 4.5s @ 30fps
            f1.append(make_natural_photo_frame(640, 360, k / 30.0, rng, shot_i * 7 + 1, handheld=True))
    p1 = out_dir / "01_live_action_camera.mp4"
    encode_frames_to_mp4(
        f1,
        30,
        p1,
        audio_mode="speech_like",
        camera_meta=True,
        subtitle_text="Walking through the daily travel market vlog routine.",
    )
    manifest.append(
        {
            "filename": p1.name,
            "path": str(p1),
            "category": "live_action",
            "expectedPrimaryFamilies": ["live-action", "stock-footage"],
            "expectedSecondaryAllowed": ["photorealistic"],
            "humanGroundTruthNote": "30fps handheld camera footage with sensor grain, natural bokeh gradients, and camera make/model metadata.",
        }
    )

    # 2. AI Animation Reference (24fps, vivid saturated stylized cel/3D animation, zero sensor grain)
    f2: list[np.ndarray] = []
    palettes_bgr = [
        ((155, 65, 35), (60, 185, 245), (210, 95, 195)),
        ((95, 45, 130), (240, 190, 50), (80, 215, 150)),
        ((45, 115, 165), (75, 140, 250), (190, 220, 90)),
    ]
    for shot_i, pal in enumerate(palettes_bgr):
        for k in range(36):  # 1.5s * 3 = 4.5s @ 24fps
            t = k / 24.0
            h, w = 640, 360
            yy = np.linspace(0, 1, h, dtype=np.float32)[:, None]
            bg = (
                np.array(pal[0], dtype=np.float32) * (1.0 - 0.45 * yy)
                + np.array(pal[2], dtype=np.float32) * (0.45 * yy)
            )
            frm = np.broadcast_to(bg[:, None, :], (h, w, 3)).copy().astype(np.uint8)
            cx = int(w * (0.32 + 0.35 * (k / 36.0)))
            cy = int(h * (0.52 + 0.06 * math.sin(t * 5.0)))
            cv2.circle(frm, (cx, cy), 72, pal[1], -1, cv2.LINE_AA)
            cv2.circle(frm, (cx - 18, cy - 16), 22, (245, 245, 250), -1, cv2.LINE_AA)
            cv2.ellipse(frm, (w - cx // 2, int(h * 0.72)), (95, 38), 0, 0, 360, pal[2], -1, cv2.LINE_AA)
            f2.append(frm)
    p2 = out_dir / "02_ai_animation_stylized.mp4"
    encode_frames_to_mp4(f2, 24, p2, audio_mode="music")
    manifest.append(
        {
            "filename": p2.name,
            "path": str(p2),
            "category": "ai_animation",
            "expectedPrimaryFamilies": ["2d-cartoon", "3d-cartoon", "photorealistic"],
            "expectedSecondaryAllowed": ["motion-graphics"],
            "humanGroundTruthNote": "24fps saturated noise-free stylized cel/3D character animation across 3 color-keyed shots.",
        }
    )

    # 3. Stickman Reference (24fps, monochrome black stick-figure on crisp white ground across 3 cuts)
    f3: list[np.ndarray] = []
    for shot_i in range(3):
        for k in range(36):
            frm = np.full((640, 360, 3), 247, dtype=np.uint8)
            # Horizon ground line
            cv2.line(frm, (30, 470), (330, 470), (25, 25, 25), 3, cv2.LINE_AA)
            cx = 110 + int(k * 3.8) if shot_i % 2 == 0 else 180
            scale = 1.0 if shot_i != 1 else 1.35
            draw_stickman(frm, cx, 395, scale, k * 0.35 + shot_i, (18, 18, 18))
            if shot_i == 2:
                draw_stickman(frm, 255, 395, 0.95, -k * 0.25, (18, 18, 18))
            f3.append(frm)
    p3 = out_dir / "03_stickman_monochrome.mp4"
    encode_frames_to_mp4(f3, 24, p3, audio_mode="speech_like")
    manifest.append(
        {
            "filename": p3.name,
            "path": str(p3),
            "category": "stickman",
            "expectedPrimaryFamilies": ["stickman", "whiteboard"],
            "expectedSecondaryAllowed": ["hand-drawn"],
            "humanGroundTruthNote": "High-contrast monochrome articulated stickman figures on clean light ground.",
        }
    )

    # 4. Hand-Drawn Crayon Reference (9:16 warm paper #F8F6EF + 3 wax-crayon accents + 15% bottom safe area)
    f4: list[np.ndarray] = []
    # #F8F6EF in BGR is (239, 246, 248)
    accents_bgr = [(70, 57, 230), (188, 158, 33), (3, 183, 255)]  # tomato red, cobalt blue, sunflower yellow
    for shot_i in range(3):
        for k in range(36):
            frm = np.full((640, 360, 3), (239, 246, 248), dtype=np.uint8)
            shift = int(8 * math.sin(k * 0.3))
            # Colored wax-crayon patches + dark hand-drawn outlines above y=520 (preserving bottom 15% safe zone!)
            cv2.circle(frm, (115 + shift, 210 + shot_i * 25), 42, accents_bgr[shot_i % 3], -1, cv2.LINE_AA)
            cv2.circle(frm, (115 + shift, 210 + shot_i * 25), 43, (28, 28, 30), 4, cv2.LINE_AA)
            cv2.rectangle(
                frm,
                (185, 280 - shift),
                (295, 370 - shift),
                accents_bgr[(shot_i + 1) % 3],
                -1,
            )
            cv2.rectangle(frm, (185, 280 - shift), (295, 370 - shift), (28, 28, 30), 4)
            cv2.line(frm, (80, 430), (280, 425 + shift // 2), accents_bgr[(shot_i + 2) % 3], 7, cv2.LINE_AA)
            draw_stickman(frm, 115 + shift, 380, 0.75, k * 0.25, (28, 28, 30))
            f4.append(frm)
    p4 = out_dir / "04_hand_drawn_warm_paper.mp4"
    encode_frames_to_mp4(f4, 24, p4, audio_mode="speech_like")
    manifest.append(
        {
            "filename": p4.name,
            "path": str(p4),
            "category": "hand_drawn",
            "expectedPrimaryFamilies": ["hand-drawn"],
            "expectedSecondaryAllowed": ["whiteboard", "2d-cartoon"],
            "humanGroundTruthNote": "9:16 warm-white paper (#F8F6EF) canvas with dark ink strokes, 3 wax-crayon accents, and empty 15% bottom margin.",
        }
    )

    # 5. Motion Graphics & Kinetic Typography Reference (bold text headlines + animated bar chart)
    f5: list[np.ndarray] = []
    headlines = [
        ("FINANCE", "GROWTH 42%"),
        ("REVENUE", "INDEX 2026"),
        ("PROFIT", "MARGIN UP"),
    ]
    bg_cards = [(28, 22, 18), (36, 26, 16), (22, 30, 24)]
    for shot_i, (h1, h2) in enumerate(headlines):
        for k in range(36):
            frm = np.full((640, 360, 3), bg_cards[shot_i], dtype=np.uint8)
            bar_w = int(60 + k * 5.5)
            cv2.rectangle(frm, (36, 120), (324, 126), (131, 183, 214), -1)
            cv2.putText(frm, h1, (38, 230), cv2.FONT_HERSHEY_DUPLEX, 1.55, (255, 255, 255), 3, cv2.LINE_AA)
            cv2.putText(frm, h2, (38, 305), cv2.FONT_HERSHEY_DUPLEX, 1.25, (90, 210, 255), 3, cv2.LINE_AA)
            cv2.rectangle(frm, (38, 380), (min(320, 38 + bar_w), 430), (90, 210, 255), -1)
            cv2.rectangle(frm, (38, 450), (min(280, 38 + int(bar_w * 0.75)), 500), (140, 230, 140), -1)
            f5.append(frm)
    p5 = out_dir / "05_motion_graphics_kinetic.mp4"
    encode_frames_to_mp4(f5, 24, p5, audio_mode="music")
    manifest.append(
        {
            "filename": p5.name,
            "path": str(p5),
            "category": "motion_graphics",
            "expectedPrimaryFamilies": ["kinetic-typography", "motion-graphics"],
            "expectedSecondaryAllowed": ["screen-recording"],
            "humanGroundTruthNote": "Flat vector cards with large kinetic typography headlines and animated data bars.",
        }
    )

    # 6. Stock Footage B-Roll Reference (16:9 stabilized horizontal pans, natural grain, NO camera EXIF tags)
    f6: list[np.ndarray] = []
    for shot_i in range(3):
        for k in range(36):
            f6.append(make_natural_photo_frame(640, 360, k / 24.0, rng, shot_i * 19 + 50, handheld=False))
    p6 = out_dir / "06_stock_footage_broll.mp4"
    encode_frames_to_mp4(f6, 24, p6, audio_mode="music", camera_meta=False)
    manifest.append(
        {
            "filename": p6.name,
            "path": str(p6),
            "category": "stock_footage",
            "expectedPrimaryFamilies": ["stock-footage", "live-action"],
            "expectedSecondaryAllowed": ["photorealistic"],
            "humanGroundTruthNote": "16:9 multi-shot stabilized B-roll without camera EXIF tags (tests live-action vs stock B-roll probabilistic ambiguity).",
        }
    )

    # 7. Mixed Media Hybrid Reference (Shot 1: Kinetic Title Card -> Shot 2: #F8F6EF Hand-Drawn -> Shot 3: Grainy Camera)
    f7: list[np.ndarray] = []
    for k in range(36):
        frm = np.full((640, 360, 3), (24, 20, 18), dtype=np.uint8)
        cv2.putText(frm, "HYBRID", (44, 250), cv2.FONT_HERSHEY_DUPLEX, 1.7, (255, 255, 255), 3, cv2.LINE_AA)
        cv2.putText(frm, "CASE 07", (44, 330), cv2.FONT_HERSHEY_DUPLEX, 1.4, (80, 205, 255), 3, cv2.LINE_AA)
        cv2.rectangle(frm, (44, 380), (44 + k * 7, 415), (80, 205, 255), -1)
        f7.append(frm)
    for k in range(36):
        frm = np.full((640, 360, 3), (239, 246, 248), dtype=np.uint8)
        cv2.circle(frm, (130 + k * 2, 230), 46, (70, 57, 230), -1, cv2.LINE_AA)
        cv2.circle(frm, (130 + k * 2, 230), 47, (25, 25, 25), 4, cv2.LINE_AA)
        draw_stickman(frm, 200, 390, 0.85, k * 0.3, (25, 25, 25))
        f7.append(frm)
    for k in range(36):
        f7.append(make_natural_photo_frame(640, 360, k / 24.0, rng, 99, handheld=True))
    p7 = out_dir / "07_mixed_media_hybrid.mp4"
    encode_frames_to_mp4(f7, 24, p7, audio_mode="speech_like")
    manifest.append(
        {
            "filename": p7.name,
            "path": str(p7),
            "category": "mixed_media",
            "expectedPrimaryFamilies": ["hybrid-media"],
            "expectedSecondaryAllowed": ["kinetic-typography", "hand-drawn", "live-action"],
            "humanGroundTruthNote": "Multi-medium video alternating kinetic typography card, #F8F6EF hand-drawn sketch, and live camera shot.",
        }
    )

    # 8. Ambiguous Low-Signal Reference (near-uniform misty gray hold, contrast < 0.05, silent -> must emit UNKNOWN!)
    f8: list[np.ndarray] = []
    for k in range(40):
        frm = np.full((640, 360, 3), 124, dtype=np.uint8)
        frm[160:220, 120:240] = 127
        f8.append(frm)
    p8 = out_dir / "08_ambiguous_low_signal.mp4"
    encode_frames_to_mp4(f8, 20, p8, audio_mode="silent")
    manifest.append(
        {
            "filename": p8.name,
            "path": str(p8),
            "category": "ambiguous",
            "expectedPrimaryFamilies": ["unknown"],
            "expectedSecondaryAllowed": [],
            "humanGroundTruthNote": "Ultra-low-contrast motionless silent gray clip; classifier must abstain with UNKNOWN rather than hallucinating.",
        }
    )

    manifest_path = out_dir / "ground_truth_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "count": len(manifest), "manifestPath": str(manifest_path)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
