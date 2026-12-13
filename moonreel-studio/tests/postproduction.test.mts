import "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

import { cameraStillness, exec, probe } from "../src/lib/pipeline/render";
import { MockDeterministicProvider } from "../src/lib/providers/mock-provider";
import {
  createAudioFirstProductionPlan,
  synthesizeConfigurableTtsLines,
  verifyAndProtectLockedNarration,
} from "../src/lib/postproduction/audio-engine";
import {
  controlBatchCampaign,
  createBatchCampaign,
  parseBatchManifestInput,
} from "../src/lib/postproduction/batch-engine";
import {
  adjustAndApproveShortCandidate,
  extractConfigurableShortCandidates,
  renderApprovedShortCandidate,
} from "../src/lib/postproduction/shorts-engine";
import {
  acquireAndCacheStockAsset,
  extractSemanticStockKeywords,
  sanitizePublicAttributionUrl,
  searchStockMediaCandidates,
} from "../src/lib/postproduction/stock-media-adapter";
import { executeUnifiedRenderJob } from "../src/lib/postproduction/unified-renderer";
import { resolveKey, saveFile } from "../src/lib/storage";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");

process.env.MUSE2API_KEY ??= "phase06-offline-test-key";
process.env.STORAGE_DIR = "/tmp/moonreel-phase06-test-storage";

async function makeTestVideoClip(
  storageKey: string,
  colorHex: string,
  width: number,
  height: number,
  durationSec: number,
): Promise<string> {
  const tmp = path.join(os.tmpdir(), `p06-vid-${crypto.randomUUID()}.mp4`);
  try {
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      `color=c=${colorHex}:s=${width}x${height}:r=24:d=${durationSec}`,
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=stereo",
      "-t",
      String(durationSec),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      tmp,
    ]);
    const buf = fs.readFileSync(tmp);
    await saveFile(storageKey, buf);
    return crypto.createHash("sha256").update(buf).digest("hex");
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

