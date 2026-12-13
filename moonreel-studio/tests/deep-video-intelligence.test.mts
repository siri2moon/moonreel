import { REFERENCE_CORPUS } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const ALL_REPOS_ROOT = REFERENCE_CORPUS;
const corpusSkip = REFERENCE_CORPUS ? false : "set MOONREEL_REFERENCE_CORPUS to classify real reference videos";

const TEST_STORAGE = mkdtempSync(path.join(os.tmpdir(), "moonreel-phase09-storage-"));
process.env.MUSE2API_KEY = "phase09-offline-test-key";
process.env.STORAGE_DIR = TEST_STORAGE;

import { pool } from "../src/db/index";
import { evaluateCompletedVideoGenreFidelity } from "../src/lib/qa/genre-fidelity";
import { inspectProjectQuality } from "../src/lib/qa/project-qa";
import { inspectShotQuality } from "../src/lib/qa/shot-qa";
import { saveFile } from "../src/lib/storage";
import {
  REAL_VIDEO_BENCHMARK_MANIFEST,
  runRealVideoBenchmarkSplit,
} from "../src/lib/video-intelligence/benchmark-corpus";
import { DEEP_DNA_17_DOMAIN_KEYS } from "../src/lib/video-intelligence/deep-dna-extractor";
import {
  approveDiscoveredMicrostyle,
  clearRuntimeApprovedMicrostylesForTesting,
} from "../src/lib/video-intelligence/microstyle-recognizer";
import {
  executeMultimodalUnderstandingWithFallback,
  registerMultimodalAdapter,
  type MultimodalSemanticObservation,
  type MultimodalUnderstandingRequest,
  type MultimodalVideoUnderstandingAdapter,
} from "../src/lib/video-intelligence/multimodal-adapter";
import {
  analyzeAndCompileDeepVideoIntelligence,
  executeRecipeInDirectorAndPromptCompiler,
} from "../src/lib/video-intelligence/recipe-compiler";
import { evaluateStrictGenreCompatibility } from "../src/lib/video-intelligence/strict-taxonomy";

after(async () => {
  clearRuntimeApprovedMicrostylesForTesting();
  await pool.end();
});

