# MoonReel Universal Studio — Deterministic Test Fixtures

All automated test suites (`tests/baseline-regression.test.mts` and `tests/phase01-*.test.mts` through `tests/phase07-qa-e2e-security.test.mts`) are **100% self-contained and offline-reproducible**:

- **Static Text & Batch Fixtures (committed in this folder):**
  - `sample-reference.VIDEO.md` — `VIDEO.md` v1.0 specification report for Video Intelligence import verification.
  - `sample-batch.csv` & `sample-batch.json` — Multi-item CSV and JSON batch manifests for Batch Studio ingestion and honest quota estimation.
- **On-Demand Media Fixtures (synthesized deterministically at test start via FFmpeg & `sharp` into isolated `/tmp/moonreel-phase*-test-storage`):**
  - `clean_paper_shot.mp4`, `dirty_canvas_shot.mp4`, `clean_master.mp4` (`-15.1 LUFS` EBU R128), `corrupt_black_flash.mp4` (injected `0.6s` black frames + `<85ms` strobe flash), multi-genre reference clips, and zero-quota SVG-to-MP4 code renders.
  - Zero copyrighted third-party creator videos, music tracks, or external network calls are used or stored in the repository.
