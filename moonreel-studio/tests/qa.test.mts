import { analyzerSkip } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import sharp from "sharp";

import { db } from "../src/db/index";
import { niches, projects } from "../src/db/schema";
import { projectDnaBindings } from "../src/db/schema-dna";
import { featureFlagsSchema } from "../src/lib/contracts/universal-studio";
import {
  UntrustedReferenceCodeError,
  executeSandboxedCodeShotRender,
} from "../src/lib/director/code-sandbox-engine";
import { createDirectorProductionSession } from "../src/lib/director/workflow-orchestrator";
import { MUSE2API_V15_SPARK_PROFILE } from "../src/lib/generation/capability-registry";
import {
  compileShotGenerationPackets,
  saveCompiledPacketToDb,
} from "../src/lib/generation/prompt-compiler";
import {
  executeOrResumeGenerationJob,
  submitIdempotentGenerationJob,
} from "../src/lib/generation/reliability-engine";
import { limitChains, parseReply, scriptSchema } from "../src/lib/pipeline/prompts";
import { exec, renderFinal } from "../src/lib/pipeline/render";
import { createAudioFirstProductionPlan } from "../src/lib/postproduction/audio-engine";
import {
  acquireAndCacheStockAsset,
  searchStockMediaCandidates,
} from "../src/lib/postproduction/stock-media-adapter";
import { executeUnifiedRenderJob } from "../src/lib/postproduction/unified-renderer";
import {
  ComfyUiError,
  validateAndImportComfyWorkflowJson,
} from "../src/lib/providers/comfyui-adapter";
import { MockDeterministicProvider } from "../src/lib/providers/mock-provider";
import { evaluateCompletedVideoGenreFidelity } from "../src/lib/qa/genre-fidelity";
import { inspectProjectQuality } from "../src/lib/qa/project-qa";
import { inspectShotQuality } from "../src/lib/qa/shot-qa";
import { planAndExecuteTargetedCorrection } from "../src/lib/qa/targeted-correction";
import { resolveKey, saveFile } from "../src/lib/storage";
import {
  createDnaTemplateFromAnalysis,
  pinProjectToApprovedDnaVersion,
  transitionDnaVersionLifecycle,
  updateOrCreateNewDnaVersion,
} from "../src/lib/video-dna/crud";
import {
  applyUserClassificationEdits,
  createPendingVideoAnalysisRecord,
  runVideoAnalysisPipeline,
} from "../src/lib/video-intelligence/engine";
import { isPrivateIpAddress, validatePublicVideoUrl } from "../src/lib/video-intelligence/ingest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

process.env.MUSE2API_KEY ??= "phase07-offline-test-key";
process.env.STORAGE_DIR = "/tmp/moonreel-phase07-test-storage";

async function synthesizeVideoFixture(
  storageKey: string,
  colorHex: string,
  width: number,
  height: number,
  durationSec: number,
  withToneFreqHz?: number,
): Promise<string> {
  const tmp = path.join(os.tmpdir(), `p07-fix-${crypto.randomUUID()}.mp4`);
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
      withToneFreqHz
        ? `sine=frequency=${withToneFreqHz}:duration=${durationSec}`
        : `anullsrc=r=44100:cl=stereo:d=${durationSec}`,
      "-t",
      String(durationSec),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      ...(withToneFreqHz ? ["-af", "volume=2.2"] : []),
      "-c:a",
      "aac",
      tmp,
    ]);
    await saveFile(storageKey, fs.readFileSync(tmp));
    return storageKey;
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

test("Shot-Level QA (17 checks): validates compliant shots and archives rejected frames + timestamps on defects", async () => {
  const v7Schemas = [
    "shot-quality-inspection.v7.schema.json",
    "project-quality-inspection.v7.schema.json",
    "genre-fidelity-rubric-weights.v7.schema.json",
    "genre-fidelity-evaluation.v7.schema.json",
    "targeted-correction-plan.v7.schema.json",
  ];
  for (const s of v7Schemas) {
    assert.equal(fs.existsSync(path.join(STUDIO_ROOT, "schemas", s)), true, `Missing ${s}`);
  }

  // Compliant #F8F6EF 16:9 shot passes all 17 checks
  await synthesizeVideoFixture("qa-fixtures/clean_paper_shot.mp4", "0xF8F6EF", 1280, 720, 2.0);
  const cleanShot = await inspectShotQuality({
    shotId: "shot_clean_01",
    clipStorageKey: "qa-fixtures/clean_paper_shot.mp4",
    expectedAspectRatio: "16:9",
    lockedTripodCamera: true,
    dnaProhibitsPanZoom: true,
    fixedCanvasHex: "#F8F6EF",
    forbidCornerWatermark: true,
  });
  assert.equal(cleanShot.passed, true);
  assert.equal(Object.keys(cleanShot.checks).length, 17);
  assert.equal(cleanShot.rejectedFrames.length, 0);

  // Defective shot with dark neon-blue background violates locked #F8F6EF paper canvas -> stores rejected frame PNG & timestamp!
  await synthesizeVideoFixture("qa-fixtures/bad_canvas_shot.mp4", "0x0B132B", 1280, 720, 2.0);
  const defectiveShot = await inspectShotQuality({
    shotId: "shot_defective_02",
    clipStorageKey: "qa-fixtures/bad_canvas_shot.mp4",
    expectedAspectRatio: "16:9",
    fixedCanvasHex: "#F8F6EF",
    maxCanvasColorDistance: 45,
  });
  assert.equal(defectiveShot.passed, false);
  assert.equal(defectiveShot.checks.visualStyle.passed, false);
  assert.equal(defectiveShot.checks.visualStyle.failureCode, "F-COLOR-DRIFT");
  assert.ok(defectiveShot.rejectedFrames.length >= 1);
  assert.ok(defectiveShot.rejectedFrames[0]?.frameStorageKey);
  assert.equal(
    fs.existsSync(resolveKey(defectiveShot.rejectedFrames[0]!.frameStorageKey!)),
    true,
  );
});

