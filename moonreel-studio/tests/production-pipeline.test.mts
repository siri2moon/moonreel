import { analyzerSkip } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import sharp from "sharp";

import { db } from "../src/db/index";
import { niches, projects, scenes } from "../src/db/schema";
import { generationJobs } from "../src/db/schema-generation";
import {
  canonicalProductionLifecycles,
  dnaExecutionTraces,
} from "../src/db/schema-orchestration";
import {
  generateOrExpandScriptWithLlm,
  partitionIntoResumableSegments,
} from "../src/lib/director/narrative-script-engine";
import {
  approveDirectorProductionAndSync,
  createDirectorProductionSession,
} from "../src/lib/director/workflow-orchestrator";
import { MUSE2API_V15_SPARK_PROFILE } from "../src/lib/generation/capability-registry";
import {
  compileShotGenerationPackets,
  saveCompiledPacketToDb,
} from "../src/lib/generation/prompt-compiler";
import {
  executeOrResumeGenerationJob,
  submitIdempotentGenerationJob,
} from "../src/lib/generation/reliability-engine";
import {
  advanceCanonicalProductionLifecycle,
  getCanonicalLifecycleById,
  startCanonicalProductionLifecycle,
  verifyProductionMp4Integrity,
} from "../src/lib/orchestration/canonical-pipeline";
import {
  generateScript,
  produceScene,
  renderProject,
} from "../src/lib/pipeline/jobs";
import {
  controlBatchCampaign,
  createBatchCampaign,
  parseBatchManifestInput,
} from "../src/lib/postproduction/batch-engine";
import { setRuntimeGenerationProviderOverride } from "../src/lib/providers/index";
import { MockDeterministicProvider } from "../src/lib/providers/mock-provider";
import { createDedicatedBoss, resetGlobalBossForRestart } from "../src/lib/queue";
import { resolveKey, saveFile } from "../src/lib/storage";
import {
  createDnaTemplate,
  transitionDnaVersionLifecycle,
  updateOrCreateNewDnaVersion,
} from "../src/lib/video-dna/crud";
import { buildStarterSixteenLayerDna } from "../src/lib/video-dna/defaults";
import { compileShotPacketsFromApprovedDnaWithTrace } from "../src/lib/video-dna/dna-execution-binder";
import {
  executeDnaProductionReuse,
  generateStoryboardFromDna,
  generateStoryboardFromDnaWithLlm,
} from "../src/lib/video-dna/production-reuse";
import {
  registerAllWorkerHandlers,
  runWorkerStartupRecovery,
} from "../src/worker/handlers";

process.env.MUSE2API_KEY ??= "phase08-offline-test-key";
process.env.STORAGE_DIR = "/tmp/moonreel-phase08-test-storage";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

test.after(async () => {
  setRuntimeGenerationProviderOverride(null);
  await resetGlobalBossForRestart();
  await pool.end();
});

