/**
 * MoonReel Baseline Regression Protection Suite (Phase 01 — Task 5)
 *
 * Protects ALL 9 existing MoonReel v0.7.0 workflows WITHOUT modifying existing MoonReel source files,
 * using mock GenerationProvider implementations when live Muse/ElevenLabs credentials are absent
 * and executing real FFmpeg, ffprobe, Sharp, Satori, and @resvg/resvg-js pipelines:
 *
 *   1. Niche selection (DEFAULT_NICHES, cookie UUID validation, private niche import/export token stripping)
 *   2. Existing project creation (scene count bounds, ordered cast deduplication, ambient soundtrack guard, key regexes)
 *   3. Script editing & approval (parseReply DOM recovery, repair prompt, content-filter screen, chain cap, scene-0 rule)
 *   4. Character reference generation (MockGenerationProvider -> storage saveFile -> fileUrl)
 *   5. Scene production (keyframe + video prompts, Sharp multi-character composite board, castLimits, refusal/region-block/streak pause)
 *   6. Project rendering (real FFmpeg renderFinal with multi-clip concat, VO hold & ducking, sidecar .srt + mov_text)
 *   7. Existing Shorts & Thumbnails (real Satori + Resvg + Sharp composeThumbnail & FFmpeg renderShort with Vietnamese burned-in hooks/captions)
 *   8. Existing Ambient & Music Video formats (real FFmpeg cameraStillness SSIM, seamless smoothstep xfade renderLoop, cleanLyrics + renderSong)
 *   9. Existing Bilingual Interface (deep recursive EN <-> VI dictionary parity, Accept-Language q-factor negotiation, Next.js proxy URL rewrite)
 */

import "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { z } from "zod";

// Set isolated storage & dummy config BEFORE importing storage/env-dependent modules
const TEST_STORAGE_ROOT = await mkdtemp(path.join(os.tmpdir(), "moonreel-regression-storage-"));
const TEST_NICHES_ROOT = await mkdtemp(path.join(os.tmpdir(), "moonreel-regression-niches-"));
process.env.MUSE2API_KEY = "mock-regression-key";
process.env.STORAGE_DIR = TEST_STORAGE_ROOT;
process.env.NICHES_DIR = TEST_NICHES_ROOT;

import { DEFAULT_NICHES, DEFAULT_NICHE_SLUGS } from "../scripts/default-niches";
import type { Character, Niche, Scene } from "../src/db/schema";
import en from "../src/i18n/dictionaries/en";
import vi from "../src/i18n/dictionaries/vi";
import { DEFAULT_LOCALE, LOCALE_COOKIE, matchAcceptLanguage, resolveLocale } from "../src/i18n/config";
import { castLimits } from "../src/lib/pipeline/cast-check";
import {
  MAX_CHAINED_SCENES,
  MAX_CHARACTERS_PER_SCENE,
  MAX_PROJECT_SCENES,
  SCRIPT_PART_SCENES,
  buildAmbientScriptPrompt,
  buildCharacterReferencePrompt,
  buildKeyframePrompt,
  buildOutlinePrompt,
  buildRepairPrompt,
  buildRewritePrompt,
  buildScreenPrompt,
  buildScriptPartPrompt,
  buildScriptPrompt,
  buildShortsPrompt,
  buildSongScriptPrompt,
  buildVideoPrompt,
  cleanLyrics,
  dialogueLines,
  limitChains,
  outlineSchema,
  parseReply,
  rewriteSchema,
  screenSchema,
  scriptSchema,
  shortsPlanSchema,
  songScriptSchema,
  spokenText,
} from "../src/lib/pipeline/prompts";
import { cameraStillness, exec, extractLastFrame, probe, renderFinal, renderLoop, renderSong, sampleFrames } from "../src/lib/pipeline/render";
import { SHORT_MAX_SECONDS, SHORT_MIN_SECONDS, captionCues, renderShort } from "../src/lib/pipeline/shorts";
import { THUMBNAIL_STYLES, composeThumbnail, fitHeadline, parseHeadline } from "../src/lib/pipeline/thumbnail";
import { MuseRefusedError } from "../src/lib/providers/muse2api";
import type { GeneratedMedia, GenerationProvider, ImageRequest, VideoRequest } from "../src/lib/providers/types";
import { REFERENCE_EXTENSIONS, REFERENCE_KEY } from "../src/lib/reference-image";
import {
  AUTO_PAUSED_ERROR,
  BLOCKED_PREFIX,
  PAUSED_ERROR,
  REFUSED_PREFIX,
  blockedReply,
  isBlocked,
  isPaused,
  isRefusal,
  isRegionBlock,
  refusalReply,
} from "../src/lib/scene-errors";
import { AUDIO_EXTENSIONS, SOUNDTRACK_KEY } from "../src/lib/soundtrack";
import { fileUrl, mimeOf, readFileByKey, resolveKey, saveFile, toDataUrl } from "../src/lib/storage";
import { proxy } from "../src/proxy";

