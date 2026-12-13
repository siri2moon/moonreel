import { REFERENCE_CORPUS } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const STICKMAN_REF_REPO = path.join(REFERENCE_CORPUS || "/nonexistent", "stickman-video-director");

const TEST_STORAGE = mkdtempSync(path.join(os.tmpdir(), "moonreel-phase04-storage-"));
process.env.MUSE2API_KEY = "phase04-test-key";
process.env.STORAGE_DIR = TEST_STORAGE;

import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db, pool } from "../src/db/index";
import { characters, projects, scenes } from "../src/db/schema";
import { directorAssetStateLedger, directorCodeRenders } from "../src/db/schema-director";
import {
  COMFYUI_EXTERNAL_CAPABILITIES,
  MUSE2API_V15_CAPABILITIES,
} from "../src/lib/contracts/universal-studio";
import { resolveKey } from "../src/lib/storage";
import {
  createDnaTemplate,
  transitionDnaVersionLifecycle,
} from "../src/lib/video-dna/crud";
import {
  DIRECTOR_PRODUCTION_MODES,
  DIRECTOR_WORKFLOW_STAGES,
  codeSceneProductionSpecSchema,
} from "../src/lib/director/schema";
import {
  EXTRACTED_STICKMAN_CATALOGUE,
  compileStickmanShotPrompts,
  composeHybridStickmanStyle,
  getStickmanStyleByIdOrSlug,
  listStickmanStyles,
  parseStickmanStyleSelectionMarkdown,
  saveVersionedCustomStickmanStyle,
  validateSinglePenStrokeSchedule,
} from "../src/lib/director/stickman-engine";
import { buildHandDrawnDirectorPlan } from "../src/lib/director/hand-drawn-engine";
import {
  buildAndValidateShotContinuityLedger,
  injectCanonicalAssetsIntoShotPrompt,
  normalizeReferenceImageToLockedAspectRatio,
  registerOrUpdateConsistencyAsset,
} from "../src/lib/director/asset-consistency";
import {
  auditAndRepairShotPhysicalRealism,
  buildCinematicFilmPackage,
} from "../src/lib/director/cinematic-engine";
import {
  mapFinalTimelineTimestamp,
  mapSourceClipTimestampToFinalTimeline,
  validateMultiLevelTimeline,
} from "../src/lib/director/timeline-engine";
import {
  CodeSandboxSecurityViolationError,
  UntrustedReferenceCodeError,
  executeSandboxedCodeShotRender,
  exportRemotionCompositionTsx,
  inspectOsSandboxIsolationCapability,
} from "../src/lib/director/code-sandbox-engine";
import {
  LockedScriptMutationError,
  approveDirectorProductionAndSync,
  createDirectorProductionSession,
  regenerateSingleDirectorShot,
  updateDirectorSessionScript,
} from "../src/lib/director/workflow-orchestrator";

// The custom code sandbox needs Linux bubblewrap with unprivileged user namespaces.
const sandboxSkip = inspectOsSandboxIsolationCapability().osNamespaceIsolationAvailable
  ? false
  : "needs Linux bubblewrap (/usr/bin/bwrap) with user namespaces";

after(async () => {
  await pool.end();
});

