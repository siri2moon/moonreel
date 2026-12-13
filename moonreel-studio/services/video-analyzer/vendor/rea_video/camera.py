"""The camera's path through each shot, read by a model that watches the clip.

A one-word move ("push in") cannot carry a take that pushes in, orbits behind
the subject and rises: a remake made from it loses the move. This pass asks a
reader that really opens the video (``REA_VLM_VIDEO_READER``) for the path as
timed segments. The clip is slowed down first: such readers look at about one
frame a second, which misses a fast swing.
"""

from __future__ import annotations

import contextvars
import hashlib
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .util import LOG

SLOW = 2.0
MIN_SECONDS = 1.0
MAX_SECONDS = 60.0

PROMPT = """这个视频是原片一个镜头放慢 {slow:g} 倍后的样子（共 {seconds:.1f} 秒）。只分析摄像机（镜头）怎么动，不管内容讲什么。
按时间顺序分段写出整段的运镜：
- 每段写起止秒数（就用这个放慢后视频里的秒数）、运镜（可以组合，例如「推近+环绕」「拉远+升起」「下摇+横移」；可用：固定、推、拉、左右摇、上下摇、左右移、升、降、环绕（写顺/逆时针和大约绕了多少度）、跟随、滚转、变焦、手持晃动、甩镜）、方向和幅度（例如「推到脸部大特写」「绕到主体背后约 180 度」）、速度（慢/中/快/加速/减速）、这段开始和结束时的景别与机位角度。
- 主体自己在动、镜头没动的，写固定；画面完全不动（定格）的写「定格」。
- 中间有切镜或转场就在那里分段并写明；没有就是一镜到底。
最后用一句英文写出整段运镜路线（给视频生成模型照着做的，秒数换算回原速，即除以 {slow:g}）。
只输出 JSON：{{"one_take": true/false, "segments": [{{"start": 0, "end": 0, "move": "…", "detail": "…", "speed": "…", "from": "景别/角度", "to": "景别/角度"}}], "path_en": "…"}}"""


def _slowed(video: Path, start: float, end: float, out: Path) -> Path:
    if not out.is_file():
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{start:.3f}", "-t", f"{end - start:.3f}", "-i", str(video),
                        "-an", "-vf", f"setpts={SLOW}*PTS,scale=-2:480", "-r", "30", "-c:v", "libx264", "-crf", "26",
                        "-preset", "fast", str(out)], check=True)
    return out


def _clean(raw: dict, start: float) -> dict | None:
    segments = []
    for item in raw.get("segments") or []:
        if not isinstance(item, dict):
            continue
        try:
            a, b = float(item.get("start")) / SLOW, float(item.get("end")) / SLOW
        except (TypeError, ValueError):
            continue
        segments.append({"start": round(start + a, 2), "end": round(start + b, 2),
                         **{k: str(item.get(k) or "").strip() for k in ("move", "detail", "speed", "from", "to")}})
    if not segments:
        return None
    return {"segments": segments, "one_take": bool(raw.get("one_take", True)),
            "path_en": str(raw.get("path_en") or "").strip(), "by": raw.get("_model", "")}


def read_paths(reader, video: Path, shots: list[dict], out: Path, workers: int = 3) -> dict:
    """Sets ``shot["camera_path"]`` on every shot long enough to move; returns counts for the analysis block."""

    asked = [s for s in shots if MIN_SECONDS <= float(s["end"]) - float(s["start"]) <= MAX_SECONDS]
    errors: list[str] = []

    def one(shot: dict) -> None:
        start, end = float(shot["start"]), float(shot["end"])
        tag = hashlib.sha1(f"{video.resolve()}:{start:.3f}:{end:.3f}".encode()).hexdigest()[:10]
        clip = _slowed(video, start, end, out / "camera" / f"{shot.get('id', tag)}_{tag}.mp4")
        try:
            raw = reader.ask_json(PROMPT.format(slow=SLOW, seconds=(end - start) * SLOW), [(clip, "video/mp4")])
        except Exception as exc:  # noqa: BLE001  the breakdown goes on without the path
            errors.append(f"{shot.get('id')}: {str(exc)[:160]}")
            return
        path = _clean(raw if isinstance(raw, dict) else {}, start)
        if path:
            shot["camera_path"] = path

    LOG.info("camera paths: %d shots, by %s", len(asked), reader.describe())
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        for fut in [pool.submit(contextvars.copy_context().run, one, s) for s in asked]:
            fut.result()
    return {"asked": len(asked), "ok": sum(1 for s in asked if s.get("camera_path")), "by": reader.describe(), "errors": errors}