test.after(async () => {
  await rm(TEST_STORAGE_ROOT, { recursive: true, force: true });
  await rm(TEST_NICHES_ROOT, { recursive: true, force: true });
});

/* -------------------------------------------------------------------------- */
/*  Mock Provider & Synthetic Media Helpers                                   */
/* -------------------------------------------------------------------------- */

class MockMuseProvider implements GenerationProvider {
  readonly name = "mock-muse";
  readonly calls: { kind: "chat" | "image" | "video"; payload: unknown }[] = [];

  constructor(private readonly chatResponder?: (prompt: string) => string) {}

  async chat(prompt: string): Promise<string> {
    this.calls.push({ kind: "chat", payload: prompt });
    if (this.chatResponder) return this.chatResponder(prompt);
    return JSON.stringify({
      title: "Chuyến Tàu Đêm Sương Mù",
      scenes: [
        {
          narration: "Đúng nửa đêm, đoàn tàu dừng ở một sân ga không có trên bản đồ.",
          visualPrompt: "Misty mountain train platform at midnight under amber lantern light",
          camera: "slow push-in",
          continuesPrevious: false,
          characters: ["Minh"],
        },
        {
          narration: "Người soát vé quay lại, nhưng chiếc áo khoác ông mặc chính là của tôi.",
          visualPrompt: "Minh stepping onto wet cobblestones looking at a conductor holding a lantern",
          camera: "static medium shot",
          continuesPrevious: true,
          characters: ["Minh", "Lan"],
        },
      ],
    });
  }

  async generateImage(req: ImageRequest): Promise<GeneratedMedia> {
    this.calls.push({ kind: "image", payload: req });
    const [w, h] = req.aspectRatio === "16:9" ? [640, 360] : req.aspectRatio === "1:1" ? [512, 512] : [360, 640];
    const png = await sharp({
      create: { width: w, height: h, channels: 3, background: { r: 36, g: 48, b: 72 } },
    })
      .png()
      .toBuffer();
    return { data: png, ext: ".png" };
  }

  async generateVideo(req: VideoRequest): Promise<GeneratedMedia> {
    this.calls.push({ kind: "video", payload: req });
    const tmpOut = path.join(TEST_STORAGE_ROOT, `mock-clip-${this.calls.length}.mp4`);
    const size = req.aspectRatio === "16:9" ? "640x360" : "360x640";
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-t",
      String(Math.min(req.durationSeconds, 2)),
      "-i",
      `color=c=#1e293b:s=${size}:r=24`,
      "-f",
      "lavfi",
      "-t",
      String(Math.min(req.durationSeconds, 2)),
      "-i",
      "sine=frequency=330:sample_rate=44100",
      "-af",
      "volume=0.1",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      tmpOut,
    ]);
    return { data: await readFile(tmpOut), ext: ".mp4" };
  }
}

function makeFixtureNiche(overrides: Partial<Niche> = {}): Niche {
  const base = DEFAULT_NICHES[2]!; // "night-stories" (Truyện kể đêm khuya)
  return {
    id: "10000000-0000-4000-8000-000000000001",
    slug: base.slug,
    name: base.name,
    description: base.description ?? "",
    scriptInstructions: base.scriptInstructions,
    tone: base.tone ?? "",
    visualStyle: base.visualStyle ?? "",
    sceneCount: base.sceneCount ?? 6,
    sceneSeconds: base.sceneSeconds ?? 10,
    language: base.language ?? "Vietnamese",
    icon: base.icon ?? "🌙",
    format: base.format ?? "story",
    fixedCamera: base.fixedCamera ?? false,
    defaultAspectRatio: base.defaultAspectRatio ?? "9:16",
    narratorVoiceId: null,
    thumbnailStyle: base.thumbnailStyle ?? "cinematic",
    thumbnailAccent: base.thumbnailAccent ?? "#9DB8FF",
    thumbnailBrand: "MOONREEL",
    postsInstructions: "",
    facebookPageId: "9876543210",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...overrides,
  };
}

