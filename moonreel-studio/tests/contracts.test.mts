import "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import en from "../src/i18n/dictionaries/en";
import vi from "../src/i18n/dictionaries/vi";
import {
  COMFYUI_EXTERNAL_CAPABILITIES,
  MUSE2API_V15_CAPABILITIES,
  ProviderCapabilityRegistry,
  approvedTemplateSchema,
  assertTemplateApprovedForProduction,
  computeStyleFidelityVerdict,
  featureFlagsSchema,
  projectTemplateToLegacyNicheDefaults,
  providerCapabilitiesSchema,
  validateSanitizedVideoDna,
  videoAnalyzerRequestSchema,
  type ApprovedProductionTemplate,
  type VideoDna,
} from "../src/lib/contracts/universal-studio";
import { castLimits } from "../src/lib/pipeline/cast-check";
import {
  MAX_CHAINED_SCENES,
  cleanLyrics,
  dialogueLines,
  limitChains,
  parseReply,
  scriptSchema,
} from "../src/lib/pipeline/prompts";
import { isPaused, isRefusal, isRegionBlock, PAUSED_ERROR, REFUSED_PREFIX } from "../src/lib/scene-errors";
import { resolveKey } from "../src/lib/storage";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");

process.env.MUSE2API_KEY ??= "phase01-offline-test-key";
process.env.STORAGE_DIR ??= "/tmp/moonreel-phase01-test-storage";

function sampleAbstractDna(): VideoDna {
  return {
    schemaVersion: "1.0",
    sourceReferenceHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    genreSlug: "explainer-hand-drawn-crayon-chibi",
    productionMethodMix: { anim_2d: 0.85, code_render: 0.15 },
    dials: {
      clock: "voice",
      continuity: "cut_on_beat",
      register: "handmade_playful",
      textPolicy: "in_world_keywords",
    },
    temporalPacing: {
      referenceDurationSeconds: 35,
      cutsPerMinute: 12,
      meanShotSeconds: 5,
      minShotSeconds: 4,
      maxShotSeconds: 6,
      hookWindowSeconds: 3,
      heroPayoffRatio: 0.78,
      hasAccelerationRun: true,
      hasBreathHoldBeforePayoff: true,
    },
    cinematography: {
      aspectRatio: "9:16",
      openingFraming: "medium_portrait",
      shotSizeDistribution: { wide: 0.3, medium: 0.5, closeUp: 0.2 },
      allowedCameraMoves: ["static medium shot", "gentle pan left-to-right"],
      bannedVisualTells: ["dark vignette corners", "sticky-note text boxes", "HDR plastic skin"],
      subtitleBottomSafeZoneRatio: 0.15,
    },
    visualSystem: {
      mediumDescriptor: "Modern minimalist 2D crayon doodle illustration with thick imperfect black ink outlines",
      fixedCanvasHex: "#F8F6EF",
      paletteRoles: {
        backgroundTone: "Warm off-white textured paper",
        primarySurface: "Clean negative space with 2 to 4 visual groups",
        singleAccentMeaning: "Sunflower yellow, cobalt blue, and tomato red semantic highlights",
      },
      lightingProfile: "Flat even paper illumination with zero flicker",
      contrastProfile: "flat_graphic",
    },
    audioProfile: {
      speechDutyCycle: 0.72,
      targetWordsPerMinute: 145,
      bgmBpmRange: [92, 108],
      targetIntegratedLufs: -14,
      maxTruePeakDbtp: -1,
      bgmDuckUnderVoiceLinear: 0.25,
    },
    narrativeTopology: [
      {
        beatOrder: 1,
        abstractRole: "golden_hook",
        durationShare: 0.15,
        framingRole: "Medium visual paradox with 2-4 word hand-drawn keyword",
        pacingNote: "Hook established before 3.0s even on muted autoplay",
      },
      {
        beatOrder: 2,
        abstractRole: "insider_mechanism",
        durationShare: 0.55,
        framingRole: "Visual metaphor sequence in 5s semantic beats",
        pacingNote: "Steady voice-driven reveals",
      },
      {
        beatOrder: 3,
        abstractRole: "hero_payoff",
        durationShare: 0.3,
        framingRole: "Wide reveal + open discussion prompt",
        pacingNote: "0.4s breath pause immediately before payoff line",
      },
    ],
    ipSanitizationAttestation: {
      strippedCharacterNames: true,
      strippedVerbatimDialogue: true,
      strippedBrandIdentifiers: true,
      noSourceMediaFramesRetainedInTemplate: true,
    },
  };
}