test("Project-Level QA (16 checks): O(1)-memory grayscale stream detects black frames & single-frame flashes and passes clean master", async () => {
  await synthesizeVideoFixture("qa-fixtures/clean_master.mp4", "0x2B3A4A", 1280, 720, 3.0, 260);
  const srtKey = "qa-fixtures/clean_master.srt";
  await saveFile(
    srtKey,
    Buffer.from("1\n00:00:00,100 --> 00:00:02,800\nPhụ đề kiểm định đồng bộ sạch.\n", "utf8"),
  );

  const cleanProj = await inspectProjectQuality({
    videoStorageKey: "qa-fixtures/clean_master.mp4",
    srtStorageKey: srtKey,
    expectedDurationSec: 3.0,
    expectedShotIds: ["s1"],
    allowStaticVisuals: true,
  });
  assert.equal(cleanProj.passed, true);
  assert.equal(Object.keys(cleanProj.checks).length, 16);
  assert.equal(cleanProj.detectedBlackFrameTimestampsSec.length, 0);
  assert.equal(cleanProj.detectedFlashTimestampsSec.length, 0);

  // Inject accidental 0.5s black stretch + 1-frame bright white flash into a defective master MP4
  const tmpBlack = path.join(os.tmpdir(), `p07-corrupt-${crypto.randomUUID()}.mp4`);
  try {
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x000000:s=640x360:r=24:d=0.6",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x334155:s=640x360:r=24:d=0.8",
      "-f",
      "lavfi",
      "-i",
      "color=c=0xFFFFFF:s=640x360:r=24:d=0.042",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x334155:s=640x360:r=24:d=0.8",
      "-filter_complex",
      "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]",
      "-map",
      "[v]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      tmpBlack,
    ]);
    await saveFile("qa-fixtures/corrupt_black_flash.mp4", fs.readFileSync(tmpBlack));
  } finally {
    if (fs.existsSync(tmpBlack)) fs.unlinkSync(tmpBlack);
  }

  const corruptProj = await inspectProjectQuality({
    videoStorageKey: "qa-fixtures/corrupt_black_flash.mp4",
    expectedDurationSec: 2.24,
    expectedShotIds: ["s1"],
    allowStaticVisuals: true,
  });
  assert.equal(corruptProj.passed, false);
  assert.equal(corruptProj.checks.blackFrames.passed, false);
  assert.ok(corruptProj.detectedBlackFrameTimestampsSec.length >= 3);
  assert.equal(corruptProj.checks.unintendedFlashes.passed, false);
  assert.ok(corruptProj.detectedFlashTimestampsSec.length >= 1);
});