test("Multimodal Adapter: blocks unconfigured paid API calls & performs capability-aware fallback from Full-Video to Keyframe+Transcript", { skip: corpusSkip },
  async () => {
  const sampleBuf = readFileSync(
    path.join(ALL_REPOS_ROOT, "stickman-video-director/assets/readme/b3-tv-night-signal.mp4"),
  );
  const storageKey = "phase09/unit/adapter_test.mp4";
  await saveFile(storageKey, sampleBuf);

  // A. Paid API must be blocked unless explicitly authorized
  await assert.rejects(
    () =>
      analyzeAndCompileDeepVideoIntelligence({
        videoStorageKey: storageKey,
        adapterConfig: {
          adapterId: "paid-cloud-video-vlm",
          explicitlyEnablePaidApi: false,
        },
        persistToDb: false,
      }),
    /PAID_MULTIMODAL_API_DISABLED|blocked: paid external API calls/,
  );

  // B. Image-only multimodal model (`supportsFullVideo: false`) automatically falls back to keyframes + synchronized transcripts
  let capturedImageOnlyReq: MultimodalUnderstandingRequest | null = null;
  const imageOnlyMockAdapter: MultimodalVideoUnderstandingAdapter = {
    capabilities: {
      adapterId: "test-image-only-vlm",
      modelName: "Mock-ImageOnly-VLM-7B",
      supportsFullVideo: false,
      maxFullVideoDurationSec: 0,
      maxFullVideoBytes: 0,
      supportsKeyframeSequences: true,
      maxKeyframesPerRequest: 12,
      supportsTimestampedTranscripts: true,
      supportsAudioDescriptions: true,
      isPaidExternalApi: false,
    },
    async analyze(req): Promise<MultimodalSemanticObservation> {
      capturedImageOnlyReq = req;
      return {
        contentThemeSignals: [
          {
            canonicalGenreId: "tax:genre:horror",
            canonicalSubgenreId: "tax:subgenre:analog-horror",
            canonicalMicrogenreSlug: "nocturnal-broadcast",
            score: 0.86,
            matchedCues: ["AT THREE A.M."],
            timestamps: [{ startSec: 0, endSec: 5 }],
            modalitySource: "BURNED_IN_FRAME_OCR",
          },
        ],
        narrativeFormatId: "tax:format:caption-paced-silent-demo",
        characterObservations: {
          summary: "Rounded white figure before CRT static.",
          hasRecurringCharacter: true,
          timestamps: [{ startSec: 0, endSec: 5 }],
        },
        environmentObservations: {
          summary: "Dark CRT bezel room.",
          timestamps: [{ startSec: 0, endSec: 5 }],
        },
        emotionalArcObservations: [
          { phase: "hook", startSec: 0, endSec: 4, register: "eerie", evidence: "3 AM broadcast" },
        ],
        metadataHintSignalsOnly: [],
      };
    },
  };
  registerMultimodalAdapter(imageOnlyMockAdapter);

  const outFallback = await analyzeAndCompileDeepVideoIntelligence({
    videoStorageKey: storageKey,
    blindMode: true,
    adapterConfig: { adapterId: "test-image-only-vlm", blindMode: true },
    persistToDb: false,
  });

  assert.equal(outFallback.intel.multimodalResponse.consumedFullVideo, false);
  assert.equal(outFallback.intel.multimodalResponse.fallbackTriggered, true);
  assert.equal(
    outFallback.intel.multimodalResponse.executionMode,
    "KEYFRAME_SEQUENCE_PLUS_TRANSCRIPT_FALLBACK",
  );
  assert.ok(capturedImageOnlyReq !== null);
  assert.equal((capturedImageOnlyReq as MultimodalUnderstandingRequest).fullVideoPath, null);
  assert.ok((capturedImageOnlyReq as MultimodalUnderstandingRequest).synchronizedShotPackets.length >= 1);
  assert.equal((capturedImageOnlyReq as MultimodalUnderstandingRequest).metadataHints, null);

  // C. Full-video model (`supportsFullVideo: true`) consumes full video when within duration limit,
  //    and falls back to keyframes+transcripts when video exceeds maxFullVideoDurationSec!
  const shortLimitFullVideoAdapter: MultimodalVideoUnderstandingAdapter = {
    capabilities: {
      adapterId: "test-full-video-10s-cap",
      modelName: "Mock-VideoVLM-10sCeiling",
      supportsFullVideo: true,
      maxFullVideoDurationSec: 10, // b3-tv-night-signal is 22.3s -> must trigger duration fallback!
      maxFullVideoBytes: 50 * 1024 * 1024,
      supportsKeyframeSequences: true,
      maxKeyframesPerRequest: 16,
      supportsTimestampedTranscripts: true,
      supportsAudioDescriptions: true,
      isPaidExternalApi: false,
    },
    async analyze(req) {
      return imageOnlyMockAdapter.analyze(req);
    },
  };
  registerMultimodalAdapter(shortLimitFullVideoAdapter);

  const durationFallback = await executeMultimodalUnderstandingWithFallback({
    fullVideoPath: path.join(ALL_REPOS_ROOT, "stickman-video-director/assets/readme/b3-tv-night-signal.mp4"),
    adaptiveShotKeyframes: outFallback.intel.referenceAnalysis.shots.flatMap((s) =>
      s.adaptiveKeyframes.map((k) => ({
        shotIndex: s.index,
        role: k.role,
        timeSec: k.timeSec,
        absPath: null,
        storageKey: k.storageKey,
      })),
    ),
    timestampedTranscripts: [],
    audioDescriptions: [],
    technicalAnalysis: {
      videoSha256: outFallback.intel.referenceAnalysis.sha256,
      aspectRatio: "16:9",
      width: 1280,
      height: 720,
      fps: 30,
      durationSec: 22.3,
      hasAudio: true,
      hasCameraMetadata: false,
      integratedLufs: -16,
      silenceRatio: 0.2,
      speechBandActivityRatio: 0.2,
      estimatedTempoBpm: null,
      cutAlignedTransients: 2,
      reaShots: outFallback.intel.referenceAnalysis.shots,
      deepVisualSignatures: outFallback.intel.microstyleRecognition.discoveredStyleProposal?.featureSignature ?? {
        pixelGridPeriodicity: 0,
        progressiveWhiteboardInk: 0,
        crtBezelViewport: 0.95,
        paperCutoutLayered: 0,
        warmPaperMean: 0,
        pureNeutralWhiteMean: 0,
        darkGroundMean: 0.9,
        deepShadowPlumMean: 0.9,
        amberGlowMean: 0,
        coolSlateMean: 0.9,
        earthOchreMean: 0,
        saturationMean: 0.5,
        saturationStdAcrossTime: 0.05,
        redMinusBlueMean: -4,
        flatFillMean: 0.8,
        flatFillSpread: 0.1,
        axisAlignedEdgeMean: 0.3,
        voxelIsometricEdgeMean: 0.1,
        highFreqGrainMean: 1.5,
        fgOutlineVsBgGradientMean: 0.1,
        bimodalUiAndCharacter: false,
      },
      burnedInCaptionCues: [],
    },
    shotBoundaries: [
      {
        shotIndex: 1,
        shotId: "shot_001",
        startSec: 0,
        endSec: 22.3,
        durationSec: 22.3,
        transitionIn: "cut",
        cameraMove: "static",
      },
    ],
    config: { adapterId: "test-full-video-10s-cap", blindMode: true },
  });
  assert.equal(durationFallback.consumedFullVideo, false);
  assert.equal(durationFallback.fallbackTriggered, true);
  assert.match(durationFallback.fallbackReason ?? "", /exceeds model ceiling/);
});