test("MoonReel baseline preservation: parseReply, limitChains, dialogueLines, cleanLyrics, storage security, i18n parity", () => {
  const streamedDom = `{"title": "Truncated draft...
  Here is your final JSON:
  {"title": "Đèo Đêm Đà Lạt", "scenes": [{"narration": "Tôi lái xe qua căn biệt thự cũ.", "visualPrompt": "Car passing misty villa at night", "camera": "slow push-in", "continuesPrevious": false, "characters": ["Minh"]}]}`;
  const parsed = parseReply(streamedDom, scriptSchema);
  assert.equal(parsed.title, "Đèo Đêm Đà Lạt");
  assert.equal(parsed.scenes.length, 1);

  const chains = limitChains([true, true, true, true, true, true]);
  assert.equal(MAX_CHAINED_SCENES, 3);
  assert.deepEqual(chains, [false, true, true, true, false, true]);

  const lines = dialogueLines("Lan: Anh có nghe thấy gì không?\nMinh: Gió thôi mà.");
  assert.equal(lines.length, 2);
  assert.equal(lines[0]?.speaker, "Lan");
  assert.equal(cleanLyrics("[Intro]\n(guitar solo)\n[Verse]\nĐêm về trên phố vắng"), "[Verse]\nĐêm về trên phố vắng");

  const limits = castLimits(
    [
      {
        id: "00000000-0000-0000-0000-000000000001",
        name: "Minh",
        appearance: "young Vietnamese man in a dark jacket",
        personality: "",
        voice: "",
        referenceImagePath: null,
        referenceStatus: "none",
        referenceError: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    [],
    "Minh talks to a stranger under a streetlight",
  );
  assert.equal(limits?.maxPeople, 2);

  assert.throws(() => resolveKey("../../etc/passwd"), /Invalid storage key/);

  assert.equal(isRefusal(`${REFUSED_PREFIX}Sorry, I cannot generate this`), true);
  assert.equal(isRegionBlock("403 not available in your country"), true);
  assert.equal(isPaused(PAUSED_ERROR), true);

  assert.deepEqual(Object.keys(vi).sort(), Object.keys(en).sort());
});

test("Provider capability registry enforces Muse-first default and external GPU isolation for ComfyUI", () => {
  const museCap = providerCapabilitiesSchema.parse(MUSE2API_V15_CAPABILITIES);
  assert.equal(museCap.isDefault, true);
  assert.equal(museCap.requiresGpu, false);
  assert.equal(museCap.supportsFirstFrame, true);
  assert.equal(museCap.supportsLastFrame, false);
  assert.equal(museCap.maxReferenceImages, 1);
  assert.equal(museCap.supportsAutonomousWebLinks, false);

  const registry = new ProviderCapabilityRegistry([MUSE2API_V15_CAPABILITIES, COMFYUI_EXTERNAL_CAPABILITIES]);
  assert.equal(registry.getDefault().providerId, "muse2api");
  assert.equal(registry.get("comfyui-external")?.executionBoundary, "external_gpu_api");
  assert.equal(registry.get("comfyui-external")?.requiresGpu, true);

  // CPU-only default feature flags
  const flags = featureFlagsSchema.parse({});
  assert.equal(flags.enableComfyUiProvider, false);
  assert.equal(flags.enableReaStemModels, false);
  assert.equal(flags.enableClipIdentityTriage, false);

  // Python sidecar IPC contract validation
  const ipcReq = videoAnalyzerRequestSchema.parse({
    requestId: "33333333-3333-4333-8333-333333333333",
    inputVideoKey: "references/ref-01/source.mp4",
    sourceSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    outputPackageKeyPrefix: "references/ref-01/videomd",
  });
  assert.equal(ipcReq.enableOptionalStemModels, false);
  assert.equal(ipcReq.reportLanguage, "vi");
});

test("Video DNA IP-Sanitization Firewall accepts abstract rules and rejects creator handles/URLs/frames", () => {
  const cleanDna = validateSanitizedVideoDna(sampleAbstractDna());
  assert.equal(cleanDna.visualSystem.fixedCanvasHex, "#F8F6EF");

  const leakedHandle = structuredClone(cleanDna);
  leakedHandle.visualSystem.mediumDescriptor = "Exact copy of @beizhi606 style";
  assert.throws(() => validateSanitizedVideoDna(leakedHandle), /IP Sanitization Firewall rejected/);

  const leakedUrl = structuredClone(cleanDna);
  leakedUrl.cinematography.allowedCameraMoves = ["remake https://www.tiktok.com/@user/video/123"];
  assert.throws(() => validateSanitizedVideoDna(leakedUrl), /IP Sanitization Firewall rejected/);

  const leakedFrame = structuredClone(cleanDna);
  leakedFrame.visualSystem.lightingProfile = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  assert.throws(() => validateSanitizedVideoDna(leakedFrame), /IP Sanitization Firewall rejected/);
});

test("Section 5 Approval Gate & Legacy Niche Projection enforce owner approval before production", () => {
  const dna = sampleAbstractDna();
  const draftTemplate: ApprovedProductionTemplate = approvedTemplateSchema.parse({
    id: "11111111-1111-4111-8111-111111111111",
    slug: "crayon-fin-explainer",
    nameVi: "Giải thích Tài chính Sáp màu Vẽ tay",
    nameEn: "Crayon Hand-Drawn Finance Explainer",
    status: "pending_review",
    engine: "stickman_model_a",
    dna,
    slotContract: {
      requiresRecurringLead: true,
      maxCharactersPerShot: 2,
      environmentSlots: ["@loc_paper_stage"],
      propSlots: ["@prop_magnifying_glass"],
      supportedLanguages: ["Vietnamese", "English"],
    },
    strictAspectRatioLock: true,
    approvedByOwnerAt: null,
  });

  assert.throws(() => assertTemplateApprovedForProduction(draftTemplate), /Production blocked by Section 5 gate/);

  const approvedTemplate: ApprovedProductionTemplate = {
    ...draftTemplate,
    status: "approved",
    approvedByOwnerAt: "2026-12-09T03:00:00.000Z",
  };
  assert.doesNotThrow(() => assertTemplateApprovedForProduction(approvedTemplate));

  const projected = projectTemplateToLegacyNicheDefaults(approvedTemplate, 45, "Vietnamese");
  assert.equal(projected.defaultAspectRatio, "9:16");
  assert.equal(projected.sceneSeconds, 5);
  assert.equal(projected.sceneCount, 9);
  assert.match(projected.visualStyle, /#F8F6EF/);
});

test("Style Fidelity Scorecard enforces weighted score threshold AND Anti-Clone Originality check", () => {
  const passing = computeStyleFidelityVerdict({
    projectId: "22222222-2222-4222-8222-222222222222",
    templateId: "11111111-1111-4111-8111-111111111111",
    dimensions: {
      pacingAndCutRhythm: 90,
      cameraAndFramingGrammar: 88,
      visualPaletteAndContrast: 92,
      audioDynamicsAndDutyCycle: 86,
      hookAndCaptionReadability: 94,
      crossShotConsistency: 89,
    },
    antiCloneOriginalityPassed: true,
  });
  assert.equal(passing.passed, true);
  assert.ok(passing.weightedOverallScore >= 82);

  const clonedFail = computeStyleFidelityVerdict({
    projectId: "22222222-2222-4222-8222-222222222222",
    templateId: "11111111-1111-4111-8111-111111111111",
    dimensions: passing.dimensions,
    antiCloneOriginalityPassed: false,
  });
  assert.equal(clonedFail.passed, false);
  assert.ok(clonedFail.failures.some((f) => f.code === "F-IP-OVERLAP"));
});

const REQUIRED_SCHEMA_FILES = [
  "provider-capabilities.v1.schema.json",
  "genre-hierarchy-node.v1.schema.json",
  "video-dna.v1.schema.json",
  "consistency-asset.v1.schema.json",
  "approved-template.v1.schema.json",
  "video-analyzer-request.v1.schema.json",
  "video-analyzer-response.v1.schema.json",
  "feature-flags.v1.schema.json",
  "observability-event.v1.schema.json",
  "style-fidelity-scorecard.v1.schema.json",
] as const;

test("Shared Draft 2020-12 JSON Schema contracts exist for cross-language TypeScript <-> Python validation", () => {
  for (const file of REQUIRED_SCHEMA_FILES) {
    const p = path.join(STUDIO_ROOT, "schemas", file);
    assert.equal(existsSync(p), true, `Missing JSON Schema file: ${file}`);
    assert.ok(statSync(p).size > 200, `JSON Schema file ${file} is unexpectedly small`);
  }
});