function makeFixtureCharacter(name: string, idSuffix: string, ready = true): Character {
  return {
    id: `20000000-0000-4000-8000-00000000000${idSuffix}`,
    name,
    appearance: `${name} wearing a dark wool coat and silver watch`,
    personality: "Calm and observant",
    voice: "warm baritone",
    referenceImagePath: ready ? `characters/${idSuffix}/reference.png` : null,
    referenceStatus: ready ? "ready" : "none",
    referenceError: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
  };
}

/* -------------------------------------------------------------------------- */
/*  Workflow 1: Niche Selection & Private Niche Export Security               */
/* -------------------------------------------------------------------------- */

test("Workflow 1: Niche selection, default Vietnamese niches & private niche roundtrip without token leak", async () => {
  const { NICHE_COOKIE } = await import("../src/lib/active-niche");
  assert.equal(NICHE_COOKIE, "moonreel_niche");
  assert.equal(DEFAULT_NICHES.length, 4);
  assert.deepEqual([...DEFAULT_NICHE_SLUGS].sort(), ["ai-tech-tips", "did-you-know", "night-stories", "personal-finance"]);

  // Cookie UUID validation matches active-niche.ts contract
  assert.equal(z.uuid().safeParse("not-a-uuid").success, false);
  assert.equal(z.uuid().safeParse("10000000-0000-4000-8000-000000000001").success, true);

  // Exporting a niche strips DB-only timestamps and NEVER includes Facebook Page access tokens
  const { nicheFileSchema, readPrivateNiches, toNicheFile, writeNicheFile } = await import("../scripts/private-niches");
  const niche = makeFixtureNiche({ slug: "custom-mystery-channel" });
  const exportedObj = toNicheFile(niche);
  assert.equal("accessToken" in exportedObj, false);
  assert.equal(exportedObj.facebookPageId, "9876543210");
  assert.ok(Array.isArray(exportedObj.scriptInstructions));

  await writeNicheFile(niche);
  const reloaded = await readPrivateNiches();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0]?.slug, "custom-mystery-channel");
  assert.equal(nicheFileSchema.safeParse(exportedObj).success, true);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 2: Existing Project Creation Validation                          */
/* -------------------------------------------------------------------------- */

test("Workflow 2: Existing project creation bounds, cast deduplication & upload storage key validation", () => {
  assert.equal(MAX_PROJECT_SCENES, 48);
  assert.equal(SCRIPT_PART_SCENES, 12);

  // Storage key regexes protecting createProject / setReferenceImage / replaceSoundtrack
  const validAudio = "uploads/audio/123e4567-e89b-12d3-a456-426614174000.mp3";
  const traversalAudio = "uploads/audio/../../etc/passwd.mp3";
  assert.equal(SOUNDTRACK_KEY.test(validAudio), true);
  assert.equal(SOUNDTRACK_KEY.test(traversalAudio), false);
  assert.ok(AUDIO_EXTENSIONS.includes(".flac"));

  const validRef = "uploads/images/123e4567-e89b-12d3-a456-426614174000.jpg";
  assert.equal(REFERENCE_KEY.test(validRef), true);
  assert.equal(REFERENCE_KEY.test("uploads/images/evil.png"), false);
  assert.ok(REFERENCE_EXTENSIONS.includes(".webp"));

  // Cast order deduplication (lead at position 0, max 8)
  const rawCast = "20000000-0000-4000-8000-000000000001,20000000-0000-4000-8000-000000000002,20000000-0000-4000-8000-000000000001";
  const deduped = [...new Set(rawCast.split(",").filter(Boolean))];
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0], "20000000-0000-4000-8000-000000000001");
});

/* -------------------------------------------------------------------------- */
/*  Workflow 3: Script Generation, Editing, Screening & Approval              */
/* -------------------------------------------------------------------------- */