CUT_PROMPT = """这个视频是原片一段放慢 {slow:g} 倍后的样子（共 {seconds:.1f} 秒）。看图片的人怀疑下面这些时间点（放慢后视频里的秒数）有切镜：{points}。
逐个判断：那里是真的切镜/转场（画面换成另一个机位或另一场戏，中间没有连续的过渡），还是同一个镜头里摄像机在快速运动（推拉、环绕、甩镜、升降），画面连续变过去的。快速运镜会让前后两帧差很多，但中间是连着的，不算切镜。
只输出 JSON：{{"points": [{{"t": 秒数, "cut": true/false, "why": "一句话"}}]}}"""
CUT_PAD = 1.5
CUT_SPAN = 8.0


def check_cuts(reader, video: Path, cuts: list[dict], duration: float, out: Path, workers: int = 3) -> tuple[list[dict], dict]:
    """Survey cuts that only a look at stills found, checked by a reader that watches the clip around them.

    A fast camera move (an orbit, a whip, a push through clouds) changes the picture as much as a cut does
    from one still to the next; a cut the pixels' own detector found ("tool") is kept as it is."""

    doubtful = [c for c in cuts if c.get("by") != "tool" and c.get("kind", "cut") == "cut"]
    if not doubtful:
        return cuts, {"asked": 0, "dropped": []}
    groups: list[list[dict]] = []
    for cut in sorted(doubtful, key=lambda c: c["t"]):
        if groups and cut["t"] + CUT_PAD - (groups[-1][0]["t"] - CUT_PAD) <= CUT_SPAN:
            groups[-1].append(cut)
        else:
            groups.append([cut])
    dropped: list[float] = []
    errors: list[str] = []

    def one(group: list[dict]) -> None:
        a, b = max(0.0, group[0]["t"] - CUT_PAD), min(duration, group[-1]["t"] + CUT_PAD)
        tag = hashlib.sha1(f"{video.resolve()}:cuts:{a:.3f}:{b:.3f}".encode()).hexdigest()[:10]
        clip = _slowed(video, a, b, out / "camera" / f"cuts_{tag}.mp4")
        points = "、".join(f"{(c['t'] - a) * SLOW:.1f}" for c in group)
        try:
            raw = reader.ask_json(CUT_PROMPT.format(slow=SLOW, seconds=(b - a) * SLOW, points=points), [(clip, "video/mp4")])
        except Exception as exc:  # noqa: BLE001  unchecked cuts stand
            errors.append(str(exc)[:160])
            return
        for item in (raw or {}).get("points") or []:
            try:
                t = a + float(item.get("t")) / SLOW
            except (TypeError, ValueError, AttributeError):
                continue
            if item.get("cut") is False:
                near = min(group, key=lambda c: abs(c["t"] - t))
                if abs(near["t"] - t) <= 0.4:
                    dropped.append(near["t"])

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        for fut in [pool.submit(contextvars.copy_context().run, one, g) for g in groups]:
            fut.result()
    kept = [c for c in cuts if c["t"] not in dropped]
    if dropped:
        LOG.info("camera: %d survey cuts were one moving shot, dropped (%s)", len(dropped), ", ".join(f"{t:.2f}" for t in sorted(dropped)))
    return kept, {"asked": len(doubtful), "dropped": sorted(dropped), "errors": errors}