test("Stickman Style Engine: live upstream catalogue discovery, 20 distinct presets, hybrid & versioned custom styles, and B9 single-pen schedule", async () => {
  const selectionMdPath = path.join(
    STICKMAN_REF_REPO,
    "skills/directing-stickman-videos/references/style-selection.md",
  );
  if (existsSync(selectionMdPath)) {
    const rawMd = readFileSync(selectionMdPath, "utf8");
    const discovered = parseStickmanStyleSelectionMarkdown(rawMd);
    assert.equal(discovered.length, 18, "Current stickman-video-director exposes A1..A9 and B1..B9");
    for (const d of discovered) {
      const resolved = await getStickmanStyleByIdOrSlug(d.id);
      assert.ok(resolved, `Catalogue must cover upstream style ${d.id}`);
    }
  }

  const allStyles = await listStickmanStyles();
  assert.ok(allStyles.length >= EXTRACTED_STICKMAN_CATALOGUE.length);

  // Verify distinct rules across styles — never collapsed into one generic prompt!
  const a1 = await getStickmanStyleByIdOrSlug("A1-LIGHT");
  const a2a = await getStickmanStyleByIdOrSlug("A2A");
  const a5 = await getStickmanStyleByIdOrSlug("A5");
  const a6 = await getStickmanStyleByIdOrSlug("A6");
  const b4 = await getStickmanStyleByIdOrSlug("B4");
  const b8 = await getStickmanStyleByIdOrSlug("B8");
  const b9 = await getStickmanStyleByIdOrSlug("B9");

  const pA1 = compileStickmanShotPrompts({
    style: a1,
    aspectRatio: "16:9",
    actionSummary: "Figure balances two glowing spheres",
    cameraMove: "static",
    framing: "medium",
    injectedAssetDescriptors: [],
    plannedDurationSec: 5,
  });
  assert.doesNotMatch(pA1.keyframePrompt, /#[0-9A-Fa-f]{6}/, "A1 forbids hex color notations in model prompts");

  const pA2A = compileStickmanShotPrompts({
    style: a2a,
    aspectRatio: "16:9",
    actionSummary: "Taps floor grid to emit cyan ripple",
    cameraMove: "slow_push_in",
    framing: "wide_establishing",
    injectedAssetDescriptors: [],
    plannedDurationSec: 5,
  });
  assert.match(pA2A.keyframePrompt, /red beanie.*no pom-pom/i);
  assert.match(pA2A.keyframePrompt, /yellow t-shirt/i);
  assert.notEqual(pA1.keyframePrompt, pA2A.keyframePrompt);

  assert.match(a5.characterGeometry, /mitten-shaped palms/i);
  assert.match(a6.colorScheme.summary, /amber/i);
  assert.equal(b4.motionRestrictions.maxPrincipalStateDwellSec, 3);
  assert.equal(b8.motionRestrictions.forbidScissorLegWalk, true);
  assert.equal(b9.motionRestrictions.requireSinglePenStrokeQueue, true);

  // B9 Single-Pen stroke schedule verification
  const validStrokes = validateSinglePenStrokeSchedule([
    { scene: "s1", strokeId: "st1", gid: "actor", startSec: 0.0, endSec: 0.8 },
    { scene: "s1", strokeId: "st2", gid: "arrow", startSec: 0.85, endSec: 1.4 },
  ]);
  assert.equal(validStrokes.valid, true);

  const overlappingStrokes = validateSinglePenStrokeSchedule([
    { scene: "s1", strokeId: "st1", gid: "actor", startSec: 0.0, endSec: 1.1 },
    { scene: "s1", strokeId: "st2", gid: "label", startSec: 0.9, endSec: 1.5 },
  ]);
  assert.equal(overlappingStrokes.valid, false);
  assert.equal(overlappingStrokes.overlaps.length, 1);

  // Non-destructive Hybrid Style + Versioned Custom Style (v1 -> v2)
  const a2aBefore = JSON.stringify(a2a);
  const hybrid = composeHybridStickmanStyle(a2a, a6, 0.65);
  assert.equal(JSON.stringify(a2a), a2aBefore, "Parent stickman preset must remain unmutated");
  assert.equal(hybrid.engineGroup, "HYBRID");

  const customSlug = `custom-noir-beanie-${Date.now()}`;
  const v1 = await saveVersionedCustomStickmanStyle({ ...hybrid, slug: customSlug });
  assert.equal(v1.version, 1);
  const v2 = await saveVersionedCustomStickmanStyle({
    ...hybrid,
    slug: customSlug,
    environmentTreatment: "Updated neon-amber rain alley v2",
  });
  assert.equal(v2.version, 2);
});

test("Hand-Drawn Style Engine: Vietnamese, English & Chinese + 9:16, 16:9 & 1:1 + separated Image/Motion prompts + Entity Accuracy fallback", () => {
  const viShots = buildHandDrawnDirectorPlan({
    scriptText:
      "Nhiều người nghĩ tiết kiệm là đủ. Tuy nhiên, lạm phát âm thầm rò rỉ 8% giá trị mỗi năm 2026. Vì vậy, đầu tư lãi kép mới là chìa khóa tăng trưởng bền vững.",
    language: "vi",
    aspectRatio: "9:16",
    providerCapabilities: MUSE2API_V15_CAPABILITIES,
  });
  assert.ok(viShots.length >= 3);
  assert.ok(viShots.some((s) => s.semanticTurnType === "argument_turn"));
  assert.ok(viShots.some((s) => s.visualMetaphor.relationCategory === "cost_drain"));
  assert.ok(viShots.some((s) => s.onPaperKeyword.requiresDeterministicLayerFallback === true));
  for (const sh of viShots) {
    assert.match(sh.imagePrompt, /#F8F6EF/);
    assert.notEqual(sh.imagePrompt, sh.motionPrompt, "Image and Motion prompts must stay strictly separate");
    assert.doesNotMatch(sh.textFreeSafeImagePrompt, /Show the short hand-drawn keyword/);
    assert.ok(sh.captionSafeZone.bottomReservedRatio >= 0.14);
  }

  const enWideShots = buildHandDrawnDirectorPlan({
    scriptText:
      "Teams often race faster in the wrong direction. However, verifying real customer data acts like a magnifying glass before you choose between two paths.",
    language: "en",
    aspectRatio: "16:9",
    providerCapabilities: COMFYUI_EXTERNAL_CAPABILITIES,
  });
  assert.match(enWideShots[0].imagePrompt, /horizontal 16:9 widescreen/);
  assert.match(enWideShots[0].motionPrompt, /First Frame.*Last Frame/i, "FLF2V motion syntax when supportsLastFrame=true");

  const zhSquareShots = buildHandDrawnDirectorPlan({
    scriptText: "算力竞争越来越激烈。因此复利积累才是关键。",
    language: "zh",
    aspectRatio: "1:1",
  });
  assert.match(zhSquareShots[0].imagePrompt, /square 1:1/);
});

test("Cinematic Film Engine: 4 Bibles, Sharp STRICT ASPECT RATIO LOCK, GEO 180°, Scale Law, Physical Realism repair & capability-aware Match-Cuts", async () => {
  // Verify Sharp normalizes a 1:1 square input image into exact 1280x720 (16:9) locked sheet
  const squareInput = await sharp({
    create: { width: 400, height: 400, channels: 3, background: { r: 220, g: 180, b: 120 } },
  })
    .png()
    .toBuffer();

  const lockedSheet = await normalizeReferenceImageToLockedAspectRatio({
    assetTag: "@char_colossus",
    role: "turnaround_sheet",
    lockedAspectRatio: "16:9",
    sourceImageBuffer: squareInput,
  });
  assert.equal(lockedSheet.width, 1280);
  assert.equal(lockedSheet.height, 720);
  assert.equal(lockedSheet.aspectRatioVerified, true);

  // Physical realism audit repairs impossible action ("light wick through closed glass")
  const physicsAudit = auditAndRepairShotPhysicalRealism({
    shotId: "shot_001",
    actionSummary: "Minh tries to light the lantern wick through closed glass in the storm.",
  });
  assert.ok(physicsAudit.audit.repairedViolation !== null);
  assert.match(physicsAudit.repairedActionSummary, /open the hinged glass housing door first/i);

  // Register non-standard scale character to verify THE SCALE LAW injection
  const giantAsset = await registerOrUpdateConsistencyAsset({
    canonicalTag: `@char_guardian_${Date.now()}`,
    assetType: "CHARACTER",
    name: "Thần Giữ Đèn Khổng Lồ",
    canonicalDescription: "Ancient stone lantern guardian covered in emerald moss",
    scaleAnchor: {
      actualHeightOrSize: "18 meters tall",
      everydayComparison: "palm as wide as a city bus",
      humanReferenceRatio: 10,
      isNonStandardScale: true,
    },
    lockedAspectRatio: "16:9",
    generateReferenceSheets: true,
  });

  const injected = injectCanonicalAssetsIntoShotPrompt({
    assets: [giantAsset],
    continuityStates: [],
  });
  assert.match(injected.descriptorBlocks[0], /THE SCALE LAW.*18 meters tall.*>=10x/i);

  // Capability-aware Match-Cut planning: Muse2API vs ComfyUI External
  const sampleShots = [
    { id: "shot_001", shotIndex: 0, sceneId: "sc_1", actionSummary: "Reaches for lantern", matchCutWithNext: true },
    { id: "shot_002", shotIndex: 1, sceneId: "sc_1", actionSummary: "Opens glass latch", matchCutWithNext: false },
  ];

  const musePkg = buildCinematicFilmPackage({
    title: "The Last Lantern",
    validatedScriptText: "A keeper climbs the windy ridge to relight the beacon.",
    genreSlug: "fantasy",
    language: "en",
    lockedAspectRatio: "16:9",
    targetDurationSec: 20,
    assets: [giantAsset],
    shots: sampleShots,
    providerCapabilities: MUSE2API_V15_CAPABILITIES,
    physicalRealismAudits: [physicsAudit.audit],
  });
  assert.match(musePkg.matchCutPlans[0].providerCapabilityNote, /supportsLastFrame=false/);
  assert.doesNotMatch(musePkg.matchCutPlans[0].lastFrameStrategy, /natively as Last Frame/);

  const comfyPkg = buildCinematicFilmPackage({
    title: "The Last Lantern",
    validatedScriptText: "A keeper climbs the windy ridge to relight the beacon.",
    genreSlug: "fantasy",
    language: "en",
    lockedAspectRatio: "16:9",
    targetDurationSec: 20,
    assets: [giantAsset],
    shots: sampleShots,
    providerCapabilities: COMFYUI_EXTERNAL_CAPABILITIES,
    physicalRealismAudits: [physicsAudit.audit],
  });
  assert.match(comfyPkg.matchCutPlans[0].lastFrameStrategy, /natively as Last Frame \(FLF2V\)/);
});

test("Universal Asset Consistency System: MoonReel characters link, version history, forbidden rules & per-shot state tracking", async () => {
  const [nativeChar] = await db
    .insert(characters)
    .values({
      name: " Hải Đăng ",
      appearance: "Young lighthouse keeper in navy wool coat and brass spectacles",
      personality: "Steadfast, observant",
      voice: "Calm Vietnamese baritone",
    })
    .returning();

  const tag = `@char_hai_dang_${Date.now()}`;
  const v1 = await registerOrUpdateConsistencyAsset({
    canonicalTag: tag,
    assetType: "CHARACTER",
    linkedMoonReelCharacterId: nativeChar.id,
    name: "Hải Đăng",
    canonicalDescription: "Young lighthouse keeper in navy wool coat and brass spectacles",
    approvedVisualAttributes: ["navy wool coat", "brass spectacles"],
    allowedVariationRules: ["coat dampened in rain"],
    forbiddenVariationRules: ["red leather jacket", "removing spectacles"],
    lockedAspectRatio: "9:16",
    generateReferenceSheets: true,
  });
  assert.equal(v1.versionNumber, 1);
  assert.equal(v1.linkedMoonReelCharacterId, nativeChar.id);
  assert.equal(v1.referenceAssets.length, 2, "Turnaround + Emotion sheets generated");

  const v2 = await registerOrUpdateConsistencyAsset({
    canonicalTag: tag,
    assetType: "CHARACTER",
    name: "Hải Đăng",
    canonicalDescription: "Young lighthouse keeper in navy wool coat, brass spectacles, and weathered leather satchel",
    forbiddenVariationRules: ["red leather jacket", "removing spectacles"],
    changeReason: "Added weathered leather satchel for Act 2",
  });
  assert.equal(v2.versionNumber, 2);
  assert.equal(v2.versionHistory.length, 2);

  const ledger = buildAndValidateShotContinuityLedger({
    assets: [v2],
    shots: [
      {
        id: "shot_1",
        shotIndex: 0,
        sceneId: "sc_1",
        actionSummary: "Hải Đăng bước ra dưới cơn mưa lớn trên cầu cảng",
        narrationExcerpt: "Trời đổ mưa tầm tã.",
      },
      {
        id: "shot_2",
        shotIndex: 1,
        sceneId: "sc_1",
        actionSummary: "Hải Đăng mở chốt và thắp sáng đèn hiệu",
        narrationExcerpt: "Ánh sáng bừng lên trong đêm.",
      },
      {
        id: "shot_3",
        shotIndex: 2,
        sceneId: "sc_2",
        actionSummary: "Wearing red leather jacket in daylight",
        narrationExcerpt: "Forbidden variation probe",
      },
    ],
  });

  assert.equal(ledger.get("shot_1")?.[0].physicalCondition, "rain_dampened");
  assert.equal(ledger.get("shot_2")?.[0].physicalCondition, "rain_dampened", "Rain state persists across cut");
  assert.equal(ledger.get("shot_3")?.[0].continuityValid, false, "Detects forbidden variation violation");
});

test("5-Tier Multi-Level Timeline: multi-shot scenes, multi-shot generation clips, sub-clip edit trims & exact bidirectional timestamp mapping", async () => {
  const session = await createDirectorProductionSession({
    title: "Kiểm định Dòng Thời Gian 5 Tầng",
    creativeBriefOrScript:
      "Cảnh mở đầu giới thiệu trạm hải đăng cổ giữa sương mù dày đặc trên vách đá cao. Tuy nhiên, bánh răng đồng hồ bên trong tháp đã kẹt cứng suốt ba mươi năm không ai sửa được.",
    genreSlug: "mystery",
    productionMode: "CINEMATIC_MODE",
    styleEngine: "CINEMATIC_FILM_ENGINE",
    providerId: "muse2api",
    aspectRatio: "16:9",
    language: "vi",
    allowMultiShotClipPacking: true,
  });

  const tl = session.timeline;
  const check = validateMultiLevelTimeline(tl);
  assert.equal(check.valid, true, check.errors.join("; "));
  assert.ok(check.stats.multiShotSceneCount >= 1, "At least one narrative scene must contain multiple shots");
  assert.ok(
    check.stats.multiShotGenerationClipCount >= 1,
    "At least one Muse 10s generation clip should pack 2 continuous planned shots",
  );
  assert.ok(
    check.stats.trimmedSegmentCount >= 1,
    "Final edit segments must demonstrate sub-clip sourceTrimIn/Out trimming",
  );
  assert.notEqual(
    tl.scenes.length,
    tl.shots.length,
    "Narrative scene count must be decoupled from planned shot count",
  );
  assert.notEqual(
    tl.shots.length,
    tl.providerGenerationClips.length,
    "Planned shot count must be decoupled from provider generation clip count",
  );

  // Bidirectional timestamp accuracy check
  const midTimelineTime = Number((tl.totalDurationSec * 0.45).toFixed(3));
  const forward = mapFinalTimelineTimestamp(tl, midTimelineTime);
  assert.ok(forward);
  const reverse = mapSourceClipTimestampToFinalTimeline(
    tl,
    forward.generationClipId,
    forward.sourceClipTimeSec,
  );
  assert.equal(reverse.retainedInFinalEdit, true);
  assert.equal(reverse.shotId, forward.shotId);
  assert.ok(Math.abs((reverse.finalTimelineTimeSec ?? 0) - midTimelineTime) < 0.01);

  // Verify trimmed-out handle at 0.05s of a trimmed clip maps to retainedInFinalEdit === false
  const trimmedSeg = tl.finalEditSegments.find((s) => s.sourceTrimInSec >= 0.2);
  if (trimmedSeg) {
    const preTrimProbe = mapSourceClipTimestampToFinalTimeline(tl, trimmedSeg.generationClipId, 0.05);
    assert.equal(preTrimProbe.retainedInFinalEdit, false);
  }
});

test("Sandboxed Deterministic Code Production: SVG, Data Motion Graphics, Remotion TSX export & hard security blocks on untrusted metadata / FS / network / infinite loops", { skip: sandboxSkip },
  async () => {
  const prevAllowCode = process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION;
  process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION = "true";
  try {
  // 7a. Valid deterministic Remotion + Data Chart code render -> PNG + playable MP4
  const validSpec = codeSceneProductionSpecSchema.parse({
    technology: "remotion_composition",
    provenance: "owner_authored_sandboxed",
    routingReason: "Quantitative growth chart",
    fps: 24,
    width: 720,
    height: 1280,
    durationSec: 2.0,
    seed: 77,
    declarativePayload: {
      backgroundHex: "#F8F6EF",
      primaryInkHex: "#18181B",
      accentHex: "#E63946",
      headline: "Lãi Kép 10 Năm",
      subheadline: "So sánh tăng trưởng theo chu kỳ",
      diagramNodes: [],
      dataSeries: [
        { label: "Năm 1", value: 100 },
        { label: "Năm 5", value: 210 },
        { label: "Năm 10", value: 480 },
      ],
      stickmanPose: "point_chart",
      crtScanlines: false,
      singlePenProgressiveDraw: false,
    },
    customRenderExpressionJs: `(t, dur, w, h) => {
      const r = Math.round(40 + 60 * (t / dur));
      return '<circle cx="' + Math.round(w/2) + '" cy="' + Math.round(h/2) + '" r="' + r + '" fill="#E63946" fill-opacity="0.85"/>';
    }`,
  });

  const rendered = await executeSandboxedCodeShotRender({
    sessionId: null,
    shotId: "sbx_valid_01",
    spec: validSpec,
    encodeMp4: true,
  });
  assert.ok(existsSync(resolveKey(rendered.previewPngKey)));
  assert.ok(rendered.videoMp4Key && existsSync(resolveKey(rendered.videoMp4Key)));
  assert.ok(rendered.remotionTsxPreview?.includes("useCurrentFrame"));
  assert.equal(exportRemotionCompositionTsx(validSpec).includes("MoonReelDeterministicShot"), true);

  // 7b. HARD SECURITY BLOCK 1: Never execute code extracted from reference-video metadata!
  const untrustedMetadataSpec = codeSceneProductionSpecSchema.parse({
    ...validSpec,
    provenance: "untrusted_reference_metadata",
  });
  await assert.rejects(
    () =>
      executeSandboxedCodeShotRender({
        sessionId: null,
        shotId: "sbx_untrusted_ref_meta",
        spec: untrustedMetadataSpec,
        encodeMp4: false,
      }),
    UntrustedReferenceCodeError,
  );

  // Verify blocked audit row was persisted in PostgreSQL `director_code_renders`
  const auditRows = await db
    .select()
    .from(directorCodeRenders)
    .where(eq(directorCodeRenders.shotId, "sbx_untrusted_ref_meta"));
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].sandboxPassed, false);

  // 7c. HARD SECURITY BLOCK 2: Filesystem / env / network escape attempt rejected
  for (const maliciousExpr of [
    `(t) => require("node:fs").readFileSync("/etc/passwd", "utf8")`,
    `(t) => process.env.MUSE2API_KEY`,
    `(t) => { fetch("https://evil.example.com"); return "<g/>"; }`,
  ]) {
    await assert.rejects(
      () =>
        executeSandboxedCodeShotRender({
          sessionId: null,
          shotId: "sbx_escape_probe",
          spec: { ...validSpec, customRenderExpressionJs: maliciousExpr },
          encodeMp4: false,
        }),
      CodeSandboxSecurityViolationError,
    );
  }

  // 7d. HARD SECURITY BLOCK 3: CPU infinite loop killed cleanly within VM timeout
  await assert.rejects(
    () =>
      executeSandboxedCodeShotRender({
        sessionId: null,
        shotId: "sbx_infinite_loop",
        spec: {
          ...validSpec,
          customRenderExpressionJs: `(t) => { while (true) {} return "<g/>"; }`,
        },
        encodeMp4: false,
      }),
    CodeSandboxSecurityViolationError,
  );
  } finally {
    if (prevAllowCode === undefined) delete process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION;
    else process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION = prevAllowCode;
  }
});