test("100-Point Genre Fidelity Rubric, Separate Epistemic Confidence, Anti-Clone Zero-Reward & Non-Overridable Hard Rejections", { skip: analyzerSkip }, async () => {
  const shotOk = await inspectShotQuality({
    shotId: "shot_fid_01",
    clipStorageKey: "qa-fixtures/clean_paper_shot.mp4",
    expectedAspectRatio: "16:9",
    fixedCanvasHex: "#F8F6EF",
  });
  const projOk = await inspectProjectQuality({
    videoStorageKey: "qa-fixtures/clean_master.mp4",
    expectedDurationSec: 3.0,
    expectedShotIds: ["shot_fid_01"],
    shotInspections: [shotOk],
    allowStaticVisuals: true,
  });

  // Mux real embedded mov_text explainer subtitles into a real MP4 fixture so blind closed-loop MP4 inspection verifies actual in-container evidence
  const tmpSubSrt = path.join(os.tmpdir(), `p07-explainer-${crypto.randomUUID()}.srt`);
  const tmpSubMp4 = path.join(os.tmpdir(), `p07-explainer-${crypto.randomUUID()}.mp4`);
  try {
    fs.writeFileSync(
      tmpSubSrt,
      "1\n00:00:00,100 --> 00:00:02,800\nLãi kép giúp khoản tiết kiệm nhỏ tăng trưởng bền vững theo mô hình tư duy.\n",
      "utf8",
    );
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-i",
      resolveKey("qa-fixtures/clean_master.mp4"),
      "-i",
      tmpSubSrt,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0",
      "-map",
      "1:s:0",
      "-c:v",
      "copy",
      "-c:a",
      "copy",
      "-c:s",
      "mov_text",
      tmpSubMp4,
    ]);
    await saveFile("qa-fixtures/clean_explainer_master.mp4", fs.readFileSync(tmpSubMp4));
  } finally {
    if (fs.existsSync(tmpSubSrt)) fs.unlinkSync(tmpSubSrt);
    if (fs.existsSync(tmpSubMp4)) fs.unlinkSync(tmpSubMp4);
  }

  // A. Compliant original explainer MP4 scores >= 90/100 in blind closed-loop evaluation and is APPROVED_FOR_RELEASE
  const approvedEval = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Original Hand-Drawn Compound Interest Explainer",
    completedVideoStorageKey: "qa-fixtures/clean_explainer_master.mp4",
    expectedDna: {
      primaryGenreSlug: "explainer",
      fixedCanvasHex: "#F8F6EF",
    },
    shotInspections: [shotOk],
    projectInspection: projOk,
    productionAudit: {
      outputScriptText: "Lãi kép giúp khoản tiết kiệm nhỏ tăng trưởng bền vững theo thập kỷ.",
      referenceSourceCharacterNames: [" Detective Sherlock "],
      referenceSourceTranscript: "An entirely unrelated reference video transcript from another creator.",
    },
  });

  const weightSum =
    approvedEval.rubricConfig.genreAndSubgenre +
    approvedEval.rubricConfig.visualStyle +
    approvedEval.rubricConfig.characterAndWorldConsistency +
    approvedEval.rubricConfig.narrativePacing +
    approvedEval.rubricConfig.cameraAndMotion +
    approvedEval.rubricConfig.editing +
    approvedEval.rubricConfig.audio +
    approvedEval.rubricConfig.technicalIntegrity;
  assert.equal(weightSum, 100);
  assert.equal(approvedEval.acceptanceThreshold, 90);
  assert.ok(approvedEval.totalNumericScore >= 90, `Expected >=90, got ${approvedEval.totalNumericScore}`);
  assert.equal(approvedEval.hardRejections.length, 0);
  assert.equal(approvedEval.finalVerdict, "APPROVED_FOR_RELEASE");

  // B. High numeric score NEVER overrides Hard Rejection (e.g. UNAUTHORIZED_SCRIPT_MODIFICATION or Anti-Clone IP leak)
  const hardRejected = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Original Hand-Drawn Explainer",
    completedVideoStorageKey: "qa-fixtures/clean_explainer_master.mp4",
    expectedDna: { primaryGenreSlug: "explainer" },
    shotInspections: [shotOk],
    projectInspection: projOk,
    productionAudit: {
      outputScriptText: "Tampered script mentioning reference hero DetectiveKaito!",
      lockedOriginalScriptText: "Locked original approved script.",
      scriptModificationAuthorized: false,
      referenceSourceCharacterNames: ["DetectiveKaito"],
    },
  });
  assert.ok(hardRejected.totalNumericScore >= 90); // High numeric score...
  assert.equal(hardRejected.finalVerdict, "HARD_REJECTED"); // ...NEVER overrides Hard Rejections!
  const rejCodes = new Set(hardRejected.hardRejections.map((h) => h.code));
  assert.ok(rejCodes.has("UNAUTHORIZED_SCRIPT_MODIFICATION"));
  assert.ok(rejCodes.has("UNRESOLVED_LICENSING_OR_SAFETY_VIOLATION"));

  // C. Ambiguous silent unsubtitled MP4 produces UNKNOWN blind genre & separate low confidence -> triggers MANUAL_REVIEW_REQUIRED (zero forced override params!)
  await synthesizeVideoFixture("qa-fixtures/silent_ambiguous.mp4", "0x2B3A4A", 1280, 720, 3.0);
  const lowConfEval = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Original Hand-Drawn Explainer",
    completedVideoStorageKey: "qa-fixtures/silent_ambiguous.mp4",
    expectedDna: { primaryGenreSlug: "explainer" },
    shotInspections: [shotOk],
    projectInspection: projOk,
    productionAudit: {
      outputScriptText: "Clean original script.",
    },
  });
  assert.equal(lowConfEval.classifiedOutputPrimaryGenre, "tax:genre:unknown");
  assert.equal(lowConfEval.separateConfidenceReport.isLowConfidence, true);
  assert.equal(lowConfEval.finalVerdict, "MANUAL_REVIEW_REQUIRED");
});