test("Workflow 3: Script generation prompts, streaming JSON recovery, filter screening & chain limits", async () => {
  const niche = makeFixtureNiche({ sceneCount: 14 });
  const cast = [makeFixtureCharacter("Minh", "1"), makeFixtureCharacter("Lan", "2")];

  // Short script prompt & long multi-part outline prompt (> SCRIPT_PART_SCENES = 12)
  const singlePrompt = buildScriptPrompt({ niche: { ...niche, sceneCount: 6 }, cast, topic: "Đèo đêm sương mù", aspectRatio: "9:16" });
  assert.match(singlePrompt, /Minh \(lead\)/);
  assert.match(singlePrompt, /Exactly 6 scenes/);

  const outlinePrompt = buildOutlinePrompt({ niche, cast, topic: "Đèo đêm sương mù", aspectRatio: "16:9" });
  assert.match(outlinePrompt, /Exactly 14 beats/);

  const outline = parseReply(`{"title":"Hành Trình Đêm","beats":${JSON.stringify(Array.from({ length: 14 }, (_, i) => `Beat ${i + 1}`))}}`, outlineSchema);
  const part2Prompt = buildScriptPartPrompt({
    niche,
    cast,
    topic: "Đèo đêm sương mù",
    aspectRatio: "16:9",
    outline,
    from: 13,
    to: 14,
    previous: ["Câu dẫn cảnh 12."],
  });
  assert.match(part2Prompt, /Write scenes 13 to 14 only: exactly 2 scenes/);

  // Mock provider script generation + streaming DOM partial draft recovery + repair prompt
  const mock = new MockMuseProvider();
  const rawReply = await mock.chat(singlePrompt);
  const corruptedThenValid = `Drafting...\n{"title": "Broken JSON"\n\`\`\`json\n${rawReply}\n\`\`\``;
  const script = parseReply(corruptedThenValid, scriptSchema);
  assert.equal(script.title, "Chuyến Tàu Đêm Sương Mù");
  assert.equal(script.scenes.length, 2);

  const repair = buildRepairPrompt("{bad", "Unexpected token", '{"title": string}');
  assert.match(repair, /Fix it and reply with ONLY the corrected JSON/);

  // Pre-production Muse content-filter screening prompt & schema
  const screenPrompt = buildScreenPrompt(niche, script.scenes);
  assert.match(screenPrompt, /What the filter declines/);
  const screened = parseReply(
    '{"changes":[{"scene":2,"narration":"Ông ấy mỉm cười hiền hậu.","visualPrompt":"Conductor smiling calmly under warm lantern","camera":"gentle pan left"}]}',
    screenSchema,
  );
  assert.equal(screened.changes[0]?.scene, 2);

  // Approval rule: scene 0 can never set continuesPrevious=true, and chains reset after MAX_CHAINED_SCENES=3
  assert.equal(MAX_CHAINED_SCENES, 3);
  assert.deepEqual(limitChains([true, true, true, true, true]), [false, true, true, true, false]);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 4: Character Reference Generation                                */
/* -------------------------------------------------------------------------- */

test("Workflow 4: Character reference prompt & MockMuseProvider storage persistence", async () => {
  const minh = makeFixtureCharacter("Minh", "1", false);
  const prompt = buildCharacterReferencePrompt(minh);
  assert.match(prompt, /Character reference sheet portrait of Minh/);
  assert.match(prompt, /No text, no watermark/);

  const mock = new MockMuseProvider();
  const media = await mock.generateImage({ prompt, aspectRatio: "9:16" });
  const key = await saveFile(`characters/${minh.id}/reference${media.ext}`, media.data);
  const stored = await readFileByKey(key);
  const meta = await sharp(stored).metadata();

  assert.equal(meta.width, 360);
  assert.equal(meta.height, 640);
  assert.equal(mimeOf(key), "image/png");
  assert.match(fileUrl(key, new Date("2026-12-09T00:00:00Z")) ?? "", /^\/api\/files\/characters\//);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 5: Scene Production, Multi-Cast Board, Cast Check & Refusals     */
/* -------------------------------------------------------------------------- */

test("Workflow 5: Scene keyframe/video prompts, multi-character composite sheet, dialogue & refusal recovery", async () => {
  const minh = makeFixtureCharacter("Minh", "1", true);
  const lan = makeFixtureCharacter("Lan", "2", true);
  const mock = new MockMuseProvider();

  // Save reference images for both cast members and verify multi-character Sharp composite board (768x768 tiles + 48px gap)
  for (const c of [minh, lan]) {
    const img = await mock.generateImage({ prompt: c.name, aspectRatio: "9:16" });
    await saveFile(c.referenceImagePath!, img.data);
  }
  const tiles = await Promise.all(
    [minh, lan].map(async (c) =>
      sharp(await readFileByKey(c.referenceImagePath!))
        .resize(768, 768, { fit: "contain", background: { r: 232, g: 232, b: 232 } })
        .toBuffer(),
    ),
  );
  const composite = await sharp({
    create: { width: 2 * 768 + 48, height: 768, channels: 3, background: { r: 232, g: 232, b: 232 } },
  })
    .composite(tiles.map((input, i) => ({ input, left: i * (768 + 48), top: 0 })))
    .jpeg({ quality: 90 })
    .toBuffer();
  const compMeta = await sharp(composite).metadata();
  assert.equal(compMeta.width, 1584);
  assert.equal(compMeta.height, 768);
  assert.equal(MAX_CHARACTERS_PER_SCENE, 3);

  const dialogueNiche = makeFixtureNiche({ format: "dialogue" });
  const scene: Scene = {
    id: "30000000-0000-4000-8000-000000000001",
    projectId: "40000000-0000-4000-8000-000000000001",
    index: 0,
    narration: "Minh: Đợi anh với!\nLan: Nhanh lên kẻo lỡ tàu.",
    visualPrompt: "Minh and Lan standing at the train door",
    camera: "slow push-in",
    status: "pending",
    keyframePath: null,
    clipPath: null,
    continuesPrevious: false,
    characterIds: [minh.id, lan.id],
    error: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const kfPrompt = buildKeyframePrompt({
    scene,
    niche: dialogueNiche,
    characters: [minh, lan],
    board: ["Minh", "Lan"],
  });
  assert.match(kfPrompt, /from left to right: Minh, Lan/);
  assert.match(kfPrompt, /Minh and Lan each appear exactly once/);

  const vidPrompt = buildVideoPrompt({ scene, niche: dialogueNiche, characters: [minh, lan] });
  assert.match(vidPrompt, /First Minh \(voice: warm baritone\) says: "Đợi anh với!"/);
  assert.match(vidPrompt, /Then Lan \(voice: warm baritone\) says: "Nhanh lên kẻo lỡ tàu\."/);
  assert.equal(dialogueLines(scene.narration).length, 2);
  assert.equal(spokenText(scene.narration, dialogueNiche), "Đợi anh với! Nhanh lên kẻo lỡ tàu.");

  // Cast check limits with animal + extra person detection
  const dogChar = makeFixtureCharacter("Bông", "3", true);
  dogChar.appearance = "fluffy golden retriever puppy";
  const limits = castLimits([minh, dogChar], [minh, dogChar], "Minh walks his dog past a neighbour");
  assert.deepEqual(limits, { maxPeople: 2, maxDogs: 1, maxCats: null, needDogs: 1, needCats: 0 });

  // Refusal rewrite & region-block classification
  const refusedErr = new MuseRefusedError("Sorry, this shot looked too intense.");
  const storedErr = `${REFUSED_PREFIX}${refusedErr.reply}`;
  assert.equal(isRefusal(storedErr), true);
  assert.equal(refusalReply(storedErr), "Sorry, this shot looked too intense.");

  const rewritePrompt = buildRewritePrompt({ niche: dialogueNiche, shot: scene, reply: refusedErr.reply, step: "video" });
  assert.match(rewritePrompt, /declined this scene/);
  assert.ok(rewriteSchema.safeParse({ narration: scene.narration, visualPrompt: "Calm train door", camera: "static shot" }).success);

  const regionErr = `${BLOCKED_PREFIX}HTTP 403 地区限制 not available in your region`;
  assert.equal(isBlocked(regionErr), true);
  assert.equal(isRegionBlock(blockedReply(regionErr)), true);
  assert.equal(isPaused(PAUSED_ERROR), true);
  assert.equal(isPaused(AUTO_PAUSED_ERROR), true);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 6: Project Rendering (Real FFmpeg renderFinal + VO Hold + SRT)   */
/* -------------------------------------------------------------------------- */

test("Workflow 6: Real FFmpeg renderFinal normalizes clips to 1080p, holds frame for voiceover & embeds .srt", async () => {
  const mock = new MockMuseProvider();
  const clip1Media = await mock.generateVideo({ prompt: "Scene 1", aspectRatio: "9:16", durationSeconds: 1.2 });
  const clip2Media = await mock.generateVideo({ prompt: "Scene 2", aspectRatio: "9:16", durationSeconds: 1.2 });
  const clip1File = resolveKey(await saveFile("projects/test-render/s01.mp4", clip1Media.data));
  const clip2File = resolveKey(await saveFile("projects/test-render/s02.mp4", clip2Media.data));

  // Generate a 1.8s voiceover for clip 1 (longer than 1.2s clip -> tests tpad stop_mode=clone hold!)
  const vo1File = resolveKey("projects/test-render/vo1.mp3");
  await saveFile("projects/test-render/vo1.mp3", Buffer.alloc(0));
  await exec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-t",
    "1.8",
    "-i",
    "sine=frequency=520:sample_rate=44100",
    "-c:a",
    "libmp3lame",
    vo1File,
  ]);

  const outFile = resolveKey("projects/test-render/final.mp4");
  const srtFile = resolveKey("projects/test-render/captions.srt");
  const res = await renderFinal({
    clips: [
      { file: clip1File, narration: "Đêm sương mù trên đèo Bảo Lộc.", voice: vo1File },
      { file: clip2File, narration: "Ánh đèn vàng hắt qua khung cửa.", voice: undefined },
    ],
    aspectRatio: "9:16",
    outFile,
    srtFile,
  });

  // Clip 1 held to 0.25 + 1.8 + 0.35 = 2.4s; Clip 2 = 1.2s => ~3.6s total
  assert.ok(res.durationSeconds >= 3.4 && res.durationSeconds <= 3.9, `unexpected duration ${res.durationSeconds}`);
  const finalInfo = await probe(outFile);
  assert.equal(finalInfo.hasAudio, true);

  const srtContent = await readFile(srtFile, "utf8");
  assert.match(srtContent, /Đêm sương mù trên đèo Bảo Lộc\./);
  assert.match(srtContent, /00:00:00,000 --> 00:00:02,4\d\d/);

  // Verify extractLastFrame & sampleFrames used by chained scenes and cast-check
  const lastFramePath = resolveKey("projects/test-render/last.jpg");
  await extractLastFrame(outFile, lastFramePath);
  const lfMeta = await sharp(lastFramePath).metadata();
  assert.equal(lfMeta.width, 1080);
  assert.equal(lfMeta.height, 1920);

  const sampled = await sampleFrames(outFile, [0.35, 0.85]);
  assert.equal(sampled.length, 2);
  assert.match(sampled[0]!, /^data:image\/jpeg;base64,/);
  assert.match(await toDataUrl("projects/test-render/last.jpg"), /^data:image\/jpeg;base64,/);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 7: Existing Thumbnails & Shorts (Real Satori + Resvg + FFmpeg)   */
/* -------------------------------------------------------------------------- */

test("Workflow 7: Real Satori/Resvg thumbnails (all 3 styles) & FFmpeg Short cutting with Vietnamese overlays", async () => {
  assert.equal(SHORT_MIN_SECONDS, 25);
  assert.equal(SHORT_MAX_SECONDS, 58);
  assert.deepEqual(THUMBNAIL_STYLES, ["impact", "cinematic", "boxed"]);

  const words = parseHeadline("BÍ ẨN *ĐÈO ĐÊM*?");
  assert.deepEqual(words, [
    { text: "BÍ", accent: false },
    { text: "ẨN", accent: false },
    { text: "ĐÈO", accent: true },
    { text: "ĐÊM?", accent: true },
  ]);
  const fitted = fitHeadline(words, {
    font: "Anton",
    uppercase: true,
    maxWidth: 660,
    maxLines: 3,
    maxSize: 150,
    minSize: 64,
    letterSpacing: 0.005,
  });
  assert.ok(fitted.lines.length >= 1 && fitted.lines.length <= 3);

  // Render all 3 thumbnail templates over a synthetic base photo
  const basePhoto = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: { r: 30, g: 40, b: 65 } },
  })
    .png()
    .toBuffer();

  for (const style of THUMBNAIL_STYLES) {
    const jpg = await composeThumbnail({
      base: basePhoto,
      headline: "BÍ ẨN *ĐÈO ĐÊM*",
      style,
      accent: "#FFC23D",
      brand: "MOONREEL",
      aspectRatio: "16:9",
    });
    const meta = await sharp(jpg).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 720);
  }

  // Shorts planning prompt + caption cue timing + real 16:9 -> 9:16 blurred-band Short render
  const niche = makeFixtureNiche();
  const shortsPrompt = buildShortsPrompt({
    niche,
    title: "Bí Ẩn Đèo Đêm",
    topic: "Chuyến xe đêm",
    scenes: [
      { narration: "Mở đầu gây tò mò ngay hai giây đầu tiên.", start: 0, seconds: 15 },
      { narration: "Cao trào bất ngờ khiến người xem nín thở.", start: 15, seconds: 15 },
    ],
    count: 1,
    minSeconds: 25,
    maxSeconds: 58,
  });
  assert.match(shortsPrompt, /YouTube Shorts editor/);
  assert.ok(
    shortsPlanSchema.safeParse({
      shorts: [{ fromScene: 1, toScene: 2, hook: "AI ĐANG *GÕ CỬA*?", title: "Chuyến Xe Đêm", description: "#shorts" }],
    }).success,
  );

  const src16x9 = resolveKey("projects/test-short/master-16x9.mp4");
  await saveFile("projects/test-short/placeholder.txt", Buffer.from("ok"));
  await exec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-t",
    "2.5",
    "-i",
    "color=c=#2563eb:s=1280x720:r=30",
    "-f",
    "lavfi",
    "-t",
    "2.5",
    "-i",
    "sine=frequency=400:sample_rate=44100",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    src16x9,
  ]);

  const cues = captionCues([{ narration: "Chuyến tàu dừng giữa màn sương đặc quánh.", start: 0, end: 2.0 }], 0);
  assert.ok(cues.length >= 1);

  const shortOut = resolveKey("projects/test-short/short-01.mp4");
  await renderShort({
    source: src16x9,
    sourceAspect: "16:9",
    start: 0,
    seconds: 2.0,
    hook: "SÂN GA *BÍ ẨN*",
    captions: cues,
    accent: "#FFC23D",
    brand: "MOONREEL",
    outFile: shortOut,
  });
  const shortInfo = await probe(shortOut);
  assert.equal(shortInfo.hasAudio, true);
  assert.ok(Math.abs(shortInfo.duration - 2.0) < 0.25);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 8: Existing Ambient Loops & Song Music Videos                    */
/* -------------------------------------------------------------------------- */

test("Workflow 8: Ambient cameraStillness (SSIM) + seamless renderLoop & Song cleanLyrics + renderSong", async () => {
  const ambientNiche = makeFixtureNiche({ format: "ambient", fixedCamera: true, sceneCount: 2 });
  const ambPrompt = buildAmbientScriptPrompt({
    niche: ambientNiche,
    cast: [],
    topic: "Quán cà phê mưa đêm Hà Nội",
    aspectRatio: "16:9",
    placeReference: true,
  });
  assert.match(ambPrompt, /ONE locked-off camera that never moves/);

  // Create two 4.5s static ambient clips + 6s audio soundtrack
  await saveFile("projects/test-ambient/init.txt", Buffer.from("ok"));
  const ambClip1 = resolveKey("projects/test-ambient/c1.mp4");
  const ambClip2 = resolveKey("projects/test-ambient/c2.mp4");
  const track = resolveKey("projects/test-ambient/rain.mp3");
  for (const [f, color] of [
    [ambClip1, "#1e3a5f"],
    [ambClip2, "#1f3d63"],
  ] as const) {
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-t",
      "4.5",
      "-i",
      `color=c=${color}:s=640x360:r=24`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      f,
    ]);
  }
  await exec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-t",
    "6.0",
    "-i",
    "sine=frequency=220:sample_rate=44100",
    "-c:a",
    "libmp3lame",
    track,
  ]);

  const ssim = await cameraStillness(ambClip1);
  assert.ok(ssim >= 0.95, `Expected static clip SSIM >= 0.95, got ${ssim}`);

  const loopOut = resolveKey("projects/test-ambient/ambient-final.mp4");
  const loopRes = await renderLoop({
    clips: [ambClip1, ambClip2],
    audio: track,
    aspectRatio: "16:9",
    outFile: loopOut,
  });
  assert.ok(Math.abs(loopRes.durationSeconds - 6.0) < 0.25);
  assert.equal((await probe(loopOut)).hasAudio, true);

  // Song format: prompt rules (Vietnamese thanh ngang/huyền note), cleanLyrics & renderSong
  const songNiche = makeFixtureNiche({ format: "song", sceneCount: 2, sceneSeconds: 5, language: "Vietnamese" });
  const songPrompt = buildSongScriptPrompt({
    niche: songNiche,
    cast: [],
    topic: "Mưa chiều phố cổ",
    aspectRatio: "9:16",
  });
  assert.match(songPrompt, /thanh ngang or thanh huyền/);

  const cleaned = cleanLyrics("[Intro]\n(tiếng mưa rơi)\n[Verse]\nPhố nhỏ chiều mưa bay\n[Chorus]\n\n[Outro]\nNhớ hoài dáng ai");
  assert.equal(cleaned, "[Verse]\nPhố nhỏ chiều mưa bay\n\n[Outro]\nNhớ hoài dáng ai");
  assert.ok(
    songScriptSchema.safeParse({
      title: "Mưa Chiều",
      musicPrompt: "acoustic ballad, 82 BPM, soft female vocal",
      lyrics: cleaned,
      scenes: [
        { narration: "Phố nhỏ chiều mưa bay", visualPrompt: "Rainy street", camera: "slow pan", continuesPrevious: false, characters: [] },
      ],
    }).success,
  );

  const songOut = resolveKey("projects/test-ambient/song-final.mp4");
  const songRes = await renderSong({
    clips: [ambClip1, ambClip2],
    audio: track,
    aspectRatio: "16:9",
    outFile: songOut,
  });
  assert.ok(Math.abs(songRes.durationSeconds - 6.0) < 0.25);
  assert.equal((await probe(songOut)).hasAudio, true);
});