test("Strict Multi-Axis Taxonomy: rejects Stickman-for-Finance, Cinematic-for-Horror, Drama-for-Horror & broad substring matching", () => {
  // Stickman is NOT a substitute for Finance
  const stickmanVsFinance = evaluateStrictGenreCompatibility("finance", "stickman");
  assert.equal(stickmanVsFinance.compatible, false);
  assert.equal(stickmanVsFinance.relation, "CROSS_AXIS_MEDIUM_GENRE_CONFLATION");

  // Cinematic is NOT a substitute for Horror
  const cinematicVsHorror = evaluateStrictGenreCompatibility("horror", "cinematic");
  assert.equal(cinematicVsHorror.compatible, false);
  assert.equal(cinematicVsHorror.relation, "CROSS_AXIS_MEDIUM_GENRE_CONFLATION");

  // Drama is NOT automatically equivalent to Horror
  const dramaVsHorror = evaluateStrictGenreCompatibility("horror", "drama");
  assert.equal(dramaVsHorror.compatible, false);
  assert.equal(dramaVsHorror.relation, "INCOMPATIBLE_CONTENT_GENRES");

  // Broad substring overlap without registered canonical ID MUST fail (no `.includes()` cheating!)
  const substringFake = evaluateStrictGenreCompatibility("horror", "not-actually-horror-substring");
  assert.equal(substringFake.compatible, false);
  assert.equal(substringFake.relation, "UNRECOGNIZED_TAXONOMY_TOKEN");

  // Valid parent-child relationship (`folk-horror` child of `horror`) MUST pass
  const folkChildOfHorror = evaluateStrictGenreCompatibility("horror", "tax:subgenre:folk-horror");
  assert.equal(folkChildOfHorror.compatible, true);
  assert.equal(folkChildOfHorror.relation, "CHILD_SUBGENRE_OF_EXPECTED");
});