async function createTestNiche(slugPrefix: string, language = "Vietnamese") {
  const [niche] = await db
    .insert(niches)
    .values({
      slug: `${slugPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `Phase 08 Niche (${slugPrefix})`,
      scriptInstructions: "Kể chuyện mạch lạc, giàu hình ảnh.",
      visualStyle: "2D illustration",
      sceneCount: 2,
      sceneSeconds: 4,
      language,
      defaultAspectRatio: "9:16",
    })
    .returning();
  return niche!;
}

test("Preview generation never marks a real production project done or stores preview as final output", async () => {
  const niche = await createTestNiche("p08-preview-guard");
  const createdDna = await createDnaTemplate({
    slug: `p08-preview-dna-${Date.now().toString(36)}`,
    name: "P08 Preview Guard DNA",
    genreSlug: "education",
    sixteenLayers: buildStarterSixteenLayerDna({ mainGenreSlug: "education", aspectRatio: "9:16" }),
  });
  await transitionDnaVersionLifecycle({
    templateId: createdDna.template.id,
    versionId: createdDna.version.id,
    nextStatus: "APPROVED",
  });

  // 1a. executeDnaProductionReuse with renderPreviewVideo=true & createMoonReelProject=true
  const reuseRes = await executeDnaProductionReuse({
    templateId: createdDna.template.id,
    versionId: createdDna.version.id,
    nicheId: niche.id,
    ideaOrScript: "Ba nguyên tắc quản lý thời gian buổi sáng hiệu quả.",
    requestedSceneCount: 3,
    createMoonReelProject: true,
    renderPreviewVideo: true,
  });

  assert.equal(reuseRes.run.artifactClassification, "PREVIEW_ANIMATIC");
  assert.equal(reuseRes.run.previewStatus, "PREVIEW_READY");
  assert.ok(reuseRes.run.previewVideoKey?.endsWith("preview_animatic.mp4"));
  assert.equal(reuseRes.run.finalProductionVideoKey, null);
  assert.equal(reuseRes.run.outputVideoKey, null);
  assert.equal(reuseRes.run.productionStatus, "SCRIPT_READY");
  assert.notEqual(reuseRes.run.status, "completed");

  const [projFromDna] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, reuseRes.run.projectId!));
  assert.ok(projFromDna);
  assert.equal(
    projFromDna.status,
    "script_ready",
    "MoonReel project MUST remain script_ready (never done) when scenes are pending",
  );
  assert.equal(projFromDna.finalVideoPath, null);

  const pendingScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, projFromDna.id));
  assert.equal(pendingScenes.length, 3);
  assert.ok(pendingScenes.every((s) => s.status === "pending"));

  // 1b. approveDirectorProductionAndSync with renderMasterPreviewMp4=true & syncToMoonReelProject=true
  const dirSession = await createDirectorProductionSession({
    title: "P08 Director Preview Guard",
    creativeBriefOrScript: "Một câu chuyện ngắn về chiếc đồng hồ cổ trên tháp chuông.",
    nicheId: niche.id,
    dnaTemplateId: createdDna.template.id,
    dnaVersionId: createdDna.version.id,
    aspectRatio: "9:16",
    language: "vi",
  });
  const approvedDir = await approveDirectorProductionAndSync({
    sessionId: dirSession.id,
    stageToApprove: "ALL_GATES",
    renderMasterPreviewMp4: true,
    syncToMoonReelProject: true,
  });
  assert.ok(approvedDir.masterPreviewVideoKey?.includes("master-preview.mp4"));
  const [projFromDirector] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, approvedDir.projectId!));
  assert.equal(projFromDirector?.status, "script_ready");
  assert.equal(projFromDirector?.finalVideoPath, null);
});

test("A 20-line locked script retains all 20 lines verbatim without truncation or rewrite", async () => {
  const twentyLines = Array.from(
    { length: 20 },
    (_, i) =>
      `Dòng khóa ${String(i + 1).padStart(2, "0")}: Ngọn đèn dầu leo lét bên hiên nhà cổ giữa đêm sương lạnh thứ ${i + 1}.`,
  );
  const locked20Text = twentyLines.join("\n");

  const dnaCreated = await createDnaTemplate({
    slug: `p08-locked20-${Date.now().toString(36)}`,
    name: "P08 Locked 20 DNA",
    genreSlug: "horror",
    sixteenLayers: buildStarterSixteenLayerDna({ mainGenreSlug: "horror", aspectRatio: "16:9" }),
  });
  const approvedDna = await transitionDnaVersionLifecycle({
    templateId: dnaCreated.template.id,
    versionId: dnaCreated.version.id,
    nextStatus: "APPROVED",
  });

  // Check generateStoryboardFromDna
  const sb = generateStoryboardFromDna({
    ideaOrScript: locked20Text,
    dna: approvedDna.version.sixteenLayers,
    isScriptLocked: true,
    language: "vi",
  });
  assert.equal(sb.length, 20, "Must retain all 20 lines (12-scene cap removed)");
  assert.deepEqual(
    sb.map((b) => b.narration),
    twentyLines,
  );

  // Check Director Session & Canonical Lifecycle planning
  const lc = await startCanonicalProductionLifecycle({
    title: "20-Line Locked Vietnamese Horror",
    ideaOrScript: locked20Text,
    isScriptLocked: true,
    language: "vi",
    genreSlug: "horror",
    aspectRatio: "16:9",
    dnaTemplateId: approvedDna.template.id,
    dnaVersionId: approvedDna.version.id,
    autoApproveProduction: false,
    enqueueDurableWorker: false,
  });

  assert.equal(lc.totalSourceLines, 20);
  assert.equal(lc.checkpointPayload.shots.length, 20);
  assert.deepEqual(
    lc.checkpointPayload.shots.map((s) => s.narrationLine),
    twentyLines,
  );

  const dbScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, lc.projectId!));
  assert.equal(dbScenes.length, 20);
});

test("A 100-line locked script is segmented without loss + Vietnamese horror never emits English explainer boilerplate", async () => {
  const hundredLines = Array.from(
    { length: 100 },
    (_, i) =>
      `Câu truyện khóa số ${String(i + 1).padStart(3, "0")}: Tiếng chuông đồng vọng qua thung lũng mù sương lúc canh ba (mốc #${i + 1}).`,
  );
  const locked100Text = hundredLines.join("\n");

  const dnaCreated = await createDnaTemplate({
    slug: `p08-locked100-${Date.now().toString(36)}`,
    name: "P08 Locked 100 DNA",
    genreSlug: "horror",
    sixteenLayers: buildStarterSixteenLayerDna({ mainGenreSlug: "horror", aspectRatio: "16:9" }),
  });
  const approved = await transitionDnaVersionLifecycle({
    templateId: dnaCreated.template.id,
    versionId: dnaCreated.version.id,
    nextStatus: "APPROVED",
  });

  const { storyboard, segments } = await generateStoryboardFromDnaWithLlm({
    ideaOrScript: locked100Text,
    dna: approved.version.sixteenLayers,
    isScriptLocked: true,
    language: "vi",
    maxShotsPerSegment: 10,
  });

  assert.equal(storyboard.length, 100);
  assert.equal(segments.length, 10);
  for (let segIdx = 0; segIdx < 10; segIdx++) {
    assert.equal(segments[segIdx]!.items.length, 10);
    assert.equal(segments[segIdx]!.startItemIndex, segIdx * 10);
    assert.equal(segments[segIdx]!.endItemIndex, segIdx * 10 + 9);
  }

  const reconstructed = segments.flatMap((s) => s.items.map((it) => it.narration));
  assert.equal(reconstructed.length, 100);
  assert.deepEqual(reconstructed, hundredLines, "100-line locked script must suffer ZERO line loss across segments");

  // Verify unlocked 1-liner Vietnamese horror expansion (both offline genre grammar & configured LLM adapter)
  const horrorOffline = await generateOrExpandScriptWithLlm({
    rawText: "Chiếc gương đồng phủ vải điều trong căn buồng khóa trái cuối dãy nhà cổ",
    inputLevel: "L1_ONE_LINER",
    isScriptLocked: false,
    language: "vi",
    genreSlug: "horror",
    targetBeatCount: 4,
  });
  assert.equal(horrorOffline.language, "vi");
  assert.equal(horrorOffline.genreFamily, "horror_folklore");
  assert.equal(horrorOffline.lines.length, 4);
  for (const line of horrorOffline.lines) {
    assert.doesNotMatch(line, /Key turning insight|Actionable takeaway|Step \d+ unpacking|However, most observers/i);
  }

  const mockLlmProvider = new MockDeterministicProvider("NONE");
  const horrorViaLlm = await generateOrExpandScriptWithLlm({
    rawText: "Tiếng gõ cửa lúc ba giờ sáng ngoài trạm gác đèo sương",
    inputLevel: "L1_ONE_LINER",
    isScriptLocked: false,
    language: "vi",
    genreSlug: "horror",
    targetBeatCount: 4,
    llmAdapter: (p) => mockLlmProvider.chat(p),
  });
  assert.equal(horrorViaLlm.generationSource, "CONFIGURED_LLM");
  assert.equal(horrorViaLlm.lines.length, 4);

  // Also sanity-check generic helper partitionIntoResumableSegments on uneven counts (e.g. 100 items by 15 -> 7 segments)
  const unevenSegs = partitionIntoResumableSegments(hundredLines, 15);
  assert.equal(unevenSegs.length, 7);
  assert.equal(unevenSegs.flatMap((s) => s.items).length, 100);
});

test("Every approved DNA rule reaches the relevant provider packet or generates an explicit unsupported-capability warning", async () => {
  // Prepare 2 real character reference images on disk to trigger single-slot composite adaptation + warning on muse2api
  const refPng = await sharp({
    create: { width: 512, height: 512, channels: 3, background: { r: 248, g: 246, b: 239 } },
  })
    .png()
    .toBuffer();
  await saveFile("p08/char_a.png", refPng);
  await saveFile("p08/char_b.png", refPng);

  const tplCreated = await createDnaTemplate({
    slug: `p08-dna-trace-${Date.now().toString(36)}`,
    name: "P08 Full Rule Trace DNA",
    genreSlug: "education",
    sixteenLayers: buildStarterSixteenLayerDna({ mainGenreSlug: "education", aspectRatio: "9:16" }),
  });
  const layers = structuredClone(tplCreated.version.sixteenLayers);
  layers.visual.params.fixedCanvasHex = "#F8F6EF";
  layers.camera.params.lockedTripodOnly = true;
  layers.camera.params.allowedCameraMoves = ["static"];
  layers.motion.params.i2vPromptSubtractionEnabled = true;
  layers.visual.prohibitedCharacteristics.push("neon cyberpunk grid");
  layers.editing.requiredRules.push({
    ruleId: "custom-last-frame-lock",
    parameter: "editing.lastFrameImage",
    operator: "eq",
    value: true,
    statement: "Lock exact outgoing --last-frame-image boundary",
  });
  layers.generation.requiredRules.push({
    ruleId: "custom-prng-seed",
    parameter: "generation.seed",
    operator: "eq",
    value: 42,
    statement: "Pin deterministic PRNG seed=42",
  });

  const updated = await updateOrCreateNewDnaVersion({
    templateId: tplCreated.template.id,
    baseVersionId: tplCreated.version.id,
    sixteenLayers: layers,
    changeSummary: "Add explicit canvas, tripod, last-frame, and seed rules for P0-03 trace verification",
  });
  const approved = await transitionDnaVersionLifecycle({
    templateId: tplCreated.template.id,
    versionId: updated.version.id,
    nextStatus: "APPROVED",
  });

  const trace = await compileShotPacketsFromApprovedDnaWithTrace({
    dna: approved.version.sixteenLayers,
    pinnedDnaVersionId: approved.version.id,
    dnaTemplateId: approved.template.id,
    providerCapabilities: MUSE2API_V15_SPARK_PROFILE,
    assetBible: {
      characters: [
        {
          assetTag: "@char_lan",
          canonicalDescription: "LAN, 26, linen shirt, round glasses",
          referenceImageKey: "p08/char_a.png",
        },
        {
          assetTag: "@char_minh",
          canonicalDescription: "MINH, 29, navy cardigan",
          referenceImageKey: "p08/char_b.png",
        },
      ],
      environments: [],
      props: [],
    },
    shot: {
      shotId: "p08_traced_shot_01",
      clipId: "p08_traced_clip_01",
      shotIndex: 0,
      narrationLine: "Ba bước kiểm soát dòng tiền cá nhân rõ ràng trên giấy ấm.",
      visualSummary: "Lan and Minh point at three hand-drawn jars",
      requestedCameraMove: "orbit_360", // Must be overridden to 'static' by DNA lockedTripodOnly!
      requiresLastFrameLock: true,
      requiresDeterministicSeed: true,
    },
    persistToDb: true,
  });

  // 100% Rule Accounting Check
  assert.equal(trace.unaccountedRulesCount, 0);
  assert.equal(trace.appliedRulesCount + trace.unsupportedWarningsCount, trace.totalRulesEvaluated);
  assert.ok(trace.totalRulesEvaluated >= 18, `Expected >=18 rules traced across 16 layers, got ${trace.totalRulesEvaluated}`);
  assert.ok(trace.unsupportedWarningsCount >= 3, "Expected explicit warnings for multi-ref slots, lastFrame, and seed on muse2api");

  // Verify applied rules reached actual compiled provider packets
  assert.match(trace.keyframePacket.normalizedPrompt, /#F8F6EF/i);
  assert.match(trace.keyframePacket.negativeConstraints.compiledNegativeString, /neon cyberpunk grid/i);
  assert.equal(trace.videoPacket.camera.movement, "static", "DNA lockedTripodOnly must override orbit_360 to static");
  assert.equal(trace.keyframePacket.referenceAssets.strategy, "SHARP_COMPOSITE_REFERENCE_SHEET");
  assert.ok(
    trace.videoPacket.capabilityWarnings.some((w) => /last-frame|lastFrame/i.test(w.explanation)),
  );
  assert.ok(
    trace.keyframePacket.capabilityWarnings.some((w) => /seed/i.test(w.explanation)),
  );

  // Verify persisted trace row in PostgreSQL
  const [dbTrace] = await db
    .select()
    .from(dnaExecutionTraces)
    .where(eq(dnaExecutionTraces.id, trace.traceId));
  assert.ok(dbTrace);
  assert.equal(dbTrace.unaccountedRulesCount, 0);
  assert.equal(dbTrace.appliedRulesCount + dbTrace.unsupportedWarningsCount, dbTrace.totalRulesEvaluated);
});

test("A queued generation job is actually consumed by a real pg-boss worker", async () => {
  const mockProv = new MockDeterministicProvider("NONE");
  const { keyframePacket } = await compileShotGenerationPackets({
    videoDna: {
      genreSlug: "education",
      mediumDescriptor: "Clean 2D hand-drawn illustration",
      fixedCanvasHex: "#F8F6EF",
    },
    assetBible: { characters: [], environments: [], props: [] },
    shotContract: {
      shotId: `p08_worker_q_${Date.now().toString(36)}`,
      clipId: "p08_worker_clip",
      shotObjective: "Verify real pg-boss worker consumes QUEUED generation job",
      visualSummary: "Hand-drawn notebook on #F8F6EF paper",
      styleEngine: "HAND_DRAWN_ENGINE",
      aspectRatio: "9:16",
      durationSec: 4,
    },
    providerCapabilities: MUSE2API_V15_SPARK_PROFILE,
  });
  await saveCompiledPacketToDb(keyframePacket);

  const boss = await createDedicatedBoss();
  try {
    await registerAllWorkerHandlers(boss, {
      museConcurrency: 1,
      providerOverride: mockProv,
    });

    // Submit with executeImmediately: false & enqueueToWorker: true -> starts as QUEUED in DB!
    const submitted = await submitIdempotentGenerationJob({
      packetId: keyframePacket.packetId,
      executeImmediately: false,
      enqueueToWorker: true,
    });
    assert.equal(submitted.job.status, "QUEUED");

    // Wait for real pg-boss worker to pick up and complete the QUEUED job
    let completedOutputKey: string | null = null;
    for (let tick = 0; tick < 60; tick++) {
      const [row] = await db
        .select()
        .from(generationJobs)
        .where(eq(generationJobs.id, submitted.job.jobId));
      if (row?.status === "COMPLETED") {
        completedOutputKey = row.outputArtifactKey;
        break;
      }
      await sleep(150);
    }

    assert.ok(completedOutputKey, "Queued generation job must be consumed and completed by pg-boss worker");
    assert.equal(fs.existsSync(resolveKey(completedOutputKey!)), true);
  } finally {
    await boss.stop({ graceful: true });
  }
});

test("Worker restart resumes outstanding production jobs from checkpoints without duplicate work", { skip: analyzerSkip }, async () => {
  const restartMock = new MockDeterministicProvider("NONE");

  // 1. Create a 3-shot Canonical Production Lifecycle split into 2 segments (maxShotsPerSegment = 2)
  const lcStarted = await startCanonicalProductionLifecycle({
    title: "P08 Worker Crash & Restart Recovery Project",
    ideaOrScript: [
      "Cảnh 1: Mở màn trong con hẻm nhỏ dưới ánh đèn vàng.",
      "Cảnh 2: Nhân vật mở phong bì niêm phong bên bàn gỗ.",
      "Cảnh 3: Tấm bản đồ cũ hé lộ điểm hẹn cuối cùng.",
    ].join("\n"),
    isScriptLocked: true,
    language: "vi",
    genreSlug: "mystery",
    aspectRatio: "16:9",
    maxShotsPerSegment: 2,
    autoApproveProduction: true,
    enqueueDurableWorker: false,
    executeSynchronously: false,
  });
  assert.equal(lcStarted.segmentCount, 2);

  // Simulate Worker #1 completing Segment 0 (shots 0 & 1 = 2 keyframes + 2 videos = 4 provider calls) and crashing before Segment 1!
  const beforeCrash = await advanceCanonicalProductionLifecycle(lcStarted.id, {
    providerOverride: restartMock,
    stopAfterFirstSegmentCompleted: true,
  });
  assert.equal(beforeCrash.completedSegments, 1);
  assert.notEqual(beforeCrash.productionState, "COMPLETED");
  const submissionsBeforeCrash = restartMock.submissionCount;
  assert.equal(submissionsBeforeCrash, 4, "Segment 0 submitted 2 keyframes + 2 videos before worker stop");

  // Also create an interrupted standalone generation job at SUBMITTED_TASK_ID checkpoint
  const splitMock = new MockDeterministicProvider("SPLIT_SUBMIT_AND_POLL");
  const { keyframePacket } = await compileShotGenerationPackets({
    videoDna: { genreSlug: "mystery", mediumDescriptor: "Noir frame" },
    assetBible: { characters: [], environments: [], props: [] },
    shotContract: {
      shotId: `p08_restart_standalone_${Date.now().toString(36)}`,
      clipId: "p08_restart_clip",
      shotObjective: "Standalone checkpoint recovery",
      visualSummary: "Lantern on desk",
      styleEngine: "CINEMATIC_ENGINE",
      aspectRatio: "16:9",
      durationSec: 4,
    },
  });
  await saveCompiledPacketToDb(keyframePacket);
  const standaloneSub = await submitIdempotentGenerationJob({
    packetId: keyframePacket.packetId,
    executeImmediately: false,
  });
  const interruptedJob = await executeOrResumeGenerationJob({
    jobId: standaloneSub.job.jobId,
    providerOverride: splitMock,
    stopAfterTaskSubmissionCheckpoint: true,
  });
  assert.equal(interruptedJob.checkpointStage, "SUBMITTED_TASK_ID");
  assert.equal(splitMock.submissionCount, 1);

  // Resume standalone SUBMITTED_TASK_ID job via shared splitMock -> polls existing task without re-submitting!
  const resumedStandalone = await executeOrResumeGenerationJob({
    jobId: standaloneSub.job.jobId,
    providerOverride: splitMock,
  });
  assert.equal(resumedStandalone.status, "COMPLETED");
  assert.equal(splitMock.submissionCount, 1, "Zero duplicate submission after restart!");

  // 2. Start fresh Worker #2 (`PgBoss`), register handlers, and run `runWorkerStartupRecovery()`!
  const worker2Boss = await createDedicatedBoss();
  try {
    await registerAllWorkerHandlers(worker2Boss, {
      museConcurrency: 1,
      providerOverride: restartMock,
    });
    const recoveryReport = await runWorkerStartupRecovery();
    assert.ok(
      recoveryReport.recoveredLifecycleIds.includes(lcStarted.id),
      "Startup recovery must detect and re-enqueue the interrupted canonical lifecycle",
    );

    // Wait for worker #2 to finish segment 1, the unified render and Hard QC.
    let finishedLc = await getCanonicalLifecycleById(lcStarted.id);
    for (let tick = 0; tick < 300; tick++) {
      finishedLc = await getCanonicalLifecycleById(lcStarted.id);
      if (
        finishedLc.productionState === "COMPLETED" ||
        finishedLc.productionState === "FAILED" ||
        finishedLc.productionState === "QC_REJECTED"
      ) {
        break;
      }
      await sleep(200);
    }

    // Mock footage never passes the release gate, so after rendering and Hard QC the run ends
    // QC_REJECTED. What matters here is that worker #2 resumed instead of starting over.
    assert.equal(finishedLc.productionState, "QC_REJECTED", `Expected QC_REJECTED, got ${finishedLc.productionState} (${finishedLc.lastError})`);
    assert.equal(finishedLc.completedSegments, 2);
    // Segment 1 had only 1 remaining shot (1 keyframe + 1 video = +2 submissions -> 6 total, NOT 6+4=10!)
    assert.equal(
      restartMock.submissionCount,
      6,
      "Worker #2 must resume from Segment 1 without re-generating Segment 0's 4 completed artifacts",
    );

    assert.ok(finishedLc.renderJobId, "The resumed run must reach the unified render");
    assert.ok(finishedLc.qaEvaluationId, "The resumed run must reach Hard QC");

    const [finalProj] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, finishedLc.projectId!));
    assert.equal(finalProj?.status, "failed");
    assert.equal(finalProj?.finalVideoPath, null);
  } finally {
    await worker2Boss.stop({ graceful: true });
  }
});

