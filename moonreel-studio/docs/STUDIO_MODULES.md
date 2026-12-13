# Studio modules

MoonReel's core flow is unchanged: pick a niche, approve a script, let the worker produce each scene with Muse and
render the video. Six optional modules sit next to it, each with its own page in the sidebar. They share one
database and one worker with the core flow.

> [!NOTE]
> These modules are **experimental**. Their tests run offline against a mock provider (see
> [Tests](#tests)); end-to-end runs on a real muse.ai account have not been verified yet. Expect rough edges, and
> watch your Muse quota while you try them.

| Page | What it does |
| --- | --- |
| **Video Intelligence** (`/intelligence`) | Upload a reference video. MoonReel measures shots, motion, burned-in captions, loudness and look, classifies genre and style on separate axes, and can save the result as a Video DNA. |
| **Video DNA** (`/dna`) | Versioned style recipes ("DNA") with a draft, review and approved lifecycle. An approved version can be pinned to a niche or a project, and its rules then steer that project's scripts and Muse prompts. |
| **Director Studio** (`/director`) | Turns a script into a shot list with locked characters, places and props, a timeline you can trim shot by shot, and style engines for stickman, hand-drawn and cinematic videos. |
| **Prompt & Providers** (`/providers`) | Shows what each generation provider can do, previews the keyframe and video prompts sent for each shot, and connects your own ComfyUI server. |
| **Post-Prod & Batch** (`/postproduction`) | Mixes narration, music and effects to broadcast loudness, adds licensed stock B-roll, re-renders one chapter without redoing the video, and queues batches of videos from a CSV or JSON file. |
| **QA & Release** (`/qa`) | Checks every shot and the final video (black frames, flashes, sync, captions, genre and style match) and can regenerate a weak shot on its own. |

## How they connect

```
reference video ──▶ Video Intelligence ──▶ Video DNA (approve a version)
                                               │ pin to a niche or project
                                               ▼
idea or locked script ──▶ Director (shots, assets, timeline) ──▶ prompt packets ──▶ provider (muse2api)
                                                                                      │ keyframes, clips
                                                                                      ▼
                                              Post-production (audio mix, render) ──▶ QA (shot + video checks)
                                                                                      │ you approve
                                                                                      ▼
                                                                                  final MP4
```

The DNA page's **Produce** button starts this whole chain as one *canonical production lifecycle*
(`src/lib/orchestration/canonical-pipeline.ts`). It runs as a pg-boss job in the worker, saves a checkpoint after
every step so a restarted worker resumes instead of starting over, waits for your approval of the plan before it
spends any Muse quota, and marks the video `COMPLETED` only after the QA checks and the release gate pass. Output
from the mock provider is never marked `COMPLETED`.

If several machines share one database, set `MOONREEL_WORKER_RECOVERY=false` on all but one: on start a worker
re-queues every unfinished production it finds, and a machine cannot finish one whose files live elsewhere.

Pinning a DNA version to an ordinary project also works: the script prompt gets the DNA's rules and each scene's
prompt is compiled from them. Projects without a pinned DNA behave exactly as before.

## Muse quota

Each shot in a DNA production costs one keyframe and one clip, like a scene in the core flow. Regenerating a shot from
the QA page costs one more clip per try. Keep `MUSE_CONCURRENCY=1` and start with short videos.

`MUSE_CONCURRENCY` applies to each queue separately, and muse2api drives a single browser. Do not start a DNA
production while ordinary scenes are being produced, or the two will send Muse tasks at the same time.

## Reference video analyzer (Python)

Video Intelligence and the visual QA checks call a Python program in `services/video-analyzer/`. It builds on
[rea-video](https://github.com/JuneYaooo/rea-video) (Apache-2.0), vendored unmodified in
`services/video-analyzer/vendor/`. It runs locally and does not call any AI service: the vision-model features of
rea-video stay switched off, and the analyzer gets only the environment variables it needs (`src/lib/python.ts`),
not your API keys.

```bash
# from moonreel-studio/
python3 -m venv ~/.moonreel/analyzer-venv
~/.moonreel/analyzer-venv/bin/pip install -r services/video-analyzer/requirements.txt
echo "PYTHON_BIN=$HOME/.moonreel/analyzer-venv/bin/python" >> .env
brew install tesseract      # optional: OCR of burned-in captions (apt install tesseract-ocr on Linux)
```

Without it the rest of MoonReel works; only reference analysis and the visual QA checks fail.

## ComfyUI and stock footage

- **ComfyUI** is an optional second provider. Run your own ComfyUI server and set `COMFYUI_BASE_URL` (and
  `COMFYUI_API_TOKEN` if it needs one). MoonReel never routes to it unless you pick it, and only workflows built
  from an allowlist of nodes are accepted. ComfyUI is GPL-3.0; MoonReel only talks to it over HTTP.
- **Stock B-roll** needs `PEXELS_API_KEY`. Every clip's source and license are recorded with the project.

## Login

MoonReel has no login by default, because it is meant to run on your own machine. Set `MOONREEL_OWNER_TOKEN`
(`openssl rand -hex 32`) to protect it: every page and API route then needs a session from `/login` or an
`Authorization: Bearer <token>` header, and state-changing requests need the CSRF token the login sets. Optional
`MOONREEL_EDITOR_TOKEN` and `MOONREEL_VIEWER_TOKEN` give scripts narrower access. Media under `/api/files` checks
access itself, so links work from a logged-in browser and from signed URLs.

Other safeguards that are always on: uploads are checked by content (magic bytes) and size while streaming,
outgoing fetches of user-supplied URLs refuse private and link-local addresses (SSRF), file serving refuses
symlinks that lead outside `STORAGE_DIR`, and the new API routes are rate limited.

The custom code sandbox in Director Studio (JavaScript expressions for motion graphics) is off unless
`MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION=true`, and even then runs only on Linux inside bubblewrap with Node's
permission model. Built-in motion graphics do not need it.

## Database

All new tables are defined with Drizzle in `src/db/schema-*.ts` and created by `pnpm db:push`, like the rest of
the schema. Upgrading an existing install is just `pnpm db:push`: the new tables are additive and existing tables
are not changed.

## Tests

The modules come with integration tests in `tests/` (Node's built-in test runner). They need a throwaway Postgres
database and FFmpeg; see "Running the tests" in [CONTRIBUTING.md](../../CONTRIBUTING.md). Some tests are skipped
unless their extra requirements are present:

- **Reference video analyzer:** `PYTHON_BIN` pointing at a Python with
  `services/video-analyzer/requirements.txt` installed (18 tests across analysis, Video DNA and Hard QC).
- **Real reference footage:** set `MOONREEL_REFERENCE_CORPUS` to a folder holding clones of
  [stickman-video-director](https://github.com/kaomei/stickman-video-director) and
  [hand-drawn-video-prompts](https://github.com/kaomei/hand-drawn-video-prompts).
- **Custom code sandbox:** Linux with `/usr/bin/bwrap` and unprivileged user namespaces.

## Known gaps

- Not yet verified end-to-end with a live muse.ai account; tests use a deterministic mock provider.
- Some of the new pages build their English and Vietnamese text inline instead of through the dictionaries.
- Genre and style classification is heuristic (OpenCV measurements, not a vision model). Low-confidence results
  ask for manual review instead of guessing.