test("12-Stage Universal Workflow, All 5 Production Modes, Cryptographic Script Lock, Audio Timestamp Control, Individual Shot Regeneration & MoonReel Project Sync", async () => {
  assert.equal(DIRECTOR_WORKFLOW_STAGES.length, 12);
  assert.equal(DIRECTOR_PRODUCTION_MODES.length, 5);

  // 8a. One-sentence brief (`L1_ONE_LINER`) in FAST_MODE expands into multi-shot plan
  const fastSession = await createDirectorProductionSession({
    title: "Fast One-Liner Test",
    creativeBriefOrScript: "Tại sao ghi chú bằng tay giúp não nhớ lâu hơn gõ phím?",
    productionMode: "FAST_MODE",
    styleEngine: "STICKMAN_ENGINE",
    selectedStickmanStyleId: "B1",
    language: "vi",
  });
  assert.equal(fastSession.scriptInputLevel, "L1_ONE_LINER");
  assert.ok(fastSession.validatedScriptText.length > fastSession.creativeBriefInput.length);
  assert.deepEqual(fastSession.requiredApprovalGates, ["REVIEW"]);

  // 8b. SCRIPT_LOCK_MODE: unchanged source narration + audio timestamps control exact scene/timeline durations!
  const exactSourceNarration =
    "Câu 1 giữ nguyên từng chữ không đổi một dấu phẩy. Câu 2 khớp chính xác băng thu âm đã khóa.";
  const audioCues = [
    { cueIndex: 0, startSec: 0.0, endSec: 4.2, text: "Câu 1 giữ nguyên từng chữ không đổi một dấu phẩy." },
    { cueIndex: 1, startSec: 4.2, endSec: 11.5, text: "Câu 2 khớp chính xác băng thu âm đã khóa." },
  ];

  const lockedSession = await createDirectorProductionSession({
    title: "Locked Narration Audio-Synced Film",
    creativeBriefOrScript: exactSourceNarration,
    productionMode: "SCRIPT_LOCK_MODE",
    styleEngine: "HAND_DRAWN_ENGINE",
    aspectRatio: "9:16",
    language: "vi",
    audioCueTimestamps: audioCues,
  });

  assert.equal(lockedSession.isScriptLocked, true);
  assert.equal(lockedSession.validatedScriptText, exactSourceNarration, "Zero bytes rewritten in SCRIPT_LOCK_MODE");
  assert.equal(lockedSession.timeline.scenes[0].audioCueEndSec, 4.2);
  assert.equal(lockedSession.timeline.scenes[1].audioCueEndSec, 11.5);
  assert.equal(lockedSession.timeline.totalDurationSec, 11.5);

  // Service-level rewrite without authorization MUST fail
  await assert.rejects(
    () =>
      updateDirectorSessionScript({
        sessionId: lockedSession.id,
        newScriptText: "Cố tình viết lại lời thoại đã khóa!",
        unlockAuthorization: false,
      }),
    LockedScriptMutationError,
  );

  // 8c. REFERENCE_MODE rejects unapproved DNA template and succeeds on ACTIVE Phase 03 DNA template
  const draftDna = await createDnaTemplate({
    slug: `phase04-ref-dna-${Date.now()}`,
    name: "Phase 04 Reference Mode DNA",
    genreSlug: "education",
  });

  await assert.rejects(
    () =>
      createDirectorProductionSession({
        creativeBriefOrScript: "Kiểm tra Reference Mode khi DNA chưa duyệt.",
        productionMode: "REFERENCE_MODE",
        dnaTemplateId: draftDna.template.id,
      }),
    /APPROVED or ACTIVE/i,
  );

  await transitionDnaVersionLifecycle({
    templateId: draftDna.template.id,
    versionId: draftDna.version.id,
    nextStatus: "ACTIVE",
    actor: "studio-owner",
  });

  const refSession = await createDirectorProductionSession({
    title: "Reference Mode Strict DNA Film",
    creativeBriefOrScript:
      "Ba bước xây dựng thói quen đọc sách sâu mỗi sáng. Tuy nhiên, bạn cần loại bỏ thông báo điện thoại trong 20 phút đầu tiên. Cuối cùng, ghi lại một ý tưởng hành động ngay lập tức.",
    productionMode: "REFERENCE_MODE",
    styleEngine: "STICKMAN_ENGINE",
    selectedStickmanStyleId: "A2A",
    dnaTemplateId: draftDna.template.id,
    aspectRatio: "9:16",
    language: "vi",
  });
  assert.equal(refSession.pinnedDnaVersionId, draftDna.version.id);
  assert.ok(refSession.timeline.shots.length >= 3);

  // Verify asset state ledger rows were persisted in PostgreSQL
  const ledgerRows = await db
    .select()
    .from(directorAssetStateLedger)
    .where(eq(directorAssetStateLedger.sessionId, refSession.id));
  assert.ok(ledgerRows.length >= refSession.timeline.shots.length);

  // 8d. Individual Shot Regeneration: updates ONLY shot_002 while keeping shot_001 and shot_003 intact!
  const shot1Before = structuredClone(refSession.timeline.shots[0]);
  const shot2Before = structuredClone(refSession.timeline.shots[1]);
  const shot3Before = structuredClone(refSession.timeline.shots[2]);

  const afterRegen = await regenerateSingleDirectorShot({
    sessionId: refSession.id,
    shotId: shot2Before.id,
    overrideFraming: "closeup_insert",
    overrideCameraMove: "static",
    overrideActionSummary: "Close-up hand placing smartphone face-down inside wooden drawer",
    reason: "Sharper visual metaphor on shot 2",
  });

  assert.equal(afterRegen.timeline.shots[0].compiledKeyframePrompt, shot1Before.compiledKeyframePrompt);
  assert.equal(afterRegen.timeline.shots[0].storyboardPreviewKey, shot1Before.storyboardPreviewKey);
  assert.equal(afterRegen.timeline.shots[2].compiledKeyframePrompt, shot3Before.compiledKeyframePrompt);
  assert.equal(afterRegen.timeline.shots[1].revisionCount, 2);
  assert.equal(afterRegen.timeline.shots[1].framing, "closeup_insert");
  assert.notEqual(afterRegen.timeline.shots[1].storyboardPreviewKey, shot2Before.storyboardPreviewKey);
  assert.equal(afterRegen.regenerationHistory.length, 1);

  // 8e. Production Approval: renders trimmed Master Preview MP4 & syncs to MoonReel `projects` + `scenes`!
  const approved = await approveDirectorProductionAndSync({
    sessionId: afterRegen.id,
    stageToApprove: "ALL_GATES",
    approvedBy: "studio-owner",
    renderMasterPreviewMp4: true,
    syncToMoonReelProject: true,
  });

  assert.equal(approved.productionApproved, true);
  assert.ok(approved.masterPreviewVideoKey);
  const masterMp4Path = resolveKey(approved.masterPreviewVideoKey!);
  assert.ok(existsSync(masterMp4Path));

  const probe = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height:format=duration",
        "-of",
        "json",
        masterMp4Path,
      ],
      { encoding: "utf8" },
    ),
  ) as {
    streams: Array<{ codec_name: string; width: number; height: number }>;
    format: { duration: string };
  };
  assert.equal(probe.streams[0]?.codec_name, "h264");
  assert.ok(Number(probe.format.duration) > 5);

  assert.ok(approved.projectId, "Approved Director session must sync into MoonReel projects table");
  const [nativeProj] = await db.select().from(projects).where(eq(projects.id, approved.projectId!));
  assert.ok(nativeProj);
  const nativeScenes = await db.select().from(scenes).where(eq(scenes.projectId, approved.projectId!));
  assert.equal(nativeScenes.length, approved.timeline.shots.length);
});