test("A batch of three projects runs three independent production lifecycles, renders and Hard QC evaluations", { skip: analyzerSkip }, async () => {
  const batchMock = new MockDeterministicProvider("NONE");
  const items = parseBatchManifestInput(
    "JSON",
    JSON.stringify([
      {
        title: "Batch Project 1 — Stickman Finance",
        scriptText: "Thói quen phân bổ thu nhập ngay ngày đầu tháng.\nGiữ quỹ dự phòng tách biệt hoàn toàn.",
        aspectRatio: "9:16",
        priority: 90,
      },
      {
        title: "Batch Project 2 — Mystery Story",
        scriptText: "Chuyến tàu đêm dừng lại ở sân ga vắng.\nChiếc vali da nằm yên dưới ánh đèn vàng.",
        aspectRatio: "16:9",
        priority: 70,
      },
      {
        title: "Batch Project 3 — Productivity Habit",
        scriptText: "Hai mươi phút tập trung sâu mỗi sáng.\nTắt toàn bộ thông báo trước khi mở máy.",
        aspectRatio: "9:16",
        priority: 50,
      },
    ]),
  );
  assert.equal(items.length, 3);

  const campaign = await createBatchCampaign({
    name: "P08 Three-Project Real Production Batch",
    sourceMode: "JSON_IMPORT",
    items,
  });

  await controlBatchCampaign({ batchId: campaign.batchId, action: "START_OR_RESUME" });
  const completedBatch = await controlBatchCampaign({
    batchId: campaign.batchId,
    action: "STEP_EXECUTE_NEXT",
    maxStepItems: 3,
    providerOverride: batchMock,
  });

  // Mock footage is never released, so every item ends QC_REJECTED after its own render and
  // Hard QC, and the campaign pauses for review.
  assert.equal(completedBatch.status, "PAUSED");
  assert.equal(completedBatch.progress.failed, 3);

  const projectIds = new Set<string>();
  const lifecycleIds = new Set<string>();
  const qaIds = new Set<string>();
  const renderIds = new Set<string>();

  for (const item of completedBatch.items) {
    assert.equal(item.status, "QC_REJECTED");
    assert.ok(item.linkedProjectId);
    assert.ok(item.linkedLifecycleId);
    assert.ok(item.renderJobId);
    assert.ok(item.qaEvaluationId);
    assert.equal(item.outputArtifactKey, null);

    for (const requiredState of ["QUEUED", "PLANNING", "PLAN_READY", "GENERATING", "RENDERING", "QC_PENDING", "QC_REJECTED"]) {
      assert.ok(
        item.stateHistory.includes(requiredState),
        `Batch item missing required lifecycle state '${requiredState}' in ${item.stateHistory.join("->")}`,
      );
    }

    projectIds.add(item.linkedProjectId!);
    lifecycleIds.add(item.linkedLifecycleId!);
    qaIds.add(item.qaEvaluationId!);
    renderIds.add(item.renderJobId!);
  }

  assert.equal(projectIds.size, 3, "Three batch items must create three independent MoonReel projects");
  assert.equal(lifecycleIds.size, 3, "Three batch items must create three independent canonical lifecycles");
  for (const lcId of lifecycleIds) {
    const [lcRow] = await db.select().from(canonicalProductionLifecycles).where(eq(canonicalProductionLifecycles.id, lcId));
    assert.equal(lcRow?.productionState, "QC_REJECTED");
  }
  assert.equal(qaIds.size, 3, "Three batch items must get three independent Hard QC evaluations");
  assert.equal(renderIds.size, 3, "Three batch items must render three separate videos");
});