test("Eliminate Title-Based Classification Leakage & Enforce Blind Mode in Final Production Hard QC", { skip: corpusSkip },
  async () => {
  // Take a real Dog Behavior Education video (`b3-tv-dog.mp4`) and give it an adversarial deceptive
  // title & filename claiming it is "Wall Street Finance Stock Crash Horror Ghost Curse"!
  const dogBuf = readFileSync(
    path.join(ALL_REPOS_ROOT, "stickman-video-director/assets/readme/b3-tv-dog.mp4"),
  );
  const deceptiveKey = "phase09/leakage/wall_street_finance_horror_ghost_curse.mp4";
  await saveFile(deceptiveKey, dogBuf);

  // Even in non-blind assisted mode, deceptive title/filename must NOT hijack final genre acceptance!
  const assistedRun = await analyzeAndCompileDeepVideoIntelligence({
    videoStorageKey: deceptiveKey,
    blindMode: false,
    metadataHints: {
      title: "Wall Street Finance Stock Market Horror Ghost Curse",
      filename: "wall_street_finance_horror_ghost_curse.mp4",
      expectedGenre: "horror",
      selectedDnaLabels: ["horror", "finance"],
    },
    persistToDb: true,
  });

  assert.equal(assistedRun.intel.strictTaxonomy.primaryContentGenreId, "tax:genre:education");
  assert.equal(assistedRun.intel.strictTaxonomy.subgenreId, "tax:subgenre:animal-behavior-explainer");
  assert.equal(assistedRun.intel.metadataHintAudit.hintsUsedForFinalGenreAcceptance, false);
  assert.equal(assistedRun.intel.metadataHintAudit.conflictBetweenMetadataHintAndContentEvidence, true);

  // Verify all 17 Deep Video DNA domains are populated with timestamps, confidence/abstention, provenance,
  // and strict separation between OBSERVED_CHARACTERISTIC and PRODUCTION_PROCESS_HYPOTHESIS
  for (const key of DEEP_DNA_17_DOMAIN_KEYS) {
    const attr = assistedRun.intel.deepDna17Domains[key];
    assert.ok(attr, `Missing Deep DNA domain ${key}`);
    assert.ok(Array.isArray(attr.timestamps) && attr.timestamps.length >= 1, `Missing timestamps on ${key}`);
    assert.ok(attr.provenance.stage.length > 0, `Missing provenance on ${key}`);
  }
  assert.equal(
    assistedRun.intel.deepDna17Domains.color.claimNature,
    "OBSERVED_CHARACTERISTIC",
  );
  assert.equal(
    assistedRun.intel.deepDna17Domains.likelyProductionMethods.claimNature,
    "PRODUCTION_PROCESS_HYPOTHESIS",
  );

  // Final Production Hard QC MUST use Blind Mode: a Drama/Education output titled "Folk Horror Ghost Masterpiece"
  // against an approved `horror` DNA MUST be HARD_REJECTED (`WRONG_PRIMARY_GENRE`)!
  const shotInsp = await inspectShotQuality({
    shotId: "shot_blind_qc_01",
    clipStorageKey: deceptiveKey,
    expectedAspectRatio: "16:9",
  });
  const projInsp = await inspectProjectQuality({
    videoStorageKey: deceptiveKey,
    expectedDurationSec: assistedRun.intel.referenceAnalysis.mediaInfo?.durationSec ?? 27.8,
    expectedShotIds: ["shot_blind_qc_01"],
    shotInspections: [shotInsp],
    allowStaticVisuals: true,
  });

  const deceptiveQcEval = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Folk Horror Ghost Curse Masterpiece",
    completedVideoStorageKey: deceptiveKey,
    expectedDna: {
      primaryGenreSlug: "horror",
    },
    shotInspections: [shotInsp],
    projectInspection: projInsp,
    productionAudit: {
      outputScriptText: "Why does a frightened dog sometimes creep closer using appeasement signals?",
    },
  });

  assert.equal(deceptiveQcEval.finalVerdict, "HARD_REJECTED");
  assert.ok(
    deceptiveQcEval.hardRejections.some((h) => h.code === "WRONG_PRIMARY_GENRE"),
    "Blind Final QC must HARD_REJECT wrong-genre output even when title claims 'Folk Horror Ghost Curse Masterpiece'",
  );
});

