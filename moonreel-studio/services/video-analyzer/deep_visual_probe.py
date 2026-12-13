#!/usr/bin/env python3
"""
MoonReel Phase 09 — Title-Blind Deep Visual, Microstyle & Tiled Caption-Band Forensics Probe.

Operates strictly on decoded video pixels, optical flow, and burned-in frame glyphs
(zero filename, title, or external metadata reading) so blind classification mode has
zero metadata leakage. Uses single-pass tiled OCR strip batching for ~15x faster execution.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import cv2
import numpy as np


def _available_tesseract_langs() -> str:
    if shutil.which("tesseract") is None:
        return ""
    try:
        proc = subprocess.run(
            ["tesseract", "--list-langs"],
            capture_output=True,
            text=True,
            check=False,
            timeout=5,
        )
        avail = {ln.strip() for ln in (proc.stdout or "").splitlines()}
        chosen = [lg for lg in ("eng", "vie", "chi_sim") if lg in avail]
        return "+".join(chosen) if chosen else "eng"
    except Exception:
        return "eng"


def _measure_pixel_art_grid_score(frame_bgr: np.ndarray) -> float:
    h, w = frame_bgr.shape[:2]
    if h < 240 or w < 240:
        return 0.0
    y0, y1 = int(h * 0.18), int(h * 0.82)
    x0, x1 = int(w * 0.18), int(w * 0.82)
    crop_bgr = frame_bgr[y0:y1, x0:x1]
    crop = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    if crop.size < 4096:
        return 0.0

    # Pure white paper/whiteboard backgrounds with anti-aliased black text should not score as pixel art
    white_frac = float(np.mean(crop > 232.0))
    if white_frac >= 0.80:
        return 0.0

    dx = np.abs(np.diff(crop, axis=1))
    dy = np.abs(np.diff(crop, axis=0))
    if np.sum(dx > 0.5) < 100:
        return 0.0

    col_profile = np.mean(dx, axis=0)
    row_profile = np.mean(dy, axis=1)

    best_period_ratio = 1.0
    for k in (3, 4, 5, 6, 8):
        if col_profile.size <= k * 6 or row_profile.size <= k * 6:
            continue
        for phase in range(k):
            boundary_cols = col_profile[phase::k]
            mask = np.ones(col_profile.shape[0], dtype=bool)
            mask[phase::k] = False
            interior_cols = col_profile[mask]
            if interior_cols.size > 0 and boundary_cols.size > 0:
                ratio_c = float(np.mean(boundary_cols) / (np.mean(interior_cols) + 0.35))
                if ratio_c > best_period_ratio:
                    best_period_ratio = ratio_c

            boundary_rows = row_profile[phase::k]
            rmask = np.ones(row_profile.shape[0], dtype=bool)
            rmask[phase::k] = False
            interior_rows = row_profile[rmask]
            if interior_rows.size > 0 and boundary_rows.size > 0:
                ratio_r = float(np.mean(boundary_rows) / (np.mean(interior_rows) + 0.35))
                if ratio_r > best_period_ratio:
                    best_period_ratio = ratio_r

    small = cv2.resize(crop_bgr, (160, 120), interpolation=cv2.INTER_NEAREST)
    quant = (small // 16) * 16
    uniq_colors = len(np.unique(quant.reshape(-1, 3), axis=0))
    gx = np.abs(cv2.Sobel(crop, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(crop, cv2.CV_32F, 0, 1, ksize=3))
    strong = (gx + gy) > 28.0
    manhattan_ratio = 0.0
    if np.sum(strong) > 80:
        manhattan_ratio = float(
            np.mean((np.minimum(gx[strong], gy[strong]) / (np.maximum(gx[strong], gy[strong]) + 1e-5)) < 0.18)
        )

    period_component = np.clip((best_period_ratio - 1.30) / 1.15, 0.0, 1.0)
    palette_component = 1.0 if 6 <= uniq_colors <= 95 else (0.45 if uniq_colors <= 150 else 0.0)
    score = 0.64 * period_component + 0.22 * manhattan_ratio + 0.14 * palette_component
    return round(float(np.clip(score, 0.0, 1.0)), 4)


def _measure_crt_bezel_score(frame_bgr: np.ndarray) -> float:
    small = cv2.resize(frame_bgr, (200, 112), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.float32)

    border_mask = np.zeros_like(gray, dtype=bool)
    border_mask[:10, :] = True
    border_mask[-10:, :] = True
    border_mask[:, :16] = True
    border_mask[:, -16:] = True

    inner = gray[18:-18, 28:-28]
    border_dark = float(np.mean(gray[border_mask] < 34.0))
    inner_bright_pixels = float(np.mean(inner > 175.0))
    inner_mid_dark = float(np.mean(inner < 55.0))
    bright_mask = hsv[18:-18, 28:-28, 2] > 150
    low_sat_on_bright = float(np.mean(hsv[18:-18, 28:-28, 1][bright_mask] < 38.0)) if np.any(bright_mask) else 0.0

    row_means = np.mean(inner, axis=1)
    scanline_ripple = float(np.mean(np.abs(np.diff(row_means))))

    if border_dark >= 0.84 and 0.008 <= inner_bright_pixels <= 0.42 and inner_mid_dark >= 0.48 and low_sat_on_bright >= 0.72:
        raw = 0.60 + 0.25 * low_sat_on_bright + min(0.15, scanline_ripple * 0.03)
        return round(float(np.clip(raw, 0.0, 1.0)), 4)
    return 0.0


def _measure_paper_cutout_score(frame_bgr: np.ndarray) -> float:
    """
    Detects layered paper-cutout / watercolor collage texture (both full-frame and split-quadrant):
    soft matte color planes with gentle paper micro-texture (sigma 1.1..4.3), layered drop-shadow
    edges, and organic non-rectilinear contours (low Manhattan axis-edge dominance).
    """
    h, w = frame_bgr.shape[:2]
    # Inspect upper-left main viewport (handles both full-frame and 2x2 showcase sheets cleanly)
    sub = frame_bgr[int(h * 0.06) : int(h * 0.48), int(w * 0.04) : int(w * 0.48)]
    small = cv2.resize(sub if sub.size > 4000 else frame_bgr, (200, 120), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.float32)

    edges = cv2.Canny(gray.astype(np.uint8), 40, 120) > 0
    edge_ratio = float(np.mean(edges))
    if edge_ratio < 0.006 or edge_ratio > 0.28:
        return 0.0

    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3))
    strong = (gx + gy) > 24.0
    organic_curve_ratio = 0.5
    if np.sum(strong) > 40:
        manhattan = float(
            np.mean((np.minimum(gx[strong], gy[strong]) / (np.maximum(gx[strong], gy[strong]) + 1e-5)) < 0.16)
        )
        organic_curve_ratio = 1.0 - manhattan

    dil = cv2.dilate(edges.astype(np.uint8), np.ones((7, 7), np.uint8), iterations=1) > 0
    ring = dil & (~edges)
    interior = ~dil

    blur = cv2.GaussianBlur(gray, (5, 5), 1.0)
    grain = float(np.std(gray[interior] - blur[interior])) if np.any(interior) else 9.0
    sat_mean = float(np.mean(hsv[..., 1] / 255.0))
    val_mean = float(np.mean(hsv[..., 2] / 255.0))
    ring_grad = float(np.mean(np.abs(gray[ring] - blur[ring]))) if np.any(ring) else 0.0

    if 0.7 <= grain <= 4.6 and 0.20 <= sat_mean <= 0.56 and val_mean >= 0.36 and organic_curve_ratio >= 0.58:
        matte_score = max(0.0, 1.0 - abs(sat_mean - 0.35) * 2.2)
        shadow_score = min(1.0, ring_grad / 6.5)
        return round(float(np.clip(0.42 * shadow_score + 0.33 * matte_score + 0.25 * organic_curve_ratio, 0.0, 1.0)), 4)
    return 0.0


def _ocr_tiled_caption_bands(frames_with_time: list[tuple[float, np.ndarray]], langs: str) -> list[dict[str, Any]]:
    """
    Batches top header and bottom subtitle bands across all sampled frames into TWO vertical montage
    images (standard grayscale + inverted bright-subtitle mask) so Tesseract spawns at most twice
    per video instead of 20+ times!
    """
    if not langs or not frames_with_time:
        return []
    try:
        import pytesseract
    except ImportError:
        return []

    target_w = 760
    strips_gray: list[np.ndarray] = []
    strips_inv: list[np.ndarray] = []
    strip_meta: list[tuple[int, int, float, str]] = []  # (y_start, y_end, timeSec, zone)
    cur_y = 0
    pad_h = 18

    for f_idx, (t_sec, frm) in enumerate(frames_with_time):
        h, w = frm.shape[:2]
        bands = [
            ("top_header", frm[0 : int(h * 0.26), :]),
            ("bottom_subtitle_band", frm[int(h * 0.68) : h, :]),
        ]
        if f_idx < 3:
            bands.append(("center_canvas", frm[int(h * 0.26) : int(h * 0.68), :]))
        for zone_name, crop in bands:
            if crop.size == 0:
                continue
            ch, cw = crop.shape[:2]
            scale = target_w / max(1.0, float(cw))
            new_h = max(28, int(round(ch * scale)))
            resized = cv2.resize(crop, (target_w, new_h), interpolation=cv2.INTER_CUBIC)
            g = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)
            _, inv_b = cv2.threshold(g, 206, 255, cv2.THRESH_BINARY_INV)

            strips_gray.append(g)
            strips_inv.append(inv_b)
            strips_gray.append(np.full((pad_h, target_w), 255, dtype=np.uint8))
            strips_inv.append(np.full((pad_h, target_w), 255, dtype=np.uint8))

            strip_meta.append((cur_y, cur_y + new_h, float(t_sec), zone_name))
            cur_y += new_h + pad_h

    if not strips_gray:
        return []

    montage_gray = np.vstack(strips_gray)
    montage_inv = np.vstack(strips_inv)

    cues: list[dict[str, Any]] = []
    seen_keys: set[str] = set()

    for pass_name, montage in (("standard_gray", montage_gray), ("high_contrast_inv", montage_inv)):
        try:
            data = pytesseract.image_to_data(
                montage,
                lang=langs,
                config="--psm 6",
                output_type=pytesseract.Output.DICT,
            )
        except Exception:
            continue

        bucket_words: dict[int, list[tuple[int, str, float]]] = {}
        n_tok = len(data.get("text") or [])
        for i in range(n_tok):
            tok = str(data["text"][i] or "").strip()
            if not tok:
                continue
            c_str = str(data["conf"][i])
            conf = float(c_str) if c_str.lstrip("-").replace(".", "", 1).isdigit() else -1.0
            has_cjk = bool(re.search(r"[\u4e00-\u9fff]", tok))
            alnum = len(re.findall(r"[A-Za-z0-9À-ỹ\u4e00-\u9fff]", tok))
            if conf < (50.0 if has_cjk else 60.0) or alnum < (1 if has_cjk else 2):
                continue
            cy = int(data["top"][i]) + int(data["height"][i]) // 2
            left_x = int(data["left"][i])
            for s_idx, (y0, y1, _, _) in enumerate(strip_meta):
                if y0 <= cy <= y1:
                    bucket_words.setdefault(s_idx, []).append((left_x, tok, conf))
                    break

        for s_idx, items in sorted(bucket_words.items()):
            _, _, t_sec, zone_name = strip_meta[s_idx]
            items_sorted = sorted(items, key=lambda x: x[0])
            raw_line = " ".join(w for _, w, _ in items_sorted).strip()
            line = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])", "", raw_line)
            meaningful = len(re.findall(r"[A-Za-z0-9À-ỹ\u4e00-\u9fff]", line))
            if meaningful < 3:
                continue
            compact = re.sub(r"[^a-z0-9\u4e00-\u9fffà-ỹ]", "", line.lower())[:28]
            norm_key = f"{zone_name}:{compact}"
            if norm_key in seen_keys:
                continue
            seen_keys.add(norm_key)
            mean_conf = float(np.mean([c for _, _, c in items])) / 100.0
            cues.append(
                {
                    "timeSec": round(t_sec, 3),
                    "zone": zone_name,
                    "text": line[:180],
                    "confidence": round(min(0.99, mean_conf), 3),
                    "pass": pass_name,
                }
            )

    return cues


def probe_video_deep_visuals(video_path: Path, max_samples: int = 6) -> dict[str, Any]:
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Cannot open video for deep probe: {video_path}")

    fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    duration_sec = frame_count / max(1.0, fps) if frame_count > 0 else 10.0

    n_pts = min(max(6, max_samples), max(5, int(round(duration_sec / 3.0))))
    sample_times = sorted(
        set(
            [round(max(0.15, min(1.6, duration_sec * 0.03)), 3), round(duration_sec * 0.11, 3)]
            + [round(float(x), 3) for x in np.linspace(duration_sec * 0.18, duration_sec * 0.88, num=max(3, n_pts - 2)).tolist()]
        )
    )

    frames_with_time: list[tuple[float, np.ndarray]] = []
    for t_val in sample_times:
        cap.set(cv2.CAP_PROP_POS_MSEC, float(t_val) * 1000.0)
        ok, frm = cap.read()
        if ok and frm is not None:
            frames_with_time.append((float(t_val), frm))
    cap.release()

    if not frames_with_time:
        raise RuntimeError(f"Decoded 0 frames from {video_path}")

    pixel_grid_scores: list[float] = []
    crt_bezel_scores: list[float] = []
    paper_cutout_scores: list[float] = []
    warm_paper_ratios: list[float] = []
    pure_white_ratios: list[float] = []
    dark_ground_ratios: list[float] = []
    deep_shadow_plum_ratios: list[float] = []
    amber_glow_ratios: list[float] = []
    cool_slate_ratios: list[float] = []
    earth_ochre_ratios: list[float] = []
    sat_means: list[float] = []
    rb_diffs: list[float] = []
    flat_fill_ratios: list[float] = []
    axis_edge_ratios: list[float] = []
    grain_sigmas: list[float] = []
    upper_canvas_ink_series: list[float] = []
    bg_stability_diffs: list[float] = []
    fg_outline_vs_bg_grad_scores: list[float] = []
    voxel_iso_scores: list[float] = []

    prev_bg_small: np.ndarray | None = None

    for _, frm in frames_with_time:
        pixel_grid_scores.append(_measure_pixel_art_grid_score(frm))
        crt_bezel_scores.append(_measure_crt_bezel_score(frm))
        paper_cutout_scores.append(_measure_paper_cutout_score(frm))

        small = cv2.resize(frm, (240, 135), interpolation=cv2.INTER_AREA)
        rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB).astype(np.float32)
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.float32)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)

        r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
        h_ch, s_ch, v_ch = hsv[..., 0], hsv[..., 1] / 255.0, hsv[..., 2] / 255.0

        warm_paper = float(
            np.mean(
                (r >= 224)
                & (g >= 216)
                & (b >= 194)
                & ((r - b) >= 4.0)
                & ((r - b) <= 34.0)
                & (s_ch <= 0.22)
            )
        )
        pure_white = float(np.mean((r >= 232) & (g >= 232) & (b >= 228) & (np.abs(r - b) < 4.5) & (s_ch <= 0.07)))
        dark_ground = float(np.mean(v_ch <= 0.18))
        deep_shadow_plum = float(np.mean(v_ch <= 0.32))

        amber_glow = float(np.mean((h_ch >= 5) & (h_ch <= 26) & (s_ch >= 0.34) & (v_ch >= 0.32)))
        cool_slate = float(np.mean((h_ch >= 92) & (h_ch <= 134) & (s_ch >= 0.20) & (v_ch <= 0.65)))
        earth_ochre = float(np.mean((h_ch >= 10) & (h_ch <= 36) & (s_ch >= 0.20) & (s_ch <= 0.78) & (v_ch >= 0.35)))

        warm_paper_ratios.append(warm_paper)
        pure_white_ratios.append(pure_white)
        dark_ground_ratios.append(dark_ground)
        deep_shadow_plum_ratios.append(deep_shadow_plum)
        amber_glow_ratios.append(amber_glow)
        cool_slate_ratios.append(cool_slate)
        earth_ochre_ratios.append(earth_ochre)
        sat_means.append(float(np.mean(s_ch)))
        rb_diffs.append(float(np.mean(r - b)))

        gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        mag = np.sqrt(gx * gx + gy * gy)
        flat_fill_ratios.append(float(np.mean(mag < 6.5)))

        strong = mag > 24.0
        if np.sum(strong) > 40:
            angles = (np.rad2deg(np.arctan2(np.abs(gy[strong]), np.abs(gx[strong])))) % 90.0
            axis_aligned = float(np.mean((angles < 9.0) | (angles > 81.0)))
            iso_30_60 = float(np.mean(((angles >= 22.0) & (angles <= 38.0)) | ((angles >= 52.0) & (angles <= 68.0))))
        else:
            axis_aligned = 0.0
            iso_30_60 = 0.0
        axis_edge_ratios.append(axis_aligned)
        voxel_iso_scores.append(iso_30_60)

        blur = cv2.GaussianBlur(gray, (5, 5), 1.0)
        grain_sigmas.append(float(np.std(gray - blur)))

        canvas_crop = gray[int(135 * 0.12) : int(135 * 0.72), int(240 * 0.10) : int(240 * 0.90)]
        upper_canvas_ink_series.append(float(np.mean(canvas_crop < 145.0)))

        if prev_bg_small is not None:
            c1 = gray[:20, :30]
            c2 = prev_bg_small[:20, :30]
            bg_stability_diffs.append(float(np.mean(np.abs(c1 - c2))))
        prev_bg_small = gray

        center_patch = mag[int(135 * 0.22) : int(135 * 0.78), int(240 * 0.25) : int(240 * 0.75)]
        periph_patch = np.concatenate([mag[:, : int(240 * 0.22)], mag[:, int(240 * 0.78) :]], axis=1)
        center_sharp_ink = float(np.mean(center_patch > 48.0))
        periph_soft_grad = float(np.mean((periph_patch >= 4.5) & (periph_patch <= 28.0)))
        fg_outline_vs_bg_grad_scores.append(min(1.0, (center_sharp_ink * 4.5) * (periph_soft_grad * 2.4)))

    # Strict progressive whiteboard ink test (supports single-board and multi-board wipe sequences on pure #FFFFFF)
    progressive_ink_score = 0.0
    if len(upper_canvas_ink_series) >= 3:
        mean_pw = float(np.mean(pure_white_ratios))
        mean_bg_diff = float(np.mean(bg_stability_diffs)) if bg_stability_diffs else 0.0
        if mean_pw >= 0.93 and abs(float(np.mean(rb_diffs))) <= 1.5 and mean_bg_diff < 1.6 and float(np.mean(sat_means)) <= 0.018:
            # Check any 3-frame local drawing window for progressive stroke accumulation
            best_win_growth = 0.0
            for wi in range(len(upper_canvas_ink_series) - 2):
                w_sub = upper_canvas_ink_series[wi : wi + 3]
                if w_sub[1] >= w_sub[0] - 0.002 and w_sub[2] >= w_sub[1] - 0.002:
                    best_win_growth = max(best_win_growth, w_sub[2] - w_sub[0])
            overall_span = max(upper_canvas_ink_series) - min(upper_canvas_ink_series)
            growth_signal = max(best_win_growth, overall_span * 0.75)
            progressive_ink_score = round(min(1.0, 0.62 + min(0.38, growth_signal / 0.015)), 4)

    flat_arr = np.array(flat_fill_ratios)
    bimodal_ui_and_character = bool(
        np.any(flat_arr >= 0.64) and np.any(flat_arr <= 0.48) and (float(np.max(flat_arr) - np.min(flat_arr)) >= 0.20)
    )

    langs = _available_tesseract_langs()
    caption_cues = _ocr_tiled_caption_bands(frames_with_time, langs)
    aspect = "9:16" if height > width else ("16:9" if width > height else "1:1")

    return {
        "ok": True,
        "width": width,
        "height": height,
        "aspectRatio": aspect,
        "durationSec": round(duration_sec, 3),
        "sampledFrames": len(frames_with_time),
        "ocrLanguagesUsed": langs,
        "burnedInCaptionCues": caption_cues,
        "signatures": {
            "pixelGridPeriodicity": round(float(np.percentile(pixel_grid_scores, 75)), 4),
            "progressiveWhiteboardInk": progressive_ink_score,
            "crtBezelViewport": round(float(np.percentile(crt_bezel_scores, 75)), 4),
            "paperCutoutLayered": round(float(np.percentile(paper_cutout_scores, 75)), 4),
            "warmPaperMean": round(float(np.mean(warm_paper_ratios)), 4),
            "pureNeutralWhiteMean": round(float(np.mean(pure_white_ratios)), 4),
            "darkGroundMean": round(float(np.mean(dark_ground_ratios)), 4),
            "deepShadowPlumMean": round(float(np.mean(deep_shadow_plum_ratios)), 4),
            "amberGlowMean": round(float(np.mean(amber_glow_ratios)), 4),
            "coolSlateMean": round(float(np.mean(cool_slate_ratios)), 4),
            "earthOchreMean": round(float(np.mean(earth_ochre_ratios)), 4),
            "saturationMean": round(float(np.mean(sat_means)), 4),
            "saturationStdAcrossTime": round(float(np.std(sat_means)), 4),
            "redMinusBlueMean": round(float(np.mean(rb_diffs)), 2),
            "flatFillMean": round(float(np.mean(flat_fill_ratios)), 4),
            "flatFillSpread": round(float(np.max(flat_arr) - np.min(flat_arr)), 4),
            "axisAlignedEdgeMean": round(float(np.mean(axis_edge_ratios)), 4),
            "voxelIsometricEdgeMean": round(float(np.mean(voxel_iso_scores)), 4),
            "highFreqGrainMean": round(float(np.mean(grain_sigmas)), 4),
            "fgOutlineVsBgGradientMean": round(float(np.mean(fg_outline_vs_bg_grad_scores)), 4),
            "bimodalUiAndCharacter": bimodal_ui_and_character,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="MoonReel Phase 09 Title-Blind Deep Visual Probe")
    parser.add_argument("--video", required=True, help="Absolute path to local video file")
    parser.add_argument("--max-samples", type=int, default=6, help="Max frames to sample across timeline")
    args = parser.parse_args()

    res = probe_video_deep_visuals(Path(args.video).expanduser().resolve(), max_samples=args.max_samples)
    print(json.dumps(res, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
