"""Claude Code's `claude` CLI as the image reader, through the user's own sign-in.

Claude opens the pictures itself (its Read tool shows it an image), so nothing goes through a model endpoint. It does
not watch video: a clip handed to it is cut into a few frames first, in time order, and it is told so. It does not
hear either (``hears_sound``).

Turn it on with REA_VLM_READER=claude. REA_CLAUDE_MODEL picks the model (default: the login's own),
REA_CLAUDE_BIN the binary, REA_CLAUDE_CONCURRENCY how many run at once (default 3), REA_CLAUDE_TIMEOUT seconds per
answer, REA_CLAUDE_CLIP_FRAMES how many frames stand for a clip (default 8).
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

from .util import LOG


class ClaudeReaderError(RuntimeError):
    pass


def binary() -> str:
    found = os.getenv("REA_CLAUDE_BIN", "") or shutil.which("claude") or ""
    if not found:
        home = Path.home() / ".local" / "bin" / "claude"
        found = str(home) if home.is_file() else ""
    return found


def _clip_frames(clip: Path, folder: Path, stem: str, count: int) -> list[Path]:
    """``count`` frames spread over a clip, in time order."""
    from .media import duration_s

    try:
        length = max(0.1, float(duration_s(clip)))
    except Exception:  # noqa: BLE001 - a clip whose length can't be read still gives a first frame
        length = 0.1
    frames = []
    for i in range(count):
        at = length * (i + 0.5) / count
        out = folder / f"{stem}_{i + 1:02d}.jpg"
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-ss", f"{at:.3f}", "-i", str(clip), "-frames:v", "1",
                        "-vf", "scale='min(768,iw)':-2", "-y", str(out)], capture_output=True)
        if out.is_file():
            frames.append(out)
    return frames


class ClaudeClient:
    """ask_json(prompt, media) like VLMClient; media = [(path, mime)], images, and clips read as frames."""

    media = "frames"
    hears_sound = False

    def __init__(self, cache_dir: Path | None = None):
        self.bin = binary()
        if not self.bin:
            raise ClaudeReaderError("claude not found: install Claude Code or set REA_CLAUDE_BIN")
        self.model = os.getenv("REA_CLAUDE_MODEL", "")
        self.timeout = float(os.getenv("REA_CLAUDE_TIMEOUT", "") or 600)
        self.clip_frames = max(2, int(os.getenv("REA_CLAUDE_CLIP_FRAMES", "") or 8))
        self._slots = threading.Semaphore(max(1, int(os.getenv("REA_CLAUDE_CONCURRENCY", "") or 3)))
        self.cache_dir = cache_dir
        if cache_dir:
            cache_dir.mkdir(parents=True, exist_ok=True)

    def describe(self) -> str:
        return f"{self.model or 'default'} @ claude"

    def _key(self, prompt: str, media: list[tuple[Path, str]]) -> str:
        h = hashlib.sha1(json.dumps({"prompt": prompt, "reader": "claude", "model": self.model}, ensure_ascii=False).encode())
        for p, mime in media:
            h.update(mime.encode())
            h.update(hashlib.sha1(Path(p).read_bytes()).digest())
        return h.hexdigest()

    def ask_json(self, prompt: str, media: list[tuple[Path, str]], max_tokens: int = 4096) -> dict:
        from .vlm import parse_json

        cached = self.cache_dir / f"claude_{self._key(prompt, media)}.json" if self.cache_dir else None
        if cached and cached.is_file():
            try:
                got = json.loads(cached.read_text(encoding="utf-8"))
                if isinstance(got, dict):
                    return got
            except (OSError, ValueError):
                pass
        with tempfile.TemporaryDirectory(prefix="rea-claude-") as tmp:
            names = []
            for i, (p, mime) in enumerate(media, start=1):
                if mime.startswith("video/"):
                    frames = _clip_frames(Path(p), Path(tmp), f"{i:02d}_clip", self.clip_frames)
                    if frames:
                        names.append(f"{'、'.join(f.name for f in frames)}（第 {i} 项是一段视频，这几张是它按时间顺序截的帧）")
                    continue
                name = f"{i:02d}_image{Path(p).suffix or '.jpg'}"
                shutil.copyfile(p, Path(tmp) / name)
                names.append(f"{name}（图片）")
            ask = (
                ("先用 Read 依次打开当前目录里的这些文件，看清楚再回答（不要运行任何命令）："
                 + "；".join(names) + "。\n\n" if names else "")
                + prompt
                + "\n\n只输出一个 JSON 对象，不要任何别的文字。"
            )
            command = [self.bin, "-p", ask, "--output-format", "json", "--allowedTools", "Read",
                       "--setting-sources", "user", "--strict-mcp-config", "--no-session-persistence"]
            if self.model:
                command += ["--model", self.model]
            last = ""
            for attempt in range(2):
                with self._slots:
                    try:
                        run = subprocess.run(command, cwd=tmp, capture_output=True, text=True, timeout=self.timeout,
                                             stdin=subprocess.DEVNULL)
                    except subprocess.TimeoutExpired:
                        last = f"claude took longer than {int(self.timeout)} s"
                        continue
                try:
                    envelope = json.loads(run.stdout.strip().splitlines()[-1]) if run.stdout.strip() else {}
                except ValueError:
                    envelope = {}
                text = str(envelope.get("result") or "") if isinstance(envelope, dict) else ""
                if run.returncode != 0 or (isinstance(envelope, dict) and envelope.get("is_error")):
                    last = (run.stderr or text or run.stdout or f"exit {run.returncode}").strip()[-300:]
                    LOG.warning("claude attempt %d failed: %s", attempt + 1, last[:200])
                    continue
                try:
                    out = parse_json(text)
                except ValueError as exc:
                    last = f"claude answer was not JSON: {exc}"
                    LOG.warning("claude attempt %d: %s", attempt + 1, last[:200])
                    continue
                out["_model"] = f"claude:{self.model or 'default'}"
                out["_seconds"] = (envelope.get("duration_ms") or 0) / 1000 if isinstance(envelope, dict) else None
                if cached:
                    cached.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
                return out
        raise ClaudeReaderError(last or "claude gave no answer")