test("A failed or missing MP4 cannot produce COMPLETED status", async () => {
  // 8a. Provider video generation failure -> FAILED (never COMPLETED)
  const failingVideoMock = new MockDeterministicProvider("FAIL_VIDEO_GENERATION");
  const failItems = parseBatchManifestInput(
    "JSON",
    JSON.stringify([
      {
        title: "P08 Failed Video Generation Item",
        scriptText: "Cảnh thử nghiệm lỗi sinh video từ nhà cung cấp.",
        aspectRatio: "9:16",
      },
    ]),
  );
  const failBatch = await createBatchCampaign({
    name: "P08 Failed Video Batch",
    sourceMode: "JSON_IMPORT",
    items: failItems,
  });
  await controlBatchCampaign({ batchId: failBatch.batchId, action: "START_OR_RESUME" });
  const afterFail = await controlBatchCampaign({
    batchId: failBatch.batchId,
    action: "STEP_EXECUTE_NEXT",
    maxStepItems: 1,
    providerOverride: failingVideoMock,
  });
  assert.equal(afterFail.items[0]!.status, "FAILED");
  assert.notEqual(afterFail.items[0]!.status, "COMPLETED");
  assert.equal(afterFail.items[0]!.outputArtifactKey, null);

  // 8b. Missing / deleted final MP4 before completion gate -> FAILED (never COMPLETED)
  const cleanMock = new MockDeterministicProvider("NONE");
  const missingItems = parseBatchManifestInput(
    "JSON",
    JSON.stringify([
      {
        title: "P08 Missing MP4 Guard Item",
        scriptText: "Cảnh kiểm tra khi tệp MP4 đích bị mất hoặc hỏng.",
        aspectRatio: "16:9",
      },
    ]),
  );
  const missingBatch = await createBatchCampaign({
    name: "P08 Missing MP4 Batch",
    sourceMode: "JSON_IMPORT",
    items: missingItems,
  });
  await controlBatchCampaign({ batchId: missingBatch.batchId, action: "START_OR_RESUME" });
  const afterMissing = await controlBatchCampaign({
    batchId: missingBatch.batchId,
    action: "STEP_EXECUTE_NEXT",
    maxStepItems: 1,
    providerOverride: cleanMock,
    simulateMissingFinalMp4BeforeQc: true,
  });
  assert.equal(afterMissing.items[0]!.status, "FAILED");
  assert.notEqual(afterMissing.items[0]!.status, "COMPLETED");
  assert.equal(afterMissing.items[0]!.outputArtifactKey, null);

  const [failedProj] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, afterMissing.items[0]!.linkedProjectId!));
  assert.equal(failedProj?.status, "failed");

  // 8c. PostgreSQL CHECK constraint blocks forcing COMPLETED with NULL final_video_storage_key
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE canonical_production_lifecycles SET production_state = 'COMPLETED', final_video_storage_key = NULL WHERE id = $1`,
        [afterMissing.items[0]!.linkedLifecycleId],
      ),
    /chk_completed_requires_final_and_qc/i,
  );
});

test("Legacy MoonReel end-to-end functionality (generateScript -> produceScene -> renderProject) remains 100% operational", async () => {
  const legacyMock = new MockDeterministicProvider("NONE");
  setRuntimeGenerationProviderOverride(legacyMock);
  try {
    const legacyNiche = await createTestNiche("p08-legacy-moonreel");
    const [legacyProj] = await db
      .insert(projects)
      .values({
        title: "Dự Án MoonReel Truyền Thống",
        topic: "Đêm mưa trên phố cổ Hà Nội",
        nicheId: legacyNiche.id,
        aspectRatio: "16:9",
        sceneCount: 2,
      })
      .returning();

    // 1. Legacy generateScript
    await generateScript(legacyProj!.id);
    const [afterScript] = await db.select().from(projects).where(eq(projects.id, legacyProj!.id));
    assert.equal(afterScript?.status, "script_ready");

    const projectScenes = await db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, legacyProj!.id));
    assert.equal(projectScenes.length, 2);

    // 2. Legacy produceScene
    await db
      .update(projects)
      .set({ status: "producing" })
      .where(eq(projects.id, legacyProj!.id));

    for (const sc of projectScenes) {
      await produceScene(sc.id);
    }

    const doneScenes = await db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, legacyProj!.id));
    assert.ok(doneScenes.every((s) => s.status === "done" && Boolean(s.clipPath)));

    // 3. Legacy renderProject (enqueueRender fires inside produceScene or directly via renderProject)
    await renderProject(legacyProj!.id);
    const [finishedLegacy] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, legacyProj!.id));
    assert.equal(finishedLegacy?.status, "done");
    assert.ok(finishedLegacy?.finalVideoPath);
    const mp4Valid = await verifyProductionMp4Integrity(finishedLegacy!.finalVideoPath);
    assert.equal(mp4Valid.valid, true);
  } finally {
    setRuntimeGenerationProviderOverride(null);
  }
});