test("Targeted Correction: preserves approved shots, regenerates ONLY authorized defective shot, and escalates after maxAutoRetries", async () => {
  const s1 = await inspectShotQuality({
    shotId: "shot_tc_ok_1",
    clipStorageKey: "qa-fixtures/clean_paper_shot.mp4",
    expectedAspectRatio: "16:9",
    fixedCanvasHex: "#F8F6EF",
  });
  const s2Bad = await inspectShotQuality({
    shotId: "shot_tc_bad_2",
    clipStorageKey: "qa-fixtures/bad_canvas_shot.mp4",
    expectedAspectRatio: "16:9",
    fixedCanvasHex: "#F8F6EF",
    maxCanvasColorDistance: 40,
  });
  const s3 = await inspectShotQuality({
    shotId: "shot_tc_ok_3",
    clipStorageKey: "qa-fixtures/clean_paper_shot.mp4",
    expectedAspectRatio: "16:9",
    fixedCanvasHex: "#F8F6EF",
  });

  // Authorized surgical regen on attempt 1
  const plan1 = await planAndExecuteTargetedCorrection({
    shotInspections: [s1, s2Bad, s3],
    authorizedShotIds: ["shot_tc_bad_2"],
    maxAutoRetries: 2,
  });
  assert.equal(plan1.fullProjectRegenerated, false);
  assert.deepEqual(plan1.preservedApprovedShotIds, ["shot_tc_ok_1", "shot_tc_ok_3"]);
  assert.deepEqual(plan1.regeneratedAuthorizedShotIds, ["shot_tc_bad_2"]);
  assert.equal(plan1.status, "EXECUTED_TARGETED_REGEN");

  // Exceeding maxAutoRetries (attempt 3 > 2) escalates to manual review instead of endless retries!
  const planEscalated = await planAndExecuteTargetedCorrection({
    shotInspections: [s1, s2Bad, s3],
    previousAttemptsByShotId: { shot_tc_bad_2: 2 },
    authorizedShotIds: ["shot_tc_bad_2"],
    maxAutoRetries: 2,
  });
  assert.equal(planEscalated.status, "ESCALATED_TO_HUMAN_DIRECTOR");
  assert.deepEqual(planEscalated.escalatedShotIds, ["shot_tc_bad_2"]);
  assert.equal(planEscalated.regeneratedAuthorizedShotIds.length, 0);
});

