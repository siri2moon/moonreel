"""Antigravity's `agy` CLI as a video reader, through the user's own Google sign-in.

An OpenAI-compatible gateway may accept a clip and silently pass the model a still instead, so camera moves and
actions come back as "fixed". `agy` opens the files itself (its read_file tool hands the model a video as frames, one
a second), so the model really watches the clip. It does not hear it: answers about sound are left to the measured
audio (``hears_sound``).

Turn it on with REA_VLM_VIDEO_READER=agy. REA_AGY_MODEL picks the model (default gemini-4-neon-low),
REA_AGY_BIN the binary, REA_AGY_CONCURRENCY how many run at once (default 3), REA_AGY_TIMEOUT seconds per answer.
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

DEFAULT_MODEL = "gemini-4-neon-low"


class AgyError(RuntimeError):
    pass


def binary() -> str:
    found = os.getenv("REA_AGY_BIN", "") or shutil.which("agy") or ""
    if not found:
        home = Path.home() / ".local" / "bin" / "agy"
        found = str(home) if home.is_file() else ""
    return found


class AgyClient:
    """ask_json(prompt, media) like VLMClient; media = [(path, mime)], images and video/mp4 clips."""

    media = "both"
    hears_sound = False

    def __init__(self, cache_dir: Path | None = None):
        self.bin = binary()
        if not self.bin:
            raise AgyError("agy not found: install Antigravity's CLI or set REA_AGY_BIN")
        self.model = os.getenv("REA_AGY_MODEL", "") or DEFAULT_MODEL
        self.timeout = float(os.getenv("REA_AGY_TIMEOUT", "") or 600)
        self._slots = threading.Semaphore(max(1, int(os.getenv("REA_AGY_CONCURRENCY", "") or 3)))
        self.cache_dir = cache_dir
        if cache_dir:
            cache_dir.mkdir(parents=True, exist_ok=True)

    def describe(self) -> str:
        return f"{self.model} @ agy"

    def _key(self, prompt: str, media: list[tuple[Path, str]]) -> str:
        h = hashlib.sha1(json.dumps({"prompt": prompt, "reader": "agy", "model": self.model}, ensure_ascii=False).encode())
        for p, mime in media:
            h.update(mime.encode())
            h.update(hashlib.sha1(Path(p).read_bytes()).digest())
        return h.hexdigest()

    def ask_json(self, prompt: str, media: list[tuple[Path, str]], max_tokens: int = 4096) -> dict:
        from .vlm import parse_json

        cached = self.cache_dir / f"agy_{self._key(prompt, media)}.json" if self.cache_dir else None
        if cached and cached.is_file():
            try:
                got = json.loads(cached.read_text(encoding="utf-8"))
                if isinstance(got, dict):
                    return got
            except (OSError, ValueError):
                pass
        with tempfile.TemporaryDirectory(prefix="rea-agy-") as tmp:
            names = []
            for i, (p, mime) in enumerate(media, start=1):
                kind = "video" if mime.startswith("video/") else "image"
                name = f"{i:02d}_{kind}{Path(p).suffix or ('.mp4' if kind == 'video' else '.jpg')}"
                shutil.copyfile(p, Path(tmp) / name)
                names.append(f"{name}（{'视频' if kind == 'video' else '图片'}）")
            ask = (
                ("先用 read_file 依次打开当前目录里的这些文件，看清楚再回答（不要运行任何命令，也不要抽帧）："
                 + "、".join(names) + "。视频是按时间连续看的，注意画面和镜头在时间上怎么变化。\n\n" if names else "")
                + prompt
                + "\n\n只输出一个 JSON 对象，不要任何别的文字。"
            )
            last = ""
            for attempt in range(2):
                with self._slots:
                    try:
                        run = subprocess.run(
                            [self.bin, "-p", ask, "--output-format", "json", "--model", self.model, "--sandbox",
                             "--print-timeout", f"{int(self.timeout)}s"],
                            cwd=tmp, capture_output=True, text=True, timeout=self.timeout + 60,
                        )
                    except subprocess.TimeoutExpired:
                        last = f"agy took longer than {int(self.timeout)} s"
                        continue
                try:
                    envelope = json.loads(run.stdout.strip().splitlines()[-1]) if run.stdout.strip() else {}
                except ValueError:
                    envelope = {}
                text = str(envelope.get("response") or "") if isinstance(envelope, dict) else ""
                if run.returncode != 0 or envelope.get("status") not in (None, "SUCCESS"):
                    last = (run.stderr or run.stdout or f"exit {run.returncode}").strip()[-300:]
                    LOG.warning("agy attempt %d failed: %s", attempt + 1, last[:200])
                    continue
                try:
                    out = parse_json(text)
                except ValueError as exc:
                    last = f"agy answer was not JSON: {exc}"
                    LOG.warning("agy attempt %d: %s", attempt + 1, last[:200])
                    continue
                out["_model"] = f"agy:{self.model}"
                out["_seconds"] = envelope.get("duration_seconds")
                if cached:
                    cached.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
                return out
        raise AgyError(last or "agy gave no answer")