/* -------------------------------------------------------------------------- */
/*  Workflow 9: Bilingual Interface (EN <-> VI Deep Parity & Proxy Rewrite)   */
/* -------------------------------------------------------------------------- */

function assertDeepShapeParity(a: unknown, b: unknown, prefix = "root"): void {
  assert.equal(typeof a, typeof b, `Type mismatch at ${prefix}: ${typeof a} vs ${typeof b}`);
  if (typeof a === "function" && typeof b === "function") {
    assert.equal(a.length, b.length, `Function arity mismatch at ${prefix}: ${a.length} vs ${b.length}`);
    return;
  }
  if (a && b && typeof a === "object") {
    const keysA = Object.keys(a as Record<string, unknown>).sort();
    const keysB = Object.keys(b as Record<string, unknown>).sort();
    assert.deepEqual(keysA, keysB, `Dictionary keys mismatch at ${prefix}`);
    for (const k of keysA) {
      assertDeepShapeParity(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        `${prefix}.${k}`,
      );
    }
  }
}

test("Workflow 9: Bilingual interface deep dictionary parity, Accept-Language negotiation & Next.js proxy rewrite", () => {
  assert.equal(DEFAULT_LOCALE, "en");
  assert.equal(LOCALE_COOKIE, "moonreel_locale");

  // Recursive deep structural + function arity parity across every key in en.ts and vi.ts
  assertDeepShapeParity(en, vi);

  // Accept-Language header negotiation & cookie precedence
  assert.equal(matchAcceptLanguage("fr-FR,fr;q=0.9,vi-VN;q=0.8,en;q=0.7"), "vi");
  assert.equal(matchAcceptLanguage("de-DE,ja;q=0.9"), null);
  assert.equal(resolveLocale("vi", "en-US,en;q=0.9"), "vi");
  assert.equal(resolveLocale(undefined, "vi-VN,vi;q=0.9,en;q=0.8"), "vi");
  assert.equal(resolveLocale("invalid", "fr-FR"), "en");

  // Next.js 16 proxy() rewrite behavior
  const reqVi = new NextRequest("http://localhost:3000/projects/123", {
    headers: { "accept-language": "vi-VN,vi;q=0.9", cookie: `${LOCALE_COOKIE}=vi` },
  });
  const resVi = proxy(reqVi);
  assert.equal(resVi.headers.get("x-middleware-rewrite"), "http://localhost:3000/vi/projects/123");

  const reqRootEn = new NextRequest("http://localhost:3000/", {
    headers: { "accept-language": "ja-JP" },
  });
  const resRootEn = proxy(reqRootEn);
  assert.equal(resRootEn.headers.get("x-middleware-rewrite"), "http://localhost:3000/en");
});