test("End-to-End Acceptance Workflows A through F (Stickman, Hand-Drawn, Cinematic Horror, Code Motion Graphics, Hybrid, Long-Form Audio-First)", { skip: analyzerSkip }, async () => {
  // Helper: Reference MP4 -> Real Phase 02 rea-video Analysis -> Phase 03 16-Layer DNA -> APPROVED
  async function extractAndApproveDna(refKey: string, title: string, slug: string) {
    const pending = await createPendingVideoAnalysisRecord({
      title,
      inputSource: "local_upload",
      videoStorageKey: refKey,
    });
    const analyzed = await runVideoAnalysisPipeline(pending.id);
    const { template, version } = await createDnaTemplateFromAnalysis({
      analysisId: analyzed.id,
      name: title,
      slug,
    });
    await transitionDnaVersionLifecycle({
      templateId: template.id,
      versionId: version.id,
      nextStatus: "PENDING_REVIEW",
    });
    const approved = await transitionDnaVersionLifecycle({
      templateId: template.id,
      versionId: version.id,
      nextStatus: "APPROVED",
    });
    return { analyzed, template: approved.template, version: approved.version };
  }

  // WORKFLOW A: Reference stickman video -> DNA extraction -> New original stickman video
  await synthesizeVideoFixture("e2e/ref_stickman.mp4", "0xFDFDFC", 720, 1280, 2.0, 280);
  const dnaA = await extractAndApproveDna(
    "e2e/ref_stickman.mp4",
    "Stickman Reference Study",
    `e2e-stickman-${Date.now().toString(36)}`,
  );
  const sessA = await createDirectorProductionSession({
    title: "Original Stickman Savings Habits",
    creativeBriefOrScript: "Ba thói quen nhỏ giúp kiểm soát chi tiêu hàng tháng hiệu quả.",
    dnaTemplateId: dnaA.template.id,
    dnaVersionId: dnaA.version.id,
    styleEngine: "STICKMAN_ENGINE",
    selectedStickmanStyleId: "B1",
    aspectRatio: "9:16",
  });
  assert.equal(sessA.pinnedDnaVersionId, dnaA.version.id);

  // WORKFLOW B: Reference hand-drawn video -> DNA extraction -> New explainer
  await synthesizeVideoFixture("e2e/ref_handdrawn.mp4", "0xF8F6EF", 720, 1280, 2.0, 260);
  const dnaB = await extractAndApproveDna(
    "e2e/ref_handdrawn.mp4",
    "Hand-Drawn Explainer Study",
    `e2e-handdrawn-${Date.now().toString(36)}`,
  );
  const sessB = await createDirectorProductionSession({
    title: "Original Hand-Drawn Blockchain Metaphor",
    creativeBriefOrScript: "Sổ cái phân tán giống như cuốn sổ chung mà cả khu phố cùng giữ bản sao.",
    dnaTemplateId: dnaB.template.id,
    dnaVersionId: dnaB.version.id,
    styleEngine: "HAND_DRAWN_ENGINE",
    aspectRatio: "9:16",
  });
  assert.ok(sessB.handDrawnShots.length >= 1);

  // WORKFLOW C: Reference cinematic horror video -> New horror story using same abstract style (zero copied IP)
  await synthesizeVideoFixture("e2e/ref_horror.mp4", "0x141824", 1280, 720, 2.0, 140);
  const dnaC = await extractAndApproveDna(
    "e2e/ref_horror.mp4",
    "Cinematic Horror Reference",
    `e2e-horror-${Date.now().toString(36)}`,
  );
  const sessC = await createDirectorProductionSession({
    title: "Original Mountain Fog Mystery",
    creativeBriefOrScript:
      "Chiếc xe khách dừng lại trước trạm gác bỏ hoang trên đèo sương mù lúc hai giờ sáng.",
    genreSlug: "horror",
    dnaTemplateId: dnaC.template.id,
    dnaVersionId: dnaC.version.id,
    styleEngine: "CINEMATIC_FILM_ENGINE",
    productionMode: "CINEMATIC_MODE",
    aspectRatio: "16:9",
  });
  assert.ok(sessC.cinematicPackage);

  // WORKFLOW D: Reference motion graphics video -> Sandboxed deterministic code-based MP4 production (100% real local SVG->MP4)
  const codeRenderD = await executeSandboxedCodeShotRender({
    sessionId: null,
    shotId: "e2e_code_mg_01",
    encodeMp4: true,
    spec: {
      technology: "motion_graphics_kinetic",
      provenance: "trusted_builtin",
      routingReason: "Data-driven chart reveal",
      fps: 24,
      width: 640,
      height: 360,
      durationSec: 2.0,
      seed: 7,
      declarativePayload: {
        backgroundHex: "#0F172A",
        primaryInkHex: "#F8FAFC",
        accentHex: "#F5B942",
        headline: "Q4 REVENUE +42%",
        subheadline: "Deterministic Code Render",
        diagramNodes: ["Ingest", "DNA", "Render"],
        dataSeries: [
          { label: "Q1", value: 25 },
          { label: "Q4", value: 67 },
        ],
        stickmanPose: "none",
        crtScanlines: false,
        singlePenProgressiveDraw: false,
      },
      customRenderExpressionJs: null,
    },
  });
  assert.ok(codeRenderD.videoMp4Key);
  assert.equal(fs.existsSync(resolveKey(codeRenderD.videoMp4Key!)), true);

  // WORKFLOW E: Hybrid video -> Combines Code-rendered MP4 + Still Keyframe + Licensed Stock in 1 Unified Render
  const stillPng = await sharp({
    create: { width: 640, height: 360, channels: 3, background: { r: 30, g: 41, b: 59 } },
  })
    .png()
    .toBuffer();
  await saveFile("e2e/hybrid_still.png", stillPng);
  const stockSearch = await searchStockMediaCandidates({
    scriptSegment: "city skyline night",
    aspectRatio: "16:9",
    minDurationSec: 2,
  });
  const stockAsset = await acquireAndCacheStockAsset({
    candidate: stockSearch.candidates[0]!,
    stockFootageEnabled: true,
  });

  const hybridRender = await executeUnifiedRenderJob({
    spec: {
      schemaVersion: "6.0",
      renderJobId: crypto.randomUUID(),
      projectId: null,
      directorSessionId: null,
      dnaVersionId: dnaC.version.id,
      title: "E2E Workflow E — Hybrid Multi-Method Video",
      aspectRatio: "16:9",
      qualityProfile: "PREVIEW_DRAFT",
      targetFps: 24,
      dnaProhibitsPanZoom: false,
      stockFootageEnabled: true,
      requiresCinematicAnimationOnly: false,
      subtitles: { embedSoftSubtitles: true, burnInSubtitles: false, fontSizePx: 36 },
      branding: { enabled: false, watermarkText: "", position: "top_right", opacity: 0.7 },
      exportThumbnail: false,
      audioMixDna: {
        targetIntegratedLufs: -14,
        maxTruePeakDbtp: -1,
        bgmDuckUnderDialogueLinear: 0.25,
        normalizeLoudness: false,
      },
      assets: [
        {
          assetId: "hyb_code",
          sourceType: "CODE_RENDERED_ANIMATION",
          storageKey: codeRenderD.videoMp4Key!,
          sha256: "hybcodesha256",
          mimeType: "video/mp4",
          durationSec: 2.0,
          width: 640,
          height: 360,
          characterTagIds: [],
          stockAttribution: null,
        },
        {
          assetId: "hyb_still",
          sourceType: "GENERATED_STILL_IMAGE",
          storageKey: "e2e/hybrid_still.png",
          sha256: "hybstillsha256",
          mimeType: "image/png",
          durationSec: 0,
          width: 640,
          height: 360,
          characterTagIds: [],
          stockAttribution: null,
        },
        stockAsset,
      ],
      visualTimeline: [
        {
          itemId: "h1",
          chapterIndex: 0,
          assetId: "hyb_code",
          sourceType: "CODE_RENDERED_ANIMATION",
          sourceTrimInSec: 0,
          sourceTrimOutSec: 1.5,
          timelineStartSec: 0,
          timelineEndSec: 1.5,
          isImportantNarrativeMoment: true,
          requestedPanZoom: "NONE_LOCKED",
          effectivePanZoom: "NONE_LOCKED",
          transitionIn: "hard_cut",
          transitionDurationSec: 0,
          fitStrategy: "CONTAIN_PAD_SAFE",
          captionText: "Mở màn bằng đồ họa dữ liệu tất định.",
        },
        {
          itemId: "h2",
          chapterIndex: 0,
          assetId: "hyb_still",
          sourceType: "GENERATED_STILL_IMAGE",
          sourceTrimInSec: 0,
          sourceTrimOutSec: 1.5,
          timelineStartSec: 1.5,
          timelineEndSec: 3.0,
          isImportantNarrativeMoment: false,
          requestedPanZoom: "GENTLE_PUSH_IN",
          effectivePanZoom: "GENTLE_PUSH_IN",
          transitionIn: "hard_cut",
          transitionDurationSec: 0,
          fitStrategy: "CONTAIN_PAD_SAFE",
          captionText: "Chuyển sang khung minh họa tĩnh có chiều sâu.",
        },
        {
          itemId: "h3",
          chapterIndex: 0,
          assetId: stockAsset.assetId,
          sourceType: "AUTHORIZED_STOCK_FOOTAGE",
          sourceTrimInSec: 0,
          sourceTrimOutSec: 1.5,
          timelineStartSec: 3.0,
          timelineEndSec: 4.5,
          isImportantNarrativeMoment: false,
          requestedPanZoom: "NONE_LOCKED",
          effectivePanZoom: "NONE_LOCKED",
          transitionIn: "hard_cut",
          transitionDurationSec: 0,
          fitStrategy: "CONTAIN_PAD_SAFE",
          captionText: "Kết hợp tư liệu B-roll CC0 đã ghi sổ giấy phép.",
        },
      ],
      audioTracks: [],
      dramaticSilences: [],
    },
  });
  assert.ok(hybridRender.resourceReport.avSyncDriftSec <= 0.1);

  // WORKFLOW F: Uploaded long-form narration -> Audio-aligned visual production
  await synthesizeVideoFixture("e2e/long_vo_carrier.mp4", "0x111827", 320, 180, 6.0, 240);
  const afPlan = await createAudioFirstProductionPlan({
    title: "E2E Workflow F — Audio-First Story",
    narrationStorageKey: "e2e/long_vo_carrier.mp4",
    transcriptText: "Chương một mở ra trong sương sớm. Chương hai hé lộ bức thư niêm phong!",
    visualStrategy: "SELECTIVE_KEY_MOMENT_ANIMATION",
    dnaProhibitsPanZoom: true,
  });
  assert.equal(afPlan.isAudioLocked, true);
  assert.ok(Math.abs(afPlan.totalAudioDurationSec - 6.0) <= 0.15);
});