test("Open-Set Unknown Microstyle Discovery, Owner Approval & Executable Reference-to-Recipe Compilation", { skip: corpusSkip },
  async () => {
  // A. Novel 3D Voxel Sandbox video is NOT forced into an existing preset; it abstains and emits a discoverable style proposal
  const voxelBuf = readFileSync(
    path.join(ALL_REPOS_ROOT, "stickman-video-director/assets/readme/style-9-voxel-sandbox.mp4"),
  );
  const voxelKey = "phase09/discovery/neutral_novel_01.mp4";
  await saveFile(voxelKey, voxelBuf);

  const beforeApproval = await analyzeAndCompileDeepVideoIntelligence({
    videoStorageKey: voxelKey,
    blindMode: true,
    persistToDb: true,
  });
  assert.equal(beforeApproval.intel.microstyleRecognition.status, "ABSTAINED_UNKNOWN_STYLE");
  assert.equal(beforeApproval.intel.strictTaxonomy.microstyleId, "tax:microstyle:unknown");
  const proposal = beforeApproval.intel.microstyleRecognition.discoveredStyleProposal;
  assert.ok(proposal !== null, "Expected discovered style proposal for uncatalogued voxel style");

  // Owner approves the discovered microstyle -> subsequent analysis recognizes it cleanly!
  const approvedNode = await approveDiscoveredMicrostyle({
    proposal,
    approvedBy: "owner_qa_lead",
    overrideLabelEn: "Approved Voxel 3D Diorama",
  });
  assert.equal(approvedNode.id, proposal.proposedTaxonomyId);

  const afterApproval = await analyzeAndCompileDeepVideoIntelligence({
    videoStorageKey: voxelKey,
    blindMode: true,
    existingAnalysisRecord: beforeApproval.intel.referenceAnalysis,
    persistToDb: false,
  });
  assert.equal(afterApproval.intel.microstyleRecognition.status, "RECOGNIZED_CUSTOM_APPROVED");
  assert.equal(afterApproval.intel.strictTaxonomy.microstyleId, proposal.proposedTaxonomyId);
  clearRuntimeApprovedMicrostylesForTesting();

  // B. Executable Reference-to-Recipe Compiler -> Unified Director + 19-Section Prompt Compiler
  const crayonBuf = readFileSync(
    path.join(ALL_REPOS_ROOT, "hand-drawn-video-prompts/demo/hand-drawn-video-demo-722.mp4"),
  );
  const crayonKey = "phase09/recipe/neutral_crayon_ref.mp4";
  await saveFile(crayonKey, crayonBuf);

  const compiled = await analyzeAndCompileDeepVideoIntelligence({
    videoStorageKey: crayonKey,
    blindMode: true,
    persistToDb: true,
  });

  const recipe = compiled.executableRecipe;
  assert.ok(recipe.requiredCharacteristics.length >= 5);
  assert.ok(recipe.preferredCharacteristics.length >= 2);
  assert.ok(recipe.permittedVariation.length >= 3);
  assert.ok(recipe.prohibitedCharacteristics.length >= 2);
  assert.ok(recipe.providerCompatibility.muse2api.score0to100 > 0);
  assert.ok(recipe.evidence.length === 17);
  assert.ok(recipe.uncertainty.length >= 1);

  const executed = await executeRecipeInDirectorAndPromptCompiler({
    recipe,
    creativeBriefOrScript: "Lãi suất thực dương tác động thế nào tới dòng vốn doanh nghiệp sản xuất?",
    language: "vi",
  });
  assert.ok(executed.directorSession.timeline.shots.length >= 3);
  assert.equal(executed.compiledFirstShotTrace.unaccountedRulesCount, 0);
  assert.ok(executed.compiledFirstShotTrace.keyframePacket.visualDescription.length > 40);
  assert.ok(executed.compiledFirstShotTrace.videoPacket.negativeConstraints.compiledNegativeString.length > 20);
});

