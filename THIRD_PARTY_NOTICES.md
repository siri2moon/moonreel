# Third-party notices

MoonReel is released under the MIT License (see `LICENSE`). It includes or builds on the third-party work listed
below. Each item keeps its own license.

## Vendored source code

### rea-video

- Source: https://github.com/JuneYaooo/rea-video at commit `a83b78691d7225a7ad6e9afc2fe4fdc2bc5f13de`
- Location: `moonreel-studio/services/video-analyzer/vendor/rea_video/` (unmodified)
- License: Apache License 2.0. The license text and the upstream `NOTICE` file are kept next to the code as
  `LICENSE.rea-video.Apache-2.0.txt` and `NOTICE.rea-video.txt`.
- Copyright 2026 JuneYaooo.

rea-video can download optional model weights at run time (for example BandIt v2 stem separation, CC BY-SA 4.0).
MoonReel does not ship those weights and does not enable that download by default.

## Runtime dependencies that are not bundled

- **videomd** (https://github.com/videomd/videomd): installed with pip; validates and reads `VIDEO.md` packages.
- **muse2api** (https://github.com/bynne2602/muse2api, MIT): runs as its own Docker container.
- **ComfyUI** (https://github.com/Comfy-Org/ComfyUI, GPL-3.0): optional. MoonReel only talks to a ComfyUI server
  you run yourself, over HTTP. No ComfyUI code is included or linked. Model weights you load into ComfyUI keep
  their own licenses; `src/lib/providers/comfyui-adapter.ts` lists the ones the adapter knows about.
- **Pexels / Pixabay**: optional stock footage search, used only when you set an API key. Footage keeps the
  license of the site it comes from, and MoonReel records the attribution for each clip.

## Bundled fonts

The fonts in `moonreel-studio/assets/fonts/` are under the SIL Open Font License 1.1; the license texts sit next
to them (`OFL-*.txt`).

## Ideas and methods adapted from other projects

The Video DNA, Director, post-production and QA modules were written for MoonReel. Some of their rules and
structures were adapted from the projects below. No code, media or prompt text from them is included.

| Project | License | What was adapted |
| --- | --- | --- |
| [win4r/video-director](https://github.com/win4r/video-director) | MIT | Asset bible, timeline checks, streaming picture QA, audio mixing rules |
| [kaomei/stickman-video-director](https://github.com/kaomei/stickman-video-director) | MIT | Stickman style presets, model vs code engine split, five-beat structure |
| [kaomei/hand-drawn-video-prompts](https://github.com/kaomei/hand-drawn-video-prompts) | MIT | Warm paper `#F8F6EF` hand-drawn style rules |
| [sonlovinbot-team/Muse-animated-short-film](https://github.com/sonlovinbot-team/Muse-animated-short-film) | MIT | Aspect ratio lock for reference sheets, story bible to keyframe flow |
| [svenkatreddy/universal-video-skills](https://github.com/svenkatreddy/universal-video-skills) | MIT | Model-neutral shot briefs with per-model adapters, failure codes |
| [ifeihong/aigc-film-studio](https://github.com/ifeihong/aigc-film-studio) | MIT | Asset `@tag`s, 180-degree rule checks, shot duration estimate |
| [harry0703/MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo) | MIT | Stock footage search and attribution |
| [apimodels/muse-video-prompts](https://github.com/apimodels/muse-video-prompts) | CC BY 4.0 (editorial notes) | General observations about Muse prompt structure; no creator prompts are copied |