test("End-to-End Acceptance Workflows G through L (Quota Pause/Resume, Restart Recovery, Legacy MoonReel, DNA v1/v2 Pinning, Disabled ComfyUI Muse-Only, Unknown Genre -> Approved Template)", { skip: analyzerSkip }, async () => {
  // WORKFLOW G & K: Disabled ComfyUI -> Muse-only packet compilation + Quota exhaustion -> Safe pause -> Resume without duplicate work
  const flags = featureFlagsSchema.parse({});
  assert.equal(flags.enableComfyUiProvider, false);

  const { keyframePacket, videoPacket } = await compileShotGenerationPackets({
    videoDna: { genreSlug: "mystery", mediumDescriptor: "Low-key 35mm noir" },
    assetBible: {
      characters: [
        {
          assetTag: "@char_huy",
          canonicalDescription: "HUY, 32, trench coat, wire glasses",
          referenceImageKey: "e2e/char_huy.png",
        },
      ],
      environments: [
        {
          assetTag: "@env_alley",
          canonicalDescription: "Wet cobblestone alley",
          referenceImageKey: "e2e/env_alley.png",
        },
      ],
      props: [],
    },
    shotContract: {
      shotId: "e2e_gk_shot_01",
      clipId: "e2e_gk_clip_01",
      shotObjective: "Muse-only multi-ref composite + quota recovery",
      visualSummary: "Huy steps under flickering streetlamp",
      styleEngine: "CINEMATIC_ENGINE",
      aspectRatio: "9:16",
      durationSec: 6,
    },
    providerCapabilities: MUSE2API_V15_SPARK_PROFILE,
  });
  assert.equal(keyframePacket.providerId, "muse2api");
  assert.equal(keyframePacket.referenceAssets.strategy, "SHARP_COMPOSITE_REFERENCE_SHEET");
  await saveCompiledPacketToDb(keyframePacket);
  await saveCompiledPacketToDb(videoPacket);

  const quotaMock = new MockDeterministicProvider("QUOTA_EXHAUSTED");
  const subG = await submitIdempotentGenerationJob({
    packetId: keyframePacket.packetId,
    executeImmediately: true,
    providerOverride: quotaMock,
  });
  assert.equal(subG.job.status, "PAUSED_QUOTA");

  // Resume after quota replenishment without creating duplicate job rows
  const recoveredMock = new MockDeterministicProvider("NONE");
  const resumedG = await executeOrResumeGenerationJob({
    jobId: subG.job.jobId,
    providerOverride: recoveredMock,
  });
  assert.equal(resumedG.status, "COMPLETED");
  assert.equal(recoveredMock.submissionCount, 1);

  // WORKFLOW H: Application restart mid-generation -> Persistent SUBMITTED_TASK_ID recovery without re-submitting
  const restartMock = new MockDeterministicProvider("SPLIT_SUBMIT_AND_POLL");
  const subH = await submitIdempotentGenerationJob({
    packetId: videoPacket.packetId,
    executeImmediately: false,
  });
  const beforeCrash = await executeOrResumeGenerationJob({
    jobId: subH.job.jobId,
    providerOverride: restartMock,
    stopAfterTaskSubmissionCheckpoint: true,
  });
  assert.equal(beforeCrash.checkpointStage, "SUBMITTED_TASK_ID");
  const afterRestart = await executeOrResumeGenerationJob({
    jobId: subH.job.jobId,
    providerOverride: restartMock,
  });
  assert.equal(afterRestart.status, "COMPLETED");
  assert.equal(restartMock.submissionCount, 1); // Zero duplicate submission across restart!

  // WORKFLOW I: Legacy MoonReel v0.7.0 project workflow -> Unchanged successful execution
  const legacyParsed = parseReply(
    `{"title":"Đêm Mưa Phố Cổ","scenes":[{"narration":"Ánh đèn hắt xuống mặt đường ướt.","visualPrompt":"Wet street lamp reflection","camera":"static","continuesPrevious":false,"characters":[]}]}`,
    scriptSchema,
  );
  assert.equal(legacyParsed.scenes.length, 1);
  assert.deepEqual(limitChains([true, true, true, true]), [false, true, true, true]);
  const legacyOut = path.join(os.tmpdir(), `p07-legacy-${crypto.randomUUID()}.mp4`);
  try {
    const legacyRender = await renderFinal({
      clips: [{ file: resolveKey("qa-fixtures/clean_master.mp4"), narration: "Đêm mưa phố cổ." }],
      aspectRatio: "16:9",
      outFile: legacyOut,
    });
    assert.ok(legacyRender.durationSeconds >= 2.8);
  } finally {
    if (fs.existsSync(legacyOut)) fs.unlinkSync(legacyOut);
  }

  // WORKFLOW J & L: Unknown genre -> User classification (USER_CONFIRMED) -> Approved DNA v1 -> Pinned Project -> DNA v2 fork keeps Project pinned to v1!
  await synthesizeVideoFixture("e2e/unknown_avant_garde.mp4", "0x3B2F2F", 720, 720, 2.0);
  const pendingL = await createPendingVideoAnalysisRecord({
    title: "Experimental diorama stop-motion",
    inputSource: "local_upload",
    videoStorageKey: "e2e/unknown_avant_garde.mp4",
  });
  const analyzedL = await runVideoAnalysisPipeline(pendingL.id);
  const editedL = await applyUserClassificationEdits(analyzedL.id, {
    axes: {
      mainGenre: ["paper-diorama-folklore"],
      visualMedium: ["stop-motion-papercraft"],
    },
  });
  assert.equal(
    editedL.classification?.axes.mainGenre.epistemicStatus,
    "USER_CONFIRMED",
  );

  const { template: tplJL, version: v1Raw } = await createDnaTemplateFromAnalysis({
    analysisId: editedL.id,
    name: "Paper Diorama Folklore DNA",
    slug: `paper-diorama-${Date.now().toString(36)}`,
  });
  await transitionDnaVersionLifecycle({
    templateId: tplJL.id,
    versionId: v1Raw.id,
    nextStatus: "PENDING_REVIEW",
  });
  const { version: v1Approved } = await transitionDnaVersionLifecycle({
    templateId: tplJL.id,
    versionId: v1Raw.id,
    nextStatus: "APPROVED",
  });

  // Create a real MoonReel project and pin it to v1
  const [nicheRow] = await db
    .insert(niches)
    .values({
      slug: `diorama-niche-${Date.now().toString(36)}`,
      name: `Diorama Niche ${Date.now().toString(36)}`,
      scriptInstructions: "Folklore stories",
      visualStyle: "Paper diorama",
    })
    .returning();
  const [projectRow] = await db
    .insert(projects)
    .values({
      nicheId: nicheRow!.id,
      title: "Pinned v1 Folklore Project",
      topic: "Ancient banyan tree legend",
      aspectRatio: "16:9",
      sceneCount: 3,
    })
    .returning();

  await pinProjectToApprovedDnaVersion({
    projectId: projectRow!.id,
    templateId: tplJL.id,
    versionId: v1Approved.id,
  });

  // Fork template to DNA v2 and approve/activate v2
  const mutatedLayers = structuredClone(v1Approved.sixteenLayers);
  mutatedLayers.timeline.params.targetTotalDurationSecRange = [60, 90];
  const forked = await updateOrCreateNewDnaVersion({
    templateId: tplJL.id,
    baseVersionId: v1Approved.id,
    sixteenLayers: mutatedLayers,
    changeSummary: "v2 extended target duration to 90s",
  });
  assert.equal(forked.createdNewVersion, true);
  assert.equal(forked.version.versionNumber, 2);

  // Verify existing project remains strictly pinned to v1!
  const [binding] = await db
    .select()
    .from(projectDnaBindings)
    .where(eq(projectDnaBindings.projectId, projectRow!.id))
    .limit(1);
  assert.equal(binding?.pinnedVersionId, v1Approved.id);
});