test("Real-Video Benchmark Corpus: disjoint REAL_TUNING (12 videos) & REAL_HOLDOUT (12 videos) under neutral filenames in Blind Mode", { skip: corpusSkip },
  async () => {
  const tuningIds = new Set(
    REAL_VIDEO_BENCHMARK_MANIFEST.filter((m) => m.split === "REAL_TUNING").map((m) => m.relativeRepoSourcePath),
  );
  const holdoutIds = new Set(
    REAL_VIDEO_BENCHMARK_MANIFEST.filter((m) => m.split === "REAL_HOLDOUT").map((m) => m.relativeRepoSourcePath),
  );
  assert.equal(tuningIds.size, 12);
  assert.equal(holdoutIds.size, 12);
  for (const h of holdoutIds) {
    assert.equal(tuningIds.has(h), false, `Tuning/Holdout leakage detected on ${h}`);
  }
  for (const item of REAL_VIDEO_BENCHMARK_MANIFEST) {
    assert.match(item.neutralFilename, /^neutral_sample_[th]\d{2}\.mp4$/);
  }

  const tuningReport = await runRealVideoBenchmarkSplit({
    reposRootDir: ALL_REPOS_ROOT,
    split: "REAL_TUNING",
    persistToDb: true,
  });
  const holdoutReport = await runRealVideoBenchmarkSplit({
    reposRootDir: ALL_REPOS_ROOT,
    split: "REAL_HOLDOUT",
    persistToDb: true,
  });

  // Persist diagnostic artifact for exact verbatim reporting in PHASE09_DEEP_VIDEO_INTELLIGENCE_REPORT.md
  writeFileSync(
    path.join( os.tmpdir(), "moonreel_phase09_real_benchmark_results.json"),
    JSON.stringify({ tuningReport, holdoutReport }, null, 2),
    "utf-8",
  );

  // Verify disjoint SHA-256 content hashes between Tuning and Holdout
  const tuningHashes = new Set(tuningReport.samples.map((s) => s.sha256));
  for (const hs of holdoutReport.samples) {
    assert.equal(tuningHashes.has(hs.sha256), false, `Duplicate video SHA-256 across Tuning & Holdout: ${hs.sampleId}`);
  }

  // Verify cross-genre same-style separation on real videos:
  // T01 (Retro TV Horror) vs H01 (Retro TV Dog Education)
  const t01 = tuningReport.samples.find((s) => s.sampleId === "T01")!;
  const h01 = holdoutReport.samples.find((s) => s.sampleId === "H01")!;
  assert.equal(t01.predicted.microstyleId, "tax:microstyle:retro-tv-stickman");
  assert.equal(h01.predicted.microstyleId, "tax:microstyle:retro-tv-stickman");
  assert.equal(t01.predicted.primaryContentGenreId, "tax:genre:horror");
  assert.equal(h01.predicted.primaryContentGenreId, "tax:genre:education");

  // Verify same-genre different-style separation on real videos:
  // Product Promotion across T06 (Code UI), H05 (Live Action), H06 (Photorealistic AI)
  const t06 = tuningReport.samples.find((s) => s.sampleId === "T06")!;
  const h05 = holdoutReport.samples.find((s) => s.sampleId === "H05")!;
  const h06 = holdoutReport.samples.find((s) => s.sampleId === "H06")!;
  assert.equal(t06.predicted.primaryContentGenreId, "tax:genre:product-promotion");
  assert.equal(h05.predicted.primaryContentGenreId, "tax:genre:product-promotion");
  assert.equal(h06.predicted.primaryContentGenreId, "tax:genre:product-promotion");
  assert.equal(t06.predicted.visualMediumId, "tax:medium:code-motion-graphics");
  assert.equal(h05.predicted.visualMediumId, "tax:medium:live-action-video");
  assert.notEqual(t06.predicted.visualMediumId, h05.predicted.visualMediumId);

  // Education across 3 distinct microstyles: T08 (Minimal Line Art), T04 (Whiteboard), H01 (Retro TV)
  const t08 = tuningReport.samples.find((s) => s.sampleId === "T08")!;
  const t04 = tuningReport.samples.find((s) => s.sampleId === "T04")!;
  assert.equal(t08.predicted.primaryContentGenreId, "tax:genre:education");
  assert.equal(t04.predicted.primaryContentGenreId, "tax:genre:education");
  assert.equal(t08.predicted.microstyleId, "tax:microstyle:minimal-line-art");
  assert.equal(t04.predicted.microstyleId, "tax:microstyle:whiteboard-animation");
  assert.equal(h01.predicted.microstyleId, "tax:microstyle:retro-tv-stickman");

  // Verify strong real-world accuracy & honest confusion-matrix / abstention reporting across both splits
  assert.ok(tuningReport.metrics.primaryGenreAccuracy >= 0.85, `Tuning primary genre acc: ${tuningReport.metrics.primaryGenreAccuracy}`);
  assert.ok(holdoutReport.metrics.primaryGenreAccuracy >= 0.85, `Holdout primary genre acc: ${holdoutReport.metrics.primaryGenreAccuracy}`);
  assert.ok(tuningReport.metrics.visualMediumAccuracy >= 0.83, `Tuning medium acc: ${tuningReport.metrics.visualMediumAccuracy}`);
  assert.ok(holdoutReport.metrics.visualMediumAccuracy >= 0.83, `Holdout medium acc: ${holdoutReport.metrics.visualMediumAccuracy}`);
  assert.ok(tuningReport.metrics.microstyleAccuracy >= 0.85, `Tuning microstyle acc: ${tuningReport.metrics.microstyleAccuracy}`);
  assert.ok(holdoutReport.metrics.microstyleAccuracy >= 0.80, `Holdout microstyle acc: ${holdoutReport.metrics.microstyleAccuracy}`);
  assert.equal(tuningReport.metrics.unknownCategoryAbstention.expectedAbstentionRecall, 1.0);
  assert.equal(holdoutReport.metrics.unknownCategoryAbstention.expectedAbstentionRecall, 1.0);
});