async function makeTestAudioTrack(
  storageKey: string,
  freqHz: number,
  durationSec: number,
  withAcousticPauses = false,
): Promise<string> {
  const tmp = path.join(os.tmpdir(), `p06-aud-${crypto.randomUUID()}.wav`);
  try {
    if (withAcousticPauses) {
      const seg = Number(((durationSec - 1.2) / 3).toFixed(2));
      await exec("ffmpeg", [
        "-y",
        "-hide_banner",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${freqHz}:duration=${seg}`,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=mono:d=0.6",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${freqHz + 35}:duration=${seg}`,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=mono:d=0.6",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${freqHz - 20}:duration=${seg}`,
        "-filter_complex",
        "[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[a]",
        "-map",
        "[a]",
        tmp,
      ]);
    } else {
      await exec("ffmpeg", [
        "-y",
        "-hide_banner",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=${freqHz}:duration=${durationSec}`,
        tmp,
      ]);
    }
    const buf = fs.readFileSync(tmp);
    await saveFile(storageKey, buf);
    return crypto.createHash("sha256").update(buf).digest("hex");
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

test("Optional Stock Media Adapter: semantic VI/EN keywords, token-stripped URLs, SHA-256 caching, license tracking & anti-substitution policy", async () => {
  const v6Schemas = [
    "unified-render-job-spec.v6.schema.json",
    "audio-first-production-plan.v6.schema.json",
    "stock-media-attribution.v6.schema.json",
    "batch-campaign.v6.schema.json",
    "extracted-short-candidate.v6.schema.json",
    "resource-usage-report.v6.schema.json",
  ];
  for (const file of v6Schemas) {
    assert.equal(fs.existsSync(path.join(STUDIO_ROOT, "schemas", file)), true, `Missing ${file}`);
  }

  const kw = extractSemanticStockKeywords("Đêm mưa trên phố cổ ánh đèn đường phản chiếu", "mystery");
  assert.ok(kw.some((k) => k.includes("rain night street")));

  assert.equal(
    sanitizePublicAttributionUrl("https://www.pexels.com/video/12345/?api_key=SECRET_TOKEN#frag"),
    "https://www.pexels.com/video/12345/",
  );
  assert.throws(
    () => sanitizePublicAttributionUrl("https://user:secret@example.com/video"),
    /embedded credentials/,
  );

  const searched = await searchStockMediaCandidates({
    scriptSegment: "Đêm mưa trên phố cổ",
    aspectRatio: "16:9",
    minDurationSec: 3,
  });
  assert.ok(searched.candidates.length >= 1);

  // Blocked when stockFootageEnabled is false
  await assert.rejects(
    () =>
      acquireAndCacheStockAsset({
        candidate: searched.candidates[0]!,
        stockFootageEnabled: false,
      }),
    /disabled for this project/,
  );

  // Blocked when substituting for required cinematic animation without owner authorization
  await assert.rejects(
    () =>
      acquireAndCacheStockAsset({
        candidate: searched.candidates[0]!,
        stockFootageEnabled: true,
        requiresCinematicAnimationOnly: true,
        ownerAuthorizedCinematicSubstitution: false,
      }),
    /cannot substitute for required cinematic/,
  );

  // Allowed when explicitly enabled and records verified attribution & license
  const stockAsset = await acquireAndCacheStockAsset({
    candidate: searched.candidates[0]!,
    stockFootageEnabled: true,
    requiresCinematicAnimationOnly: false,
  });
  assert.equal(stockAsset.sourceType, "AUTHORIZED_STOCK_FOOTAGE");
  assert.ok(stockAsset.stockAttribution?.licenseName.includes("CC0"));
  assert.equal(fs.existsSync(resolveKey(stockAsset.storageKey)), true);
});

test("Audio Production & Audio-First Mode: blocks auto-paid TTS, segments acoustic pauses, locks narration SHA-256 & enforces DNA pan/zoom lock", async () => {
  // Never auto-enable paid cloud TTS
  await assert.rejects(
    () =>
      synthesizeConfigurableTtsLines({
        voiceId: "elevenlabs-paid-voice-id",
        lines: ["Xin chào"],
        explicitlyAuthorizePaidElevenLabs: false,
      }),
    /requires explicit owner authorization/,
  );

  const narrationKey = "uploads/audio/locked_longform_story_p06.wav";
  const expectedSha = await makeTestAudioTrack(narrationKey, 240, 10.2, true);

  const plan = await createAudioFirstProductionPlan({
    title: "Hồ Sơ Đêm Sương Mù (Audio-First Locked)",
    narrationStorageKey: narrationKey,
    transcriptText:
      "Ai đã gõ cửa căn biệt thự lúc hai giờ sáng? Suốt ba mươi năm căn phòng áp mái luôn khóa kín. Nhưng dưới lớp bụi dày là cuốn nhật ký chưa từng công bố!",
    visualStrategy: "SELECTIVE_KEY_MOMENT_ANIMATION",
    dnaProhibitsPanZoom: true,
    configuredPanZoomMode: "GENTLE_PUSH_IN", // Must be overridden to NONE_LOCKED by DNA prohibition!
    chapterDurationTargetSec: 5,
  });

  assert.equal(plan.lockedAudioSha256, expectedSha);
  assert.equal(plan.isAudioLocked, true);
  assert.ok(plan.segments.length >= 3);

  // Sum of visual segment durations equals exact locked narration duration!
  const sumSegDur = plan.segments.reduce((acc, s) => acc + s.durationSec, 0);
  assert.ok(Math.abs(sumSegDur - plan.totalAudioDurationSec) <= 0.02);

  // Selective animation animates HOOK / CLIFFHANGER and holds still on EXPOSITION
  assert.ok(plan.segments.some((s) => s.assignedVisualKind === "ANIMATED_MOTION_CLIP"));
  assert.ok(plan.segments.some((s) => s.assignedVisualKind === "CINEMATIC_STILL_FRAME"));

  // DNA pan/zoom prohibition enforced across every segment
  for (const seg of plan.segments) {
    assert.equal(seg.effectivePanZoom, "NONE_LOCKED");
  }

  // App-level lock rejects shortening or replacing locked narration
  await assert.rejects(
    () =>
      verifyAndProtectLockedNarration({
        planId: plan.planId,
        attemptedDurationTrimSec: 5.0,
      }),
    /Cannot shorten or time-trim locked narration/,
  );

});

test("Unified 10-Source Renderer: A/V sync, DNA static camera stillness, soft+burned subtitles, 1:1/9:16/16:9 non-distorting fit & partial single-chapter regeneration", async () => {
  // Materialize all 6 visual source types + all 4 audio source types (= all 10 unified media sources!)
  const museSha = await makeTestVideoClip("p06/muse_clip.mp4", "0x1e293b", 1280, 720, 2.5);
  const comfySha = await makeTestVideoClip("p06/comfy_clip.mp4", "0x27364b", 1280, 720, 2.5);
  const userVidSha = await makeTestVideoClip("p06/user_upload.mp4", "0x312e81", 720, 1280, 2.0); // vertical clip inside 16:9 timeline -> safe blurred backdrop without cropping!
  const codeAnimSha = await makeTestVideoClip("p06/code_anim.mp4", "0x0f172a", 1280, 720, 2.0);

  const stillBuf = await sharp({
    create: { width: 1280, height: 720, channels: 3, background: { r: 248, g: 246, b: 239 } },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg"><circle cx="640" cy="360" r="140" fill="#1E3A8A"/><rect x="500" y="520" width="280" height="40" fill="#DC2626"/></svg>`,
        ),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
  await saveFile("p06/still_keyframe.png", stillBuf);
  const stillSha = crypto.createHash("sha256").update(stillBuf).digest("hex");

  const searchedStock = await searchStockMediaCandidates({
    scriptSegment: "rừng sương mù",
    aspectRatio: "16:9",
    minDurationSec: 2,
  });
  const stockAsset = await acquireAndCacheStockAsset({
    candidate: searchedStock.candidates[0]!,
    stockFootageEnabled: true,
  });

  const existingAudSha = await makeTestAudioTrack("p06/existing_narration.wav", 250, 6.0);
  const voSha = await makeTestAudioTrack("p06/tts_vo.wav", 300, 6.0);
  const bgmSha = await makeTestAudioTrack("p06/bgm_score.wav", 140, 12.0);
  const sfxSha = await makeTestAudioTrack("p06/sfx_riser.wav", 520, 1.2);

  const renderJobId = crypto.randomUUID();
  const baseSpec = {
    schemaVersion: "6.0" as const,
    renderJobId,
    projectId: null,
    directorSessionId: null,
    dnaVersionId: null,
    title: "10-Source 3-Chapter Unified Master",
    aspectRatio: "16:9" as const,
    qualityProfile: "STANDARD_720P" as const,
    targetFps: 24 as const,
    dnaProhibitsPanZoom: true, // Enforce zero zoompan across entire pipeline!
    stockFootageEnabled: true,
    requiresCinematicAnimationOnly: false,
    subtitles: {
      embedSoftSubtitles: true,
      burnInSubtitles: true,
      fontSizePx: 40,
    },
    branding: {
      enabled: true,
      watermarkText: "MOONREEL V6",
      position: "top_right" as const,
      opacity: 0.8,
    },
    exportThumbnail: true,
    audioMixDna: {
      targetIntegratedLufs: -14,
      maxTruePeakDbtp: -1.0,
      bgmDuckUnderDialogueLinear: 0.22,
      normalizeLoudness: true,
    },
    assets: [
      {
        assetId: "src_1_muse",
        sourceType: "MUSE_VIDEO" as const,
        storageKey: "p06/muse_clip.mp4",
        sha256: museSha,
        mimeType: "video/mp4",
        durationSec: 2.5,
        width: 1280,
        height: 720,
        characterTagIds: ["@char_minh"],
        stockAttribution: null,
      },
      {
        assetId: "src_2_comfy",
        sourceType: "COMFYUI_VIDEO" as const,
        storageKey: "p06/comfy_clip.mp4",
        sha256: comfySha,
        mimeType: "video/mp4",
        durationSec: 2.5,
        width: 1280,
        height: 720,
        characterTagIds: ["@char_minh"],
        stockAttribution: null,
      },
      {
        assetId: "src_3_still",
        sourceType: "GENERATED_STILL_IMAGE" as const,
        storageKey: "p06/still_keyframe.png",
        sha256: stillSha,
        mimeType: "image/png",
        durationSec: 0,
        width: 1280,
        height: 720,
        characterTagIds: ["@char_minh"],
        stockAttribution: null,
      },
      stockAsset,
      {
        assetId: "src_5_user_vid",
        sourceType: "USER_UPLOADED_FOOTAGE" as const,
        storageKey: "p06/user_upload.mp4",
        sha256: userVidSha,
        mimeType: "video/mp4",
        durationSec: 2.0,
        width: 720,
        height: 1280,
        characterTagIds: ["@char_minh"],
        stockAttribution: null,
      },
      {
        assetId: "src_6_code_anim",
        sourceType: "CODE_RENDERED_ANIMATION" as const,
        storageKey: "p06/code_anim.mp4",
        sha256: codeAnimSha,
        mimeType: "video/mp4",
        durationSec: 2.0,
        width: 1280,
        height: 720,
        characterTagIds: [],
        stockAttribution: null,
      },
      {
        assetId: "src_7_existing_aud",
        sourceType: "EXISTING_AUDIO" as const,
        storageKey: "p06/existing_narration.wav",
        sha256: existingAudSha,
        mimeType: "audio/wav",
        durationSec: 6.0,
        width: null,
        height: null,
        characterTagIds: [],
        stockAttribution: null,
      },
      {
        assetId: "src_8_vo",
        sourceType: "VOICEOVER" as const,
        storageKey: "p06/tts_vo.wav",
        sha256: voSha,
        mimeType: "audio/wav",
        durationSec: 6.0,
        width: null,
        height: null,
        characterTagIds: [],
        stockAttribution: null,
      },
      {
        assetId: "src_9_bgm",
        sourceType: "MUSIC" as const,
        storageKey: "p06/bgm_score.wav",
        sha256: bgmSha,
        mimeType: "audio/wav",
        durationSec: 12.0,
        width: null,
        height: null,
        characterTagIds: [],
        stockAttribution: null,
      },
      {
        assetId: "src_10_sfx",
        sourceType: "SOUND_EFFECTS" as const,
        storageKey: "p06/sfx_riser.wav",
        sha256: sfxSha,
        mimeType: "audio/wav",
        durationSec: 1.2,
        width: null,
        height: null,
        characterTagIds: [],
        stockAttribution: null,
      },
    ],
    visualTimeline: [
      // Chapter 0 (0.0s -> 4.0s): Still Image (requested GENTLE_PUSH_IN, must be locked static by DNA!) + Muse Video
      {
        itemId: "it_1",
        chapterIndex: 0,
        assetId: "src_3_still",
        sourceType: "GENERATED_STILL_IMAGE" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 2.0,
        timelineStartSec: 0,
        timelineEndSec: 2.0,
        isImportantNarrativeMoment: true,
        requestedPanZoom: "GENTLE_PUSH_IN" as const,
        effectivePanZoom: "GENTLE_PUSH_IN" as const,
        transitionIn: "hard_cut" as const,
        transitionDurationSec: 0,
        fitStrategy: "CONTAIN_PAD_SAFE" as const,
        captionText: "Bí mật nào mở màn câu chuyện trong căn phòng khóa kín?",
      },
      {
        itemId: "it_2",
        chapterIndex: 0,
        assetId: "src_1_muse",
        sourceType: "MUSE_VIDEO" as const,
        sourceTrimInSec: 0.2,
        sourceTrimOutSec: 2.2,
        timelineStartSec: 2.0,
        timelineEndSec: 4.0,
        isImportantNarrativeMoment: false,
        requestedPanZoom: "NONE_LOCKED" as const,
        effectivePanZoom: "NONE_LOCKED" as const,
        transitionIn: "dissolve" as const,
        transitionDurationSec: 0.3,
        fitStrategy: "CONTAIN_PAD_SAFE" as const,
        captionText: "Dấu chân dẫn qua hành lang gỗ lúc nửa đêm.",
      },
      // Chapter 1 (4.0s -> 8.0s): ComfyUI Video + Optional Licensed Stock Footage
      {
        itemId: "it_3",
        chapterIndex: 1,
        assetId: "src_2_comfy",
        sourceType: "COMFYUI_VIDEO" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 2.0,
        timelineStartSec: 4.0,
        timelineEndSec: 6.0,
        isImportantNarrativeMoment: true,
        requestedPanZoom: "NONE_LOCKED" as const,
        effectivePanZoom: "NONE_LOCKED" as const,
        transitionIn: "hard_cut" as const,
        transitionDurationSec: 0,
        fitStrategy: "CONTAIN_PAD_SAFE" as const,
        captionText: "Sự thật bất ngờ lộ diện dưới ánh đèn vàng!",
      },
      {
        itemId: "it_4",
        chapterIndex: 1,
        assetId: stockAsset.assetId,
        sourceType: "AUTHORIZED_STOCK_FOOTAGE" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 2.0,
        timelineStartSec: 6.0,
        timelineEndSec: 8.0,
        isImportantNarrativeMoment: false,
        requestedPanZoom: "NONE_LOCKED" as const,
        effectivePanZoom: "NONE_LOCKED" as const,
        transitionIn: "hard_cut" as const,
        transitionDurationSec: 0,
        fitStrategy: "CONTAIN_PAD_SAFE" as const,
        captionText: "Màn sương bao phủ dãy núi phía xa.",
      },
      // Chapter 2 (8.0s -> 12.0s): Vertical User Upload (safe blurred backdrop) + Code Animation
      {
        itemId: "it_5",
        chapterIndex: 2,
        assetId: "src_5_user_vid",
        sourceType: "USER_UPLOADED_FOOTAGE" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 2.0,
        timelineStartSec: 8.0,
        timelineEndSec: 10.0,
        isImportantNarrativeMoment: false,
        requestedPanZoom: "NONE_LOCKED" as const,
        effectivePanZoom: "NONE_LOCKED" as const,
        transitionIn: "hard_cut" as const,
        transitionDurationSec: 0,
        fitStrategy: "BLURRED_BACKDROP_SAFE" as const,
        captionText: "Tư liệu quay dọc được đặt trên nền mờ không cắt mất nhân vật.",
      },
      {
        itemId: "it_6",
        chapterIndex: 2,
        assetId: "src_6_code_anim",
        sourceType: "CODE_RENDERED_ANIMATION" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 2.0,
        timelineStartSec: 10.0,
        timelineEndSec: 12.0,
        isImportantNarrativeMoment: true,
        requestedPanZoom: "NONE_LOCKED" as const,
        effectivePanZoom: "NONE_LOCKED" as const,
        transitionIn: "fade_black" as const,
        transitionDurationSec: 0.3,
        fitStrategy: "CONTAIN_PAD_SAFE" as const,
        captionText: "Nhưng câu chuyện vẫn chưa dừng lại ở đó...",
      },
    ],
    audioTracks: [
      {
        trackId: "aud_1_existing",
        assetId: "src_7_existing_aud",
        role: "EXISTING_NARRATION" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 5.5,
        timelineStartSec: 0,
        gainLinear: 1.0,
        duckUnderDialogue: false,
        isLockedNarration: true,
      },
      {
        trackId: "aud_2_vo",
        assetId: "src_8_vo",
        role: "VOICEOVER" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 5.5,
        timelineStartSec: 6.2,
        gainLinear: 1.0,
        duckUnderDialogue: false,
        isLockedNarration: false,
      },
      {
        trackId: "aud_3_bgm",
        assetId: "src_9_bgm",
        role: "BACKGROUND_MUSIC" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 12.0,
        timelineStartSec: 0,
        gainLinear: 0.55,
        duckUnderDialogue: true,
        isLockedNarration: false,
      },
      {
        trackId: "aud_4_sfx",
        assetId: "src_10_sfx",
        role: "SOUND_EFFECTS" as const,
        sourceTrimInSec: 0,
        sourceTrimOutSec: 1.0,
        timelineStartSec: 4.0,
        gainLinear: 0.4,
        duckUnderDialogue: false,
        isLockedNarration: false,
      },
    ],
    dramaticSilences: [
      {
        windowId: "sil_pre_turn",
        startSec: 5.6,
        durationSec: 0.5,
        reason: "0.5s dramatic pause before Chapter 1 reveal",
      },
    ],
  };

  const firstRender = await executeUnifiedRenderJob({ spec: baseSpec });
  assert.equal(firstRender.chapters.length, 3);
  assert.equal(firstRender.effectiveVisualTimeline[0]?.effectivePanZoom, "NONE_LOCKED");
  assert.ok(firstRender.outputSrtKey);
  assert.ok(firstRender.outputThumbnailKey);

  // Verify A/V synchronization (< 0.1s drift) and output resolution (1280x720, SAR 1:1)
  assert.ok(
    firstRender.resourceReport.avSyncDriftSec <= 0.1,
    `Expected tight A/V sync, got drift ${firstRender.resourceReport.avSyncDriftSec}s`,
  );
  assert.equal(firstRender.resourceReport.outputWidth, 1280);
  assert.equal(firstRender.resourceReport.outputHeight, 720);
  assert.ok(firstRender.resourceReport.peakRssBytes > 0);
  assert.ok(firstRender.resourceReport.ffmpegPassCount >= 4);

  // Verify DNA pan/zoom prohibition actually kept the still image 100% static via SSIM cameraStillness!
  const ch0OnlySpec = {
    ...baseSpec,
    renderJobId: crypto.randomUUID(),
    subtitles: { embedSoftSubtitles: false, burnInSubtitles: false, fontSizePx: 36 },
    branding: { enabled: false, watermarkText: "", position: "top_right" as const, opacity: 0.5 },
    visualTimeline: [baseSpec.visualTimeline[0]!],
    audioTracks: [],
    dramaticSilences: [],
  };
  const stillCheckRender = await executeUnifiedRenderJob({ spec: ch0OnlySpec });
  const ssim = await cameraStillness(resolveKey(stillCheckRender.outputVideoKey));
  assert.ok(ssim >= 0.98, `DNA prohibited pan/zoom must yield static SSIM >= 0.98, got ${ssim}`);

  // Partial Single-Chapter Regeneration: regenerate ONLY Chapter 1 while reusing Chapter 0 and Chapter 2 untouched!
  const ch0ShaBefore = firstRender.chapters[0]!.sha256;
  const ch2ShaBefore = firstRender.chapters[2]!.sha256;
  const partialRegen = await executeUnifiedRenderJob({
    spec: baseSpec,
    onlyRegenerateChapterIndices: [1],
    existingChapters: firstRender.chapters,
  });
  assert.equal(partialRegen.resourceReport.regeneratedChaptersOnly, true);
  assert.equal(partialRegen.chapters[0]!.sha256, ch0ShaBefore);
  assert.equal(partialRegen.chapters[0]!.regeneratedCount, 0);
  assert.equal(partialRegen.chapters[1]!.regeneratedCount, 1);
  assert.equal(partialRegen.chapters[2]!.sha256, ch2ShaBefore);
  assert.equal(partialRegen.chapters[2]!.regeneratedCount, 0);
  assert.ok(partialRegen.resourceReport.avSyncDriftSec <= 0.1);

  // Verify optional 1:1 square output also renders cleanly without stretching SAR
  const squareRender = await executeUnifiedRenderJob({
    spec: {
      ...ch0OnlySpec,
      renderJobId: crypto.randomUUID(),
      aspectRatio: "1:1",
      qualityProfile: "PREVIEW_DRAFT",
    },
  });
  assert.equal(squareRender.resourceReport.outputWidth, 360);
  assert.equal(squareRender.resourceReport.outputHeight, 360);

  // 4. Configurable Shorts Engine: extract Hook/Peak/Cliffhanger, block pre-approval render & auto-publish, adjust window, approve & render 9:16 Short!
  const candidates = await extractConfigurableShortCandidates({
    renderJobId: firstRender.renderJobId,
    sourceVideoKey: firstRender.outputVideoKey,
    sourceAspect: "16:9",
    visualTimeline: firstRender.effectiveVisualTimeline,
    config: {
      shortCount: 3,
      targetDurationSec: 4,
      selectionCriteria: ["HOOK_OPENING", "EMOTIONAL_PEAK", "CLIFFHANGER_ENDING"],
      ctaText: "Xem trọn tập trên kênh",
      brandBadgeText: "MOONREEL",
    },
  });
  assert.equal(candidates.length, 3);
  assert.equal(candidates[0]!.approvalStatus, "PENDING_OWNER_APPROVAL");
  assert.equal(candidates[0]!.autoPublished, false);

  // Block rendering unapproved Short
  await assert.rejects(
    () => renderApprovedShortCandidate(candidates[0]!.shortCandidateId),
    /cannot be rendered before owner approval/,
  );

  // Block automatic social publishing
  await assert.rejects(
    () =>
      adjustAndApproveShortCandidate({
        shortCandidateId: candidates[0]!.shortCandidateId,
        decision: "APPROVED",
        attemptAutoPublish: true,
      }),
    /Automatic social publishing is prohibited/,
  );

  // Owner adjusts time range [0.5s .. 4.5s] and approves -> renders real 1080x1920 Short MP4!
  const approvedShort = await adjustAndApproveShortCandidate({
    shortCandidateId: candidates[0]!.shortCandidateId,
    newStartSec: 0.5,
    newEndSec: 4.5,
    newHookHeadline: "*BÍ MẬT ĐÊM SƯƠNG*",
    decision: "APPROVED",
    approvedBy: "studio-owner",
  });
  assert.equal(approvedShort.durationSec, 4);

  const renderedShort = await renderApprovedShortCandidate(approvedShort.shortCandidateId);
  assert.equal(renderedShort.approvalStatus, "RENDERED");
  assert.equal(renderedShort.autoPublished, false);
  assert.ok(renderedShort.renderedShortStorageKey);
  const shortProbed = await probe(resolveKey(renderedShort.renderedShortStorageKey!));
  assert.ok(Math.abs(shortProbed.duration - 4.0) <= 0.25);
});

test("Batch Production Engine: CSV/JSON import, priority ordering, honest capability quota estimation & pause/resume/cancel lifecycle", async () => {
  const csvText = [
    "title,scriptText,channelProfileSlug,aspectRatio,targetDurationSec,priority,providerProfileId",
    '"Tập A (Ưu tiên thấp)","Câu chuyện mở đầu nhẹ nhàng.",ch-alpha,9:16,18,30,muse2api:muse-spark-v1.5',
    '"Tập B (Ưu tiên cao, có dấu phẩy)","Bài học quan trọng, giải thích vì sao ghi chú bằng sơ đồ giúp nhớ lâu!",ch-beta,16:9,24,95,muse2api:muse-spark-v1.5',
  ].join("\n");

  const parsedCsv = parseBatchManifestInput("CSV", csvText);
  assert.equal(parsedCsv.length, 2);
  assert.equal(parsedCsv[1]!.title, "Tập B (Ưu tiên cao, có dấu phẩy)");

  // Reject paid external API auto-enablement in batch
  const paidItems = parseBatchManifestInput(
    "JSON",
    JSON.stringify([
      {
        title: "Paid Attempt",
        scriptText: "Test",
        providerProfileId: "apimodels-paid-documented:muse-video",
      },
    ]),
  );
  await assert.rejects(
    () =>
      createBatchCampaign({
        name: "Blocked Paid Batch",
        sourceMode: "JSON_IMPORT",
        items: paidItems,
      }),
    /Paid external provider .* cannot be enabled automatically/,
  );

  const campaign = await createBatchCampaign({
    name: "Series Batch Campaign",
    sourceMode: "CSV_IMPORT",
    priority: 75,
    items: parsedCsv,
  });

  // Priority 95 item sorted ahead of Priority 30 item
  assert.equal(campaign.items[0]!.priority, 95);
  assert.equal(campaign.quotaEstimates[0]!.assumedDailyProductionCapacityUsed, false);
  assert.equal(campaign.quotaEstimates[0]!.paidServiceAutoEnabled, false);

  // Pause -> blocks step execution -> Resume -> Step 1 item -> Cancel remaining
  const paused = await controlBatchCampaign({ batchId: campaign.batchId, action: "PAUSE" });
  assert.equal(paused.status, "PAUSED");
  await assert.rejects(
    () => controlBatchCampaign({ batchId: campaign.batchId, action: "STEP_EXECUTE_NEXT" }),
    /while campaign is PAUSED/,
  );

  await controlBatchCampaign({ batchId: campaign.batchId, action: "START_OR_RESUME" });
  const stepped = await controlBatchCampaign({
    batchId: campaign.batchId,
    action: "STEP_EXECUTE_NEXT",
    maxStepItems: 1,
    providerOverride: new MockDeterministicProvider("NONE"),
  });
  // The highest-priority item ran first. Mock footage is never released, so it ends QC_REJECTED
  // rather than COMPLETED; the lower-priority item has not started.
  assert.equal(stepped.items[0]!.status, "QC_REJECTED");
  assert.equal(stepped.progress.failed, 1);
  assert.equal(stepped.progress.completed, 0);
  assert.equal(stepped.items[1]!.status, "QUEUED");

  const cancelled = await controlBatchCampaign({ batchId: campaign.batchId, action: "CANCEL" });
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.progress.failed, 1);
  assert.equal(cancelled.progress.cancelled, 1);
});