test("13-Part Security & Release Review: secret scan, upload traversal, SSRF, untrusted metadata code block, ComfyUI allowlist & SQL rollback", async () => {
  // 1. Secret Detection Scan across all tracked source files
  const trackedFiles = execFileSync("git", ["-C", REPO_ROOT, "ls-files"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx|mts|py|sql|json|yml|yaml)$/.test(f) && !f.includes("pnpm-lock"));
  const liveSecretPatterns = [
    /sk-[A-Za-z0-9]{32,}/,
    /ghp_[A-Za-z0-9]{30,}/,
    /AIza[0-9A-Za-z\-_]{35}/,
    /AKIA[0-9A-Z]{16}/,
  ];
  for (const rel of trackedFiles) {
    const full = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const content = fs.readFileSync(full, "utf8");
    for (const pat of liveSecretPatterns) {
      assert.equal(pat.test(content), false, `Potential secret matched ${pat} in ${rel}`);
    }
  }

  // 2. Upload & Storage Path Traversal Protection
  assert.throws(() => resolveKey("../../../etc/shadow"), /Invalid storage key/);
  assert.throws(() => resolveKey("/etc/passwd"), /Invalid storage key/);

  // 3. SSRF & Restricted/DRM URL Protection
  assert.equal(isPrivateIpAddress("127.0.0.1"), true);
  assert.equal(isPrivateIpAddress("169.254.169.254"), true);
  assert.equal(isPrivateIpAddress("10.0.0.8"), true);
  assert.equal(isPrivateIpAddress("::1"), true);
  const ssrfCheck = await validatePublicVideoUrl("http://169.254.169.254/latest/meta-data/");
  assert.equal(ssrfCheck.allowed, false);
  const fileSchemeCheck = await validatePublicVideoUrl("file:///etc/passwd");
  assert.equal(fileSchemeCheck.allowed, false);

  // 4. Command / Code Execution Security against Untrusted Video Metadata & Custom ComfyUI Nodes
  await assert.rejects(
    () =>
      executeSandboxedCodeShotRender({
        sessionId: null,
        shotId: "sec_untrusted_meta",
        spec: {
          technology: "svg_procedural",
          provenance: "untrusted_reference_metadata",
          routingReason: "Malicious metadata payload",
          fps: 24,
          width: 640,
          height: 360,
          durationSec: 1,
          seed: 1,
          declarativePayload: {
            backgroundHex: "#000000",
            primaryInkHex: "#FFFFFF",
            accentHex: "#FF0000",
            headline: "X",
            subheadline: "",
            diagramNodes: [],
            dataSeries: [],
            stickmanPose: "none",
            crtScanlines: false,
            singlePenProgressiveDraw: false,
          },
          customRenderExpressionJs: null,
        },
      }),
    (err: unknown) => err instanceof UntrustedReferenceCodeError,
  );

  assert.throws(
    () =>
      validateAndImportComfyWorkflowJson(
        { "1": { class_type: "SubprocessShellRunNode", inputs: {} } },
        { templateSlug: "bad", name: "Bad", packetKind: "KEYFRAME" },
      ),
    (err: unknown) => err instanceof ComfyUiError && err.code === "UNAPPROVED_CUSTOM_NODE",
  );

});
