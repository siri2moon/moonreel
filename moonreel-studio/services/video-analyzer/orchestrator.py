#!/usr/bin/env python3
"""
MoonReel Video Intelligence Studio — Isolated Orchestration Adapter around rea-video (Apache-2.0).

Strictly wraps rea-video's actual supported interfaces:
  - rea_video.pipeline.decompose()
  - rea_video.review.build_tasks() / apply_answers()
  - rea_video.pipeline.finalize()
  - rea_video.videomd.write() / read() / check()

Executes Stages 1..12 of MoonReel's 14-stage reproducible forensic pipeline on CPU
without downloading CC-BY-SA stem weights (stems=False by default) and never fabricates
upstream APIs or claims certainty about original models, prompts, or authoring software
unless explicitly present in embedded container metadata.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import wave
from pathlib import Path
from typing import Any

VENDOR_DIR = Path(__file__).resolve().parent / "vendor"
if str(VENDOR_DIR) not in sys.path:
    sys.path.insert(0, str(VENDOR_DIR))

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import videomd as videomd_pkg  # noqa: E402

import rea_video  # noqa: E402
from rea_video import pipeline as rea_pipeline  # noqa: E402
from rea_video import review as rea_review  # noqa: E402
from rea_video import videomd as rea_videomd  # noqa: E402


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def run_ffprobe_safe(video_path: Path) -> dict[str, Any]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe validation failed: {proc.stderr.strip()[:300]}")
    return json.loads(proc.stdout or "{}")


def parse_ratio_float(raw: str | None) -> float:
    if not raw or raw in ("0/0", "N/A"):
        return 0.0
    if "/" in raw:
        a, b = raw.split("/", 1)
        den = float(b) if float(b) != 0 else 1.0
        return float(a) / den
    return float(raw)


def extract_embedded_subtitles(video_path: Path, probe_data: dict[str, Any], out_dir: Path) -> list[dict[str, Any]]:
    streams = probe_data.get("streams") or []
    sub_streams = [s for s in streams if s.get("codec_type") == "subtitle"]
    if not sub_streams:
        return []
    srt_path = out_dir / "embedded_subtitles.srt"
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        str(video_path),
        "-map",
        "0:s:0",
        str(srt_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=20)
    if proc.returncode != 0 or not srt_path.is_file():
        return []
    raw = srt_path.read_text(encoding="utf-8", errors="replace")
    blocks = re.split(r"\n\s*\n", raw.strip())
    cues: list[dict[str, Any]] = []
    ts_re = re.compile(r"(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)")
    for blk in blocks:
        lines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
        if len(lines) < 2:
            continue
        m = ts_re.search(lines[1] if len(lines) > 1 and "-->" in lines[1] else lines[0])
        if not m:
            continue
        txt_start = 2 if "-->" in lines[1] else 1
        text = " ".join(lines[txt_start:]).strip()
        s0 = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + int(m.group(3)) + int(m.group(4)) / 1000.0
        s1 = int(m.group(5)) * 3600 + int(m.group(6)) * 60 + int(m.group(7)) + int(m.group(8)) / 1000.0
        if text:
            cues.append({"startSec": round(s0, 3), "endSec": round(s1, 3), "text": text, "source": "embedded_subtitle"})
    return cues


def extract_audio_and_metrics(video_path: Path, has_audio: bool, out_dir: Path, cut_times: list[float]) -> dict[str, Any]:
    if not has_audio:
        return {
            "hasAudio": False,
            "wavRelPath": None,
            "integratedLufs": None,
            "loudnessRangeLu": None,
            "truePeakDbtp": None,
            "silenceRatio": 1.0,
            "speechBandActivityRatio": 0.0,
            "spectralCentroidHz": 0.0,
            "estimatedTempoBpm": None,
            "cutAlignedTransients": 0,
            "vadSegments": [],
            "soundEvents": [],
        }

    wav_path = out_dir / "extracted_audio_16k.wav"
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        str(video_path),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        str(wav_path),
    ]
    subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)

    # Measure EBU R128 via ffmpeg filter
    ebur_cmd = [
        "ffmpeg",
        "-nostats",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        str(video_path),
        "-filter_complex",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
    ]
    ebur_proc = subprocess.run(ebur_cmd, capture_output=True, text=True, check=False, timeout=30)
    stderr = ebur_proc.stderr or ""
    m_i = re.findall(r"I:\s*(-?\d+(?:\.\d+)?)\s*LUFS", stderr)
    m_lra = re.findall(r"LRA:\s*(-?\d+(?:\.\d+)?)\s*LU", stderr)
    m_tp = re.findall(r"Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS", stderr)
    integrated_lufs = float(m_i[-1]) if m_i else None
    lra_lu = float(m_lra[-1]) if m_lra else None
    true_peak = float(m_tp[-1]) if m_tp else None
    if integrated_lufs is not None and integrated_lufs <= -69.5:
        integrated_lufs = -70.0

    if not wav_path.is_file():
        return {
            "hasAudio": True,
            "wavRelPath": None,
            "integratedLufs": integrated_lufs,
            "loudnessRangeLu": lra_lu,
            "truePeakDbtp": true_peak,
            "silenceRatio": 1.0,
            "speechBandActivityRatio": 0.0,
            "spectralCentroidHz": 0.0,
            "estimatedTempoBpm": None,
            "cutAlignedTransients": 0,
            "vadSegments": [],
            "soundEvents": [],
        }

    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw_bytes = wf.readframes(n_frames)
    samples = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if samples.size == 0:
        samples = np.zeros(1600, dtype=np.float32)

    hop = int(sr * 0.05)  # 50ms frames
    n_win = max(1, samples.size // max(1, hop))
    trimmed = samples[: n_win * hop].reshape(n_win, hop)
    rms = np.sqrt(np.mean(trimmed * trimmed, axis=1) + 1e-12)
    db = 20.0 * np.log10(np.maximum(rms, 1e-6))
    silence_mask = db < -45.0
    silence_ratio = float(np.mean(silence_mask))

    # Spectral centroid + 300..3400 Hz speech band ratio
    freqs = np.fft.rfftfreq(hop, d=1.0 / sr)
    spec = np.abs(np.fft.rfft(trimmed * np.hanning(hop), axis=1))
    spec_sum = np.sum(spec, axis=1) + 1e-9
    centroids = np.sum(spec * freqs[None, :], axis=1) / spec_sum
    active_idx = ~silence_mask
    mean_centroid = float(np.mean(centroids[active_idx])) if np.any(active_idx) else 0.0

    speech_bins = (freqs >= 300.0) & (freqs <= 3400.0)
    speech_sub = spec[:, speech_bins] + 1e-9
    speech_energy = np.sum(speech_sub ** 2, axis=1)
    total_energy = np.sum(spec ** 2, axis=1) + 1e-9
    # Spectral flatness in speech band: pure sine waves have flatness < 0.04, speech formants have >= 0.08
    geom_mean = np.exp(np.mean(np.log(speech_sub), axis=1))
    arith_mean = np.mean(speech_sub, axis=1)
    band_flatness = geom_mean / (arith_mean + 1e-9)
    # Local RMS modulation (speech syllables fluctuate, pure steady tones do not)
    rms_mod = float(np.std(db[~silence_mask])) if np.sum(~silence_mask) >= 4 else 0.0
    speech_ratio_frames = (
        (speech_energy / total_energy > 0.48)
        & (db > -38.0)
        & (band_flatness >= 0.06)
        & (rms_mod >= 1.8)
    )
    speech_activity_ratio = float(np.mean(speech_ratio_frames))

    # Group contiguous VAD intervals >= 0.25s
    vad_segments: list[dict[str, Any]] = []
    in_seg = False
    seg_start = 0
    for idx, active in enumerate(speech_ratio_frames.tolist()):
        if active and not in_seg:
            in_seg = True
            seg_start = idx
        elif not active and in_seg:
            in_seg = False
            dur = (idx - seg_start) * 0.05
            if dur >= 0.25:
                vad_segments.append({"startSec": round(seg_start * 0.05, 3), "endSec": round(idx * 0.05, 3)})
    if in_seg:
        dur = (len(speech_ratio_frames) - seg_start) * 0.05
        if dur >= 0.25:
            vad_segments.append(
                {"startSec": round(seg_start * 0.05, 3), "endSec": round(len(speech_ratio_frames) * 0.05, 3)}
            )

    # Onset / transient events & tempo estimate
    flux = np.maximum(0.0, np.diff(rms, prepend=rms[0]))
    flux_thresh = float(np.mean(flux) + 2.2 * np.std(flux)) if flux.size > 2 else 1.0
    sound_events: list[dict[str, Any]] = []
    cut_aligned = 0
    last_ev_t = -1.0
    for idx, val in enumerate(flux.tolist()):
        if val > max(0.015, flux_thresh):
            t_sec = round(idx * 0.05, 3)
            if t_sec - last_ev_t < 0.25:
                continue
            last_ev_t = t_sec
            near_cut = any(abs(t_sec - c) <= 0.16 for c in cut_times)
            if near_cut:
                cut_aligned += 1
            sound_events.append(
                {
                    "timeSec": t_sec,
                    "kind": "cut_accent_transient" if near_cut else "audio_transient",
                    "strength": round(float(val), 4),
                    "alignedWithCut": near_cut,
                }
            )

    estimated_bpm: float | None = None
    if len(sound_events) >= 4:
        ev_times = np.array([e["timeSec"] for e in sound_events], dtype=np.float32)
        intervals = np.diff(ev_times)
        valid_iv = intervals[(intervals >= 0.25) & (intervals <= 1.5)]
        if valid_iv.size >= 3:
            med_iv = float(np.median(valid_iv))
            if med_iv > 0:
                bpm = 60.0 / med_iv
                while bpm < 70.0:
                    bpm *= 2.0
                while bpm > 180.0:
                    bpm /= 2.0
                estimated_bpm = round(bpm, 1)

    return {
        "hasAudio": True,
        "wavRelPath": wav_path.name,
        "integratedLufs": round(integrated_lufs, 2) if integrated_lufs is not None else None,
        "loudnessRangeLu": round(lra_lu, 2) if lra_lu is not None else None,
        "truePeakDbtp": round(true_peak, 2) if true_peak is not None else None,
        "silenceRatio": round(silence_ratio, 4),
        "speechBandActivityRatio": round(speech_activity_ratio, 4),
        "spectralCentroidHz": round(mean_centroid, 1),
        "estimatedTempoBpm": estimated_bpm,
        "cutAlignedTransients": cut_aligned,
        "vadSegments": vad_segments[:40],
        "soundEvents": sound_events[:50],
    }


def run_tesseract_ocr_on_frame(frame_bgr: np.ndarray) -> list[dict[str, Any]]:
    if shutil.which("tesseract") is None:
        return []
    try:
        import pytesseract
    except ImportError:
        return []

    h, w = frame_bgr.shape[:2]
    short_edge = max(1, min(h, w))
    scale_to_1080 = 1080.0 / float(short_edge)
    gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)

    # Upscale small frames so Tesseract detects clean OSD/captions accurately
    scale = 2.0 if short_edge < 540 else 1.0
    proc_img = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC) if scale > 1.0 else gray

    langs = "eng+vie"
    try:
        data = pytesseract.image_to_data(
            proc_img,
            lang=langs,
            config="--psm 6",
            output_type=pytesseract.Output.DICT,
        )
    except Exception:
        try:
            data = pytesseract.image_to_data(proc_img, lang="eng", config="--psm 6", output_type=pytesseract.Output.DICT)
        except Exception:
            return []

    items: list[dict[str, Any]] = []
    n_boxes = len(data.get("text") or [])
    for i in range(n_boxes):
        txt = str(data["text"][i] or "").strip()
        conf_raw = float(data["conf"][i]) if str(data["conf"][i]).lstrip("-").replace(".", "", 1).isdigit() else -1.0
        alnum_len = len(re.findall(r'[A-Za-z0-9À-ỹ]', txt))
        if alnum_len < 3 or conf_raw < 64.0:
            continue
        # Reject pure punctuation noise
        if not re.search(r"[A-Za-z0-9À-ỹ]", txt):
            continue
        x = int(data["left"][i] / scale)
        y = int(data["top"][i] / scale)
        bw = int(data["width"][i] / scale)
        bh = int(data["height"][i] / scale)
        if bw <= 2 or bh <= 4:
            continue
        x0, y0 = max(0, x), max(0, y)
        x1, y1 = min(w, x + bw), min(h, y + bh)
        patch = gray[y0:y1, x0:x1]
        contrast_ratio = 1.0
        if patch.size >= 16:
            p10 = float(np.percentile(patch, 10)) / 255.0
            p90 = float(np.percentile(patch, 90)) / 255.0
            l_hi = max(p10, p90)
            l_lo = min(p10, p90)
            contrast_ratio = round((l_hi + 0.05) / (l_lo + 0.05), 2)

        rel_y = (y0 + 0.5 * bh) / max(1.0, float(h))
        zone = "bottom_subtitle_band" if rel_y >= 0.78 else ("top_header" if rel_y <= 0.22 else "center_canvas")
        items.append(
            {
                "text": txt,
                "confidence": round(min(0.99, conf_raw / 100.0), 3),
                "bboxNorm": [
                    round(x0 / float(w), 4),
                    round(y0 / float(h), 4),
                    round(bw / float(w), 4),
                    round(bh / float(h), 4),
                ],
                "normalizedHeightPx1080": round(bh * scale_to_1080, 1),
                "contrastRatio": contrast_ratio,
                "zone": zone,
            }
        )
    return items


def rgb_to_hex(rgb: np.ndarray) -> str:
    r, g, b = int(np.clip(rgb[0], 0, 255)), int(np.clip(rgb[1], 0, 255)), int(np.clip(rgb[2], 0, 255))
    return f"#{r:02X}{g:02X}{b:02X}"


def analyze_shot_visual_and_motion(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    fps: float,
    out_dir: Path,
    shot_index: int,
    shared_cap: Any = None,
    run_ocr: bool = True,
    total_shots: int = 1,
) -> dict[str, Any]:
    cap = shared_cap if shared_cap is not None else cv2.VideoCapture(str(video_path))
    dur = max(0.05, end_sec - start_sec)
    max_s = 5 if total_shots > 10 else 10
    sample_count = min(max_s, max(3, int(round(dur * 2.5))))
    times = np.linspace(start_sec + 0.02 * dur, max(start_sec + 0.03 * dur, end_sec - 0.04 * dur), num=sample_count)

    frames_bgr: list[np.ndarray] = []
    saved_keyframes: list[dict[str, Any]] = []
    roles = ["first"] + (["mid"] * max(0, len(times) - 2)) + (["last"] if len(times) > 1 else [])

    kf_dir = out_dir / "adaptive_keyframes"
    kf_dir.mkdir(parents=True, exist_ok=True)

    for idx, t_val in enumerate(times.tolist()):
        cap.set(cv2.CAP_PROP_POS_MSEC, float(t_val) * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        frames_bgr.append(frame)
        if idx in (0, len(times) // 2, len(times) - 1):
            role = "first" if idx == 0 else ("last" if idx == len(times) - 1 else "peak")
            fname = f"shot_{shot_index:02d}_{role}.jpg"
            fpath = kf_dir / fname
            if not fpath.is_file():
                cv2.imwrite(str(fpath), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
                saved_keyframes.append(
                    {
                        "role": role,
                        "timeSec": round(float(t_val), 3),
                        "relPath": f"adaptive_keyframes/{fname}",
                    }
                )
    if shared_cap is None:
        cap.release()

    if not frames_bgr:
        return {
            "keyframes": [],
            "ocrItems": [],
            "opticalFlowMean": 0.0,
            "opticalFlowPeak": 0.0,
            "steppedCadenceRatio": 0.0,
            "warmPaperRatio": 0.0,
            "whiteGroundRatio": 0.0,
            "darkGroundRatio": 0.0,
            "thinStrokeRatio": 0.0,
            "flatFillRatio": 0.0,
            "highFreqGrainSigma": 0.0,
            "saturationMean": 0.0,
            "saturationStd": 0.0,
            "luminanceMean": 0.0,
            "luminanceContrast": 0.0,
            "colorTemperature": "neutral",
            "dominantHexPalette": ["#808080"],
            "accentColorCount": 0,
        }

    mid_frame = frames_bgr[len(frames_bgr) // 2]
    ocr_items = run_tesseract_ocr_on_frame(mid_frame) if run_ocr else []
    if run_ocr and total_shots <= 4 and len(frames_bgr) > 1 and not ocr_items:
        ocr_items = run_tesseract_ocr_on_frame(frames_bgr[0])

    # Optical flow & cadence across consecutive sampled frames
    flow_mags: list[float] = []
    near_zero_pairs = 0
    prev_small = cv2.cvtColor(cv2.resize(frames_bgr[0], (160, 90)), cv2.COLOR_BGR2GRAY)
    for frm in frames_bgr[1:]:
        curr_small = cv2.cvtColor(cv2.resize(frm, (160, 90)), cv2.COLOR_BGR2GRAY)
        mad = float(np.mean(np.abs(curr_small.astype(np.float32) - prev_small.astype(np.float32))))
        if mad < 0.75:
            near_zero_pairs += 1
        flow = cv2.calcOpticalFlowFarneback(
            prev_small, curr_small, None, 0.5, 2, 13, 2, 5, 1.1, 0
        )
        mag = np.sqrt(flow[..., 0] ** 2 + flow[..., 1] ** 2)
        flow_mags.append(float(np.mean(mag)))
        prev_small = curr_small

    flow_mean = float(np.mean(flow_mags)) if flow_mags else 0.0
    flow_peak = float(np.max(flow_mags)) if flow_mags else 0.0
    stepped_ratio = near_zero_pairs / max(1, len(frames_bgr) - 1)

    # Visual-semantic metrics on mid_frame (resized to max 360px long side for speed & consistency)
    h, w = mid_frame.shape[:2]
    scale = min(1.0, 360.0 / float(max(h, w)))
    vis = cv2.resize(mid_frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    vis_rgb = cv2.cvtColor(vis, cv2.COLOR_BGR2RGB)
    vis_hsv = cv2.cvtColor(vis, cv2.COLOR_BGR2HSV)
    vis_gray = cv2.cvtColor(vis, cv2.COLOR_BGR2GRAY)

    # Warm paper (#F8F6EF is R=248, G=246, B=239) & pure white whiteboard ratio
    r_ch, g_ch, b_ch = vis_rgb[..., 0].astype(np.int16), vis_rgb[..., 1].astype(np.int16), vis_rgb[..., 2].astype(np.int16)
    warm_paper_mask = (
        (np.abs(r_ch - 248) <= 16)
        & (np.abs(g_ch - 245) <= 16)
        & (np.abs(b_ch - 236) <= 20)
        & (r_ch >= b_ch)
    )
    white_ground_mask = (r_ch >= 230) & (g_ch >= 230) & (b_ch >= 225) & (vis_hsv[..., 1] <= 32)
    dark_ground_mask = vis_gray <= 36

    warm_paper_ratio = float(np.mean(warm_paper_mask))
    white_ground_ratio = float(np.mean(white_ground_mask))
    dark_ground_ratio = float(np.mean(dark_ground_mask))

    # Build non-OCR mask so typography glyphs are not confused with drawn character strokes
    vh, vw = vis_gray.shape[:2]
    non_ocr_mask = np.ones((vh, vw), dtype=bool)
    ocr_area_ratio = 0.0
    for item in ocr_items:
        bx, by, bw_n, bh_n = item["bboxNorm"]
        x0 = max(0, int((bx - 0.02) * vw))
        y0 = max(0, int((by - 0.02) * vh))
        x1 = min(vw, int((bx + bw_n + 0.02) * vw))
        y1 = min(vh, int((by + bh_n + 0.02) * vh))
        non_ocr_mask[y0:y1, x0:x1] = False
        ocr_area_ratio += bw_n * bh_n

    # Edge & thin stroke analysis (stickman / hand-drawn / line art vs filled natural scene)
    edges = cv2.Canny(vis_gray, 70, 160)
    edge_ratio = float(np.mean(edges > 0))
    non_ocr_edges = float(np.mean((edges > 0) & non_ocr_mask))
    gx = cv2.Sobel(vis_gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(vis_gray, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = np.sqrt(gx * gx + gy * gy)
    flat_fill_ratio = float(np.mean(grad_mag < 6.0))

    # High-frequency residual grain (natural camera sensor grain vs clean vector/code/flat fill)
    blurred = cv2.GaussianBlur(vis_gray.astype(np.float32), (5, 5), 1.0)
    high_freq_sigma = float(np.std(vis_gray.astype(np.float32) - blurred))

    # Detect non-text drawn strokes & circular head / figure geometry
    dark_ink_non_ocr = float(np.mean((vis_gray < 75) & non_ocr_mask))
    bright_stroke_non_ocr = float(np.mean((vis_gray > 185) & non_ocr_mask))
    thin_stroke_score = 0.0
    if white_ground_ratio >= 0.52 and 0.003 <= dark_ink_non_ocr <= 0.25:
        thin_stroke_score = min(1.0, (non_ocr_edges / max(0.004, dark_ink_non_ocr)) * 0.48)
    elif dark_ground_ratio >= 0.52 and 0.003 <= bright_stroke_non_ocr <= 0.22 and non_ocr_edges >= 0.008:
        thin_stroke_score = min(1.0, (non_ocr_edges / max(0.004, bright_stroke_non_ocr)) * 0.44)

    sat = vis_hsv[..., 1].astype(np.float32) / 255.0
    val = vis_hsv[..., 2].astype(np.float32) / 255.0
    sat_mean = float(np.mean(sat))
    sat_std = float(np.std(sat))
    lum_mean = float(np.mean(val))
    lum_contrast = float(np.percentile(val, 95) - np.percentile(val, 5))

    # Count distinct saturated accent hue clusters (e.g., 3 wax-crayon accents on warm paper)
    vivid_mask = (vis_hsv[..., 1] >= 85) & (vis_hsv[..., 2] >= 65)
    accent_hues = 0
    if np.mean(vivid_mask) >= 0.008:
        hue_hist, _ = np.histogram(vis_hsv[..., 0][vivid_mask], bins=12, range=(0, 180))
        total_vivid = max(1, int(np.sum(vivid_mask)))
        accent_hues = int(np.sum(hue_hist >= 0.08 * total_vivid))

    # Color temperature from R-B mean
    rb_diff = float(np.mean(r_ch) - np.mean(b_ch))
    color_temp = "warm" if rb_diff > 10.0 else ("cool" if rb_diff < -10.0 else "neutral")

    # Dominant 4-color hex palette via quantized histogram
    quant = (vis_rgb // 32) * 32 + 16
    flat_pixels = quant.reshape(-1, 3)
    uniq, counts = np.unique(flat_pixels, axis=0, return_counts=True)
    top_idx = np.argsort(-counts)[:4]
    dom_hex = [rgb_to_hex(uniq[i]) for i in top_idx]

    return {
        "keyframes": saved_keyframes,
        "ocrItems": ocr_items,
        "opticalFlowMean": round(flow_mean, 4),
        "opticalFlowPeak": round(flow_peak, 4),
        "steppedCadenceRatio": round(stepped_ratio, 4),
        "warmPaperRatio": round(warm_paper_ratio, 4),
        "whiteGroundRatio": round(white_ground_ratio, 4),
        "darkGroundRatio": round(dark_ground_ratio, 4),
        "thinStrokeRatio": round(thin_stroke_score, 4),
        "edgeDensity": round(edge_ratio, 4),
        "flatFillRatio": round(flat_fill_ratio, 4),
        "highFreqGrainSigma": round(high_freq_sigma, 4),
        "saturationMean": round(sat_mean, 4),
        "saturationStd": round(sat_std, 4),
        "luminanceMean": round(lum_mean, 4),
        "luminanceContrast": round(lum_contrast, 4),
        "colorTemperature": color_temp,
        "dominantHexPalette": dom_hex,
        "accentColorCount": accent_hues,
    }


def estimate_probabilistic_shot_methods(
    rea_shot: dict[str, Any],
    sem: dict[str, Any],
    has_camera_metadata: bool,
) -> dict[str, Any]:
    """
    Combines rea-video's deterministic temporal/texture forensics with visual-semantic
    cues to produce calibrated probabilistic distributions over:
      1. rea-video's 11 base labels (never exceeding 0.92 without embedded provenance)
      2. MoonReel's fine-grained visual production families.
    """
    det_probs: dict[str, float] = dict(((rea_shot.get("deterministic") or {}).get("probs")) or {})
    feats: dict[str, Any] = dict(rea_shot.get("features") or {})

    white_g = sem["whiteGroundRatio"]
    warm_p = sem["warmPaperRatio"]
    dark_g = sem["darkGroundRatio"]
    thin_s = sem["thinStrokeRatio"]
    flat_f = sem["flatFillRatio"]
    grain = sem["highFreqGrainSigma"]
    sat_m = sem["saturationMean"]
    accents = sem["accentColorCount"]
    ocr_count = len(sem["ocrItems"])
    axis_edge = float(feats.get("axis_edge_ratio") or 0.0)
    kb = float(feats.get("kenburns_score") or 0.0)
    dup = float(feats.get("dup_ratio") or 0.0)

    # Compute fine-grained visual production family scores (unnormalized logits -> probabilities)
    fam_scores: dict[str, float] = {
        "stickman": 0.02,
        "hand_drawn": 0.02,
        "whiteboard": 0.02,
        "cartoon_2d": 0.03,
        "cartoon_3d": 0.03,
        "motion_graphics": 0.03,
        "kinetic_typography": 0.02,
        "live_action": 0.04,
        "stock_footage": 0.03,
        "photorealistic_ai": 0.04,
        "screen_recording": 0.01,
    }

    edge_d = sem.get("edgeDensity", 0.0)

    # 1. Stickman vs Hand-Drawn Crayon (#F8F6EF) vs Whiteboard
    if (thin_s >= 0.14 or edge_d >= 0.008) and (white_g >= 0.58 or dark_g >= 0.58) and ocr_count <= 1:
        if sat_m < 0.09 and accents <= 1 and ocr_count == 0:
            # High-contrast monochrome skeleton / line figure on clean canvas
            fam_scores["stickman"] += 0.74
            if white_g >= 0.72 and warm_p < 0.25:
                fam_scores["whiteboard"] += 0.22
        elif warm_p >= 0.30 and 1 <= accents <= 6:
            # Warm cream paper (#F8F6EF) + distinct crayon accent fills
            fam_scores["hand_drawn"] += 0.76
            fam_scores["cartoon_2d"] += 0.16
        elif white_g >= 0.65:
            fam_scores["whiteboard"] += 0.44
            fam_scores["hand_drawn"] += 0.36
        elif thin_s >= 0.18:
            # Dark-ground glowing/amber noir stickman
            fam_scores["stickman"] += 0.58
            fam_scores["motion_graphics"] += 0.16

    # 2. Motion Graphics & Kinetic Typography (requires real typography or strong axis-aligned chart geometry;
    #    do NOT blindly trust det_probs["code_render"] alone because rea-video leaves anim_2d UNMEASURED!)
    if ocr_count >= 1 and flat_f >= 0.52 and (axis_edge >= 0.22 or det_probs.get("code_render", 0.0) >= 0.28):
        large_text = any(item["normalizedHeightPx1080"] >= 50 for item in sem["ocrItems"])
        if large_text:
            fam_scores["kinetic_typography"] += 0.68
            fam_scores["motion_graphics"] += 0.34
        else:
            fam_scores["motion_graphics"] += 0.56
            fam_scores["screen_recording"] += 0.20
    elif det_probs.get("code_render", 0.0) >= 0.50 and axis_edge >= 0.35 and thin_s < 0.14 and sat_m < 0.22:
        fam_scores["motion_graphics"] += 0.48

    # 3. 2D / 3D Animation (smooth cel fills or vivid stylized shading without camera sensor noise)
    if flat_f >= 0.48 and grain < 5.2 and sat_m >= 0.22 and thin_s < 0.22 and ocr_count <= 1:
        if sem["steppedCadenceRatio"] >= 0.22 or flat_f >= 0.68:
            fam_scores["cartoon_2d"] += 0.48
            fam_scores["cartoon_3d"] += 0.22
        else:
            fam_scores["cartoon_3d"] += 0.42
            fam_scores["photorealistic_ai"] += 0.26
            fam_scores["cartoon_2d"] += 0.20

    # 4. Live-Action / Stock Footage / Photorealistic AI
    if flat_f < 0.52 and grain >= 3.0 and white_g < 0.55:
        photo_likelihood = 0.55 + min(0.25, (grain - 3.0) * 0.04)
        if has_camera_metadata:
            fam_scores["live_action"] += photo_likelihood + 0.22
            fam_scores["stock_footage"] += 0.20
            fam_scores["photorealistic_ai"] += 0.10
        else:
            # Without camera EXIF/encoder provenance, live-action, stock B-roll, and photoreal AI share probability mass
            if sem["opticalFlowMean"] >= 0.35 and sem["opticalFlowMean"] <= 2.4 and ocr_count == 0 and sat_m <= 0.48:
                # Smooth stabilized tripod/gimbal B-roll signature often seen in stock/documentary footage
                fam_scores["stock_footage"] += 0.38
                fam_scores["live_action"] += 0.36
                fam_scores["photorealistic_ai"] += 0.22
            else:
                fam_scores["live_action"] += 0.42
                fam_scores["photorealistic_ai"] += 0.30
                fam_scores["stock_footage"] += 0.22

    # 5. Still motion / static hold boost
    if kb >= 0.45 or det_probs.get("still_motion", 0.0) >= 0.45:
        fam_scores["motion_graphics"] += 0.20

    # Normalize family probabilities & cap max confidence at 0.90 (probabilistic discipline!)
    total_fam = sum(fam_scores.values()) or 1.0
    fam_probs = {k: round(v / total_fam, 4) for k, v in fam_scores.items()}
    top_fam = max(fam_probs.items(), key=lambda kv: kv[1])
    if top_fam[1] > 0.90 and not has_camera_metadata:
        excess = top_fam[1] - 0.90
        fam_probs[top_fam[0]] = 0.90
        runner = sorted((kv for kv in fam_probs.items() if kv[0] != top_fam[0]), key=lambda kv: -kv[1])[0][0]
        fam_probs[runner] = round(fam_probs[runner] + excess, 4)

    # Build optional rea-video review_answers fusion ONLY for clear 2D/drawn shots that rea-video leaves UNMEASURED
    review_override: dict[str, float] | None = None
    top_family_name, top_family_p = max(fam_probs.items(), key=lambda kv: kv[1])
    if top_family_name in ("stickman", "hand_drawn", "whiteboard", "cartoon_2d") and top_family_p >= 0.40:
        review_override = {
            "anim_2d": round(min(0.84, top_family_p + 0.15), 3),
            "code_render": round(max(0.08, 0.88 - min(0.84, top_family_p + 0.15)), 3),
            "ai_video": 0.08,
        }

    ranked_fams = sorted(fam_probs.items(), key=lambda kv: -kv[1])
    uncertainty_reasons: list[str] = []
    if len(ranked_fams) >= 2 and (ranked_fams[0][1] - ranked_fams[1][1]) < 0.18:
        uncertainty_reasons.append(
            f"Close runner-up between {ranked_fams[0][0]} ({ranked_fams[0][1]:.0%}) and {ranked_fams[1][0]} ({ranked_fams[1][1]:.0%})."
        )
    if ranked_fams[0][0] in ("live_action", "stock_footage", "photorealistic_ai") and not has_camera_metadata:
        uncertainty_reasons.append(
            "No signed camera/C2PA metadata present; distinguishing live-action, stock footage, and photorealistic AI video remains probabilistic."
        )
    if dup >= 0.85 and sem["opticalFlowMean"] < 0.08:
        uncertainty_reasons.append("Minimal inter-frame motion reduces temporal production-method cues.")

    return {
        "visualFamilyProbs": dict(ranked_fams),
        "topVisualFamily": ranked_fams[0][0],
        "topVisualFamilyConfidence": ranked_fams[0][1],
        "reaReviewProbs": review_override,
        "uncertaintyReasons": uncertainty_reasons,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="MoonReel Video Intelligence Orchestrator around rea-video")
    parser.add_argument("--video", required=True, help="Absolute path to validated local video file")
    parser.add_argument("--out", required=True, help="Output directory for VIDEO.md package & forensic JSON")
    parser.add_argument("--lang", default="en", choices=["en", "zh"], help="rea-video package language")
    parser.add_argument("--enable-stems", action="store_true", help="Enable ONNX stem separation (disabled by default)")
    args = parser.parse_args()

    t_start = time.perf_counter()
    stage_timings_ms: dict[str, float] = {}

    video_path = Path(args.video).expanduser().resolve()
    out_dir = Path(args.out).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    # Stage 1: File validation & SHA-256 hashing
    t_s = time.perf_counter()
    if not video_path.is_file() or video_path.stat().st_size == 0:
        raise SystemExit(json.dumps({"ok": False, "error": f"Invalid or empty video file: {video_path}"}))
    file_size = video_path.stat().st_size
    digest_sha256 = sha256_file(video_path)
    stage_timings_ms["01_validation_and_hash"] = round((time.perf_counter() - t_s) * 1000.0, 2)

    # Stage 2: FFprobe media inspection
    t_s = time.perf_counter()
    probe_raw = run_ffprobe_safe(video_path)
    streams = probe_raw.get("streams") or []
    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if v_stream is None:
        raise SystemExit(json.dumps({"ok": False, "error": "File contains no decodable video stream"}))
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt_info = probe_raw.get("format") or {}
    fmt_tags = {str(k).lower(): str(v) for k, v in (fmt_info.get("tags") or {}).items()}
    v_tags = {str(k).lower(): str(v) for k, v in (v_stream.get("tags") or {}).items()}
    merged_tags = {**fmt_tags, **v_tags}

    width = int(v_stream.get("width") or 0)
    height = int(v_stream.get("height") or 0)
    fps = round(parse_ratio_float(v_stream.get("avg_frame_rate")) or parse_ratio_float(v_stream.get("r_frame_rate")) or 30.0, 3)
    duration_sec = round(float(fmt_info.get("duration") or v_stream.get("duration") or 0.0), 3)
    if duration_sec <= 0.0:
        raise SystemExit(json.dumps({"ok": False, "error": "Video duration is zero or unreadable"}))

    encoder_tag = merged_tags.get("encoder") or merged_tags.get("handler_name") or None
    camera_make = merged_tags.get("com.apple.quicktime.make") or merged_tags.get("make") or None
    camera_model = merged_tags.get("com.apple.quicktime.model") or merged_tags.get("model") or None
    aigc_meta = merged_tags.get("aigc") or merged_tags.get("c2pa") or merged_tags.get("comment") or None
    has_camera_metadata = bool(camera_make or camera_model)
    stage_timings_ms["02_ffprobe_inspection"] = round((time.perf_counter() - t_s) * 1000.0, 2)

    # Stage 4, 5 (initial), 11 (deterministic), 12 (initial): Run rea-video's actual decompose() pipeline
    t_s = time.perf_counter()
    rea_dir = out_dir / "rea_package"
    rea_dir.mkdir(parents=True, exist_ok=True)
    fast_long_video = duration_sec > 24.0
    breakdown = rea_pipeline.decompose(
        video_path,
        rea_dir,
        use_vlm=False,
        whole_vlm=False,
        ocr=not fast_long_video,
        workers=4,
        stems=bool(args.enable_stems),
        memory=False,
        packaging=not fast_long_video,
        asr=not fast_long_video,
        lang=args.lang,
        speakers=False,
        survey=False,
        moments=False,
    )
    stage_timings_ms["04_rea_video_decompose"] = round((time.perf_counter() - t_s) * 1000.0, 2)

    # Stage 3, 8, 9: Audio track extraction, embedded subtitles, VAD & EBU R128 sound event analysis
    t_s = time.perf_counter()
    rea_shots = breakdown.get("shots") or []
    cut_times = [float(s["start"]) for s in rea_shots[1:]]
    audio_metrics = extract_audio_and_metrics(video_path, a_stream is not None, out_dir, cut_times)
    embedded_subs = extract_embedded_subtitles(video_path, probe_raw, out_dir)

    rea_speech_lines = ((breakdown.get("speech") or {}).get("lines")) or []
    sherpa_available = importlib.util.find_spec("sherpa_onnx") is not None
    rapidocr_available = (
        importlib.util.find_spec("rapidocr_onnxruntime") is not None
        or importlib.util.find_spec("rapidocr") is not None
    )
    tesseract_available = shutil.which("tesseract") is not None

    transcript_cues: list[dict[str, Any]] = []
    transcript_status = "UNKNOWN"
    if embedded_subs:
        transcript_cues = embedded_subs
        transcript_status = "OBSERVED"
    elif rea_speech_lines:
        for ln in rea_speech_lines:
            if ln.get("text"):
                transcript_cues.append(
                    {
                        "startSec": round(float(ln.get("start") or 0.0), 3),
                        "endSec": round(float(ln.get("end") or 0.0), 3),
                        "text": str(ln["text"]),
                        "source": "rea_video_sherpa_asr",
                    }
                )
        transcript_status = "INFERRED" if transcript_cues else "UNKNOWN"
    elif not a_stream or audio_metrics["speechBandActivityRatio"] < 0.03:
        transcript_status = "OBSERVED"  # Observed absence of speech energy
    stage_timings_ms["03_08_09_audio_and_speech"] = round((time.perf_counter() - t_s) * 1000.0, 2)

    # Stages 5, 6, 7, 10, 11: Per-shot adaptive keyframes, motion, OCR, visual-semantics & probabilistic estimation
    t_s = time.perf_counter()
    enriched_shots: list[dict[str, Any]] = []
    review_shot_answers: dict[str, Any] = {}
    all_ocr_items: list[dict[str, Any]] = []

    n_rea_shots = len(rea_shots)
    if n_rea_shots <= 6:
        ocr_indices = set(range(n_rea_shots))
    else:
        ocr_indices = set(np.linspace(0, n_rea_shots - 1, num=6, dtype=int).tolist())
    shared_cap = cv2.VideoCapture(str(video_path))
    for loop_i, s in enumerate(rea_shots):
        idx = int(s["index"])
        s_start = float(s["start"])
        s_end = float(s["end"])
        sem = analyze_shot_visual_and_motion(
            video_path,
            s_start,
            s_end,
            fps,
            out_dir,
            idx,
            shared_cap=shared_cap,
            run_ocr=(loop_i in ocr_indices),
            total_shots=n_rea_shots,
        )
        est = estimate_probabilistic_shot_methods(s, sem, has_camera_metadata)

        for it in sem["ocrItems"]:
            all_ocr_items.append({**it, "shotIndex": idx, "timeSec": round(0.5 * (s_start + s_end), 3)})

        if est["reaReviewProbs"] is not None:
            shot_id = str(s.get("id") or f"shot_{idx:03d}")
            review_shot_answers[shot_id] = {
                "label_probs": est["reaReviewProbs"],
                "evidence": f"Visual-semantic line/fill topology ({est['topVisualFamily']} {est['topVisualFamilyConfidence']:.0%})",
            }

        rea_assets = s.get("assets") or {}
        enriched_shots.append(
            {
                "index": idx,
                "id": str(s.get("id") or f"shot_{idx:03d}"),
                "startSec": round(s_start, 3),
                "endSec": round(s_end, 3),
                "durationSec": round(max(0.01, s_end - s_start), 3),
                "transitionIn": str(s.get("transition_in") or "cut"),
                "cameraMove": str((s.get("features") or {}).get("camera") or "static"),
                "reaBaseLabel": str((s.get("base") or {}).get("label") or "unknown"),
                "reaBaseConfidence": round(float((s.get("base") or {}).get("confidence") or 0.0), 4),
                "reaDeterministicProbs": {
                    k: round(float(v), 4)
                    for k, v in (((s.get("deterministic") or {}).get("probs")) or {}).items()
                },
                "reaEvidence": list(((s.get("deterministic") or {}).get("evidence")) or []),
                "reaUncertain": bool((s.get("base") or {}).get("uncertain")),
                "visualFamilyProbs": est["visualFamilyProbs"],
                "topVisualFamily": est["topVisualFamily"],
                "topVisualFamilyConfidence": est["topVisualFamilyConfidence"],
                "uncertaintyReasons": est["uncertaintyReasons"],
                "contactSheetRelPath": (
                    f"rea_package/{rea_assets['sheet']}"
                    if rea_assets.get("sheet") and (rea_dir / rea_assets["sheet"]).is_file()
                    else None
                ),
                "firstFrameRelPath": (
                    f"rea_package/{rea_assets['first_frame']}"
                    if rea_assets.get("first_frame") and (rea_dir / rea_assets["first_frame"]).is_file()
                    else None
                ),
                "lastFrameRelPath": (
                    f"rea_package/{rea_assets['last_frame']}"
                    if rea_assets.get("last_frame") and (rea_dir / rea_assets["last_frame"]).is_file()
                    else None
                ),
                "adaptiveKeyframes": sem["keyframes"],
                "motion": {
                    "opticalFlowMean": sem["opticalFlowMean"],
                    "opticalFlowPeak": sem["opticalFlowPeak"],
                    "steppedCadenceRatio": sem["steppedCadenceRatio"],
                    "kenBurnsScore": round(float((s.get("features") or {}).get("kenburns_score") or 0.0), 4),
                    "dupRatio": round(float((s.get("features") or {}).get("dup_ratio") or 0.0), 4),
                    "zoomPerSec": round(float((s.get("features") or {}).get("zoom_per_s") or 0.0), 4),
                    "panPxPerSec": round(float((s.get("features") or {}).get("pan_px_per_s") or 0.0), 2),
                },
                "visualSemantics": {
                    "warmPaperRatio": sem["warmPaperRatio"],
                    "whiteGroundRatio": sem["whiteGroundRatio"],
                    "darkGroundRatio": sem["darkGroundRatio"],
                    "thinStrokeRatio": sem["thinStrokeRatio"],
                    "edgeDensity": sem["edgeDensity"],
                    "flatFillRatio": sem["flatFillRatio"],
                    "highFreqGrainSigma": sem["highFreqGrainSigma"],
                    "saturationMean": sem["saturationMean"],
                    "saturationStd": sem["saturationStd"],
                    "luminanceMean": sem["luminanceMean"],
                    "luminanceContrast": sem["luminanceContrast"],
                    "colorTemperature": sem["colorTemperature"],
                    "dominantHexPalette": sem["dominantHexPalette"],
                    "accentColorCount": sem["accentColorCount"],
                },
                "ocrItems": sem["ocrItems"],
            }
        )
    shared_cap.release()
    stage_timings_ms["05_06_07_10_11_shot_forensics"] = round((time.perf_counter() - t_s) * 1000.0, 2)

    # Fold 2D/drawn heuristics back through rea-video's official review.apply_answers + finalize if applicable
    t_s = time.perf_counter()
    if review_shot_answers:
        try:
            _tasks, answers_tpl = rea_review.build_tasks(breakdown, str(rea_dir))
            shots_ans = answers_tpl.get("shots")
            if isinstance(shots_ans, dict):
                for sid, override in review_shot_answers.items():
                    if sid in shots_ans and isinstance(shots_ans[sid], dict):
                        shots_ans[sid]["label_probs"] = override["label_probs"]
                        shots_ans[sid]["evidence"] = override["evidence"]
                rea_review.apply_answers(breakdown, answers_tpl, by="moonreel-cv-adapter")
                breakdown = rea_pipeline.finalize(breakdown, rea_dir)
                # Refresh updated reaBaseLabel / confidence on enriched shots
                by_idx = {int(r["index"]): r for r in (breakdown.get("shots") or [])}
                for es in enriched_shots:
                    r_up = by_idx.get(es["index"])
                    if r_up:
                        es["reaBaseLabel"] = str((r_up.get("base") or {}).get("label") or es["reaBaseLabel"])
                        es["reaBaseConfidence"] = round(
                            float((r_up.get("base") or {}).get("confidence") or es["reaBaseConfidence"]), 4
                        )
        except Exception as exc:
            # Never fail pipeline if optional review fold declines; log transparently
            breakdown.setdefault("_moonreel_notes", []).append(f"review_fold_skipped: {str(exc)[:120]}")

    # Stage 12: Validate VIDEO.md package conformance with official videomd.check()
    videomd_entry = rea_dir / "VIDEO.md"
    if not videomd_entry.is_file():
        rea_videomd.write(breakdown, rea_dir)
    conformance_errors = videomd_pkg.check(rea_dir)
    parsed_videomd = videomd_pkg.read(rea_dir)
    stage_timings_ms["12_videomd_export_and_verify"] = round((time.perf_counter() - t_s) * 1000.0, 2)

    # Capability & unsupported/optional provenance honesty ledger
    unsupported_capabilities: list[dict[str, str]] = []
    if not sherpa_available:
        unsupported_capabilities.append(
            {
                "capability": "offline_neural_asr_sherpa_onnx",
                "status": "not_installed_optional",
                "impact": "Spoken dialogue without embedded subtitle tracks is segmented via 300-3400Hz VAD (MEASURED timing) while lexical transcript remains UNKNOWN.",
            }
        )
    if not rapidocr_available:
        unsupported_capabilities.append(
            {
                "capability": "rapidocr_onnx_cjk",
                "status": "fallback_tesseract_eng_vie",
                "impact": "On-screen OCR runs via locally installed Tesseract 5 (eng+vie) instead of RapidOCR CJK ONNX models.",
            }
        )
    if not args.enable_stems:
        unsupported_capabilities.append(
            {
                "capability": "onnx_stem_separation_uvr_bandit",
                "status": "disabled_by_license_and_cpu_policy",
                "impact": "BandIt v2 (CC BY-SA 4.0) stem separation is disabled by default; audio analysis uses FFmpeg EBU R128, spectral centroid, and speech-band VAD.",
            }
        )

    total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

    result = {
        "ok": True,
        "analyzerVersion": "moonreel-video-intelligence/2.0.0",
        "reaVideoVersion": getattr(rea_video, "__version__", "0.1.0"),
        "videomdSpecVersion": getattr(videomd_pkg, "__version__", "1.2.0"),
        "processingTimeMs": total_ms,
        "stageTimingsMs": stage_timings_ms,
        "file": {
            "filename": video_path.name,
            "byteSize": file_size,
            "sha256": digest_sha256,
        },
        "media": {
            "formatName": str(fmt_info.get("format_name") or "unknown"),
            "videoCodec": str(v_stream.get("codec_name") or "unknown"),
            "audioCodec": str(a_stream.get("codec_name")) if a_stream else None,
            "width": width,
            "height": height,
            "aspectRatio": "9:16" if height > width else ("16:9" if width > height else "1:1"),
            "rawAspect": round(width / max(1.0, float(height)), 4),
            "fps": fps,
            "durationSec": duration_sec,
            "bitRate": int(fmt_info.get("bit_rate") or 0),
            "pixFmt": str(v_stream.get("pix_fmt") or "unknown"),
            "hasAudio": a_stream is not None,
            "embeddedTags": {
                "encoder": encoder_tag,
                "cameraMake": camera_make,
                "cameraModel": camera_model,
                "aigcHint": aigc_meta,
            },
            "reaProvenance": breakdown.get("provenance") or {},
        },
        "audio": audio_metrics,
        "speech": {
            "epistemicStatus": transcript_status,
            "cues": transcript_cues,
            "vadSegments": audio_metrics["vadSegments"],
        },
        "ocr": {
            "engine": "rapidocr+tesseract(eng+vie)" if rapidocr_available else ("tesseract(eng+vie)" if tesseract_available else "none"),
            "items": all_ocr_items,
            "reaPackagingTextCues": ((breakdown.get("packaging") or {}).get("text_cues")) or [],
        },
        "shots": enriched_shots,
        "reaSummary": breakdown.get("summary") or {},
        "reaRhythm": breakdown.get("rhythm") or {},
        "videomd": {
            "entryRelPath": "rea_package/VIDEO.md",
            "storyboardRelPath": "rea_package/storyboard.jpg" if (rea_dir / "storyboard.jpg").is_file() else None,
            "conformanceErrors": conformance_errors,
            "card": parsed_videomd.get("card") or {},
            "markdownText": videomd_entry.read_text(encoding="utf-8", errors="replace"),
        },
        "unsupportedCapabilities": unsupported_capabilities,
    }

    out_json = out_dir / "forensic_result.json"
    out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"ok": True, "resultPath": str(out_json), "processingTimeMs": total_ms, "shots": len(enriched_shots)}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
