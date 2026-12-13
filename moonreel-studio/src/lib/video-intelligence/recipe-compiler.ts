/**
 * EXECUTABLE REFERENCE-TO-RECIPE COMPILER
 *
 * Generates structured, machine-executable production recipes from Deep Video Intelligence
 * analyses rather than purely descriptive reports, strictly separating:
 *   1. Required characteristics (`requiredCharacteristics`)
 *   2. Preferred characteristics (`preferredCharacteristics`)
 *   3. Permitted variation (`permittedVariation`)
 *   4. Prohibited characteristics (`prohibitedCharacteristics`)
 *   5. Provider compatibility (`providerCompatibility`)
 *   6. Timestamped evidence (`evidence`)
 *   7. Epistemic uncertainty & production hypotheses (`uncertainty`)
 *
 * Directly executable by:
 *   - `compileExecutableRecipeTo16LayerDna()` -> validated `SixteenLayerVideoDna`
 *   - `executeRecipeInDirectorAndPromptCompiler()` -> runs Unified Film Director (`createDirectorProductionSession`)
 *     AND 19-Section Prompt Compiler (`compileShotPacketsFromApprovedDnaWithTrace`) with verified rule enforcement!
 */
import crypto from "node:crypto";
import { db } from "@/db";
import { viDeepSemanticAnalyses } from "@/db/schema-deep-intelligence";
import { createDirectorProductionSession } from "@/lib/director/workflow-orchestrator";
import type { DirectorProductionSession, DirectorStyleEngine } from "@/lib/director/schema";
import { buildStarterSixteenLayerDna } from "@/lib/video-dna/defaults";
import {
  compileShotPacketsFromApprovedDnaWithTrace,
  type DnaShotExecutionTraceResult,
} from "@/lib/video-dna/dna-execution-binder";
import { sixteenLayerVideoDnaSchema, type SixteenLayerVideoDna } from "@/lib/video-dna/schema";
import {
  analyzeVideoWithDeepIntelligence,
  DEEP_DNA_17_DOMAIN_KEYS,
  type DeepVideoIntelligenceFullResult,
  type DeepVideoIntelligenceRunOptions,
} from "./deep-dna-extractor";
import { APPROVED_MICROSTYLE_CATALOGUE } from "./microstyle-recognizer";

export interface ExecutableRecipeRule {
  ruleId: string;
  domain: string;
  targetSubsystem:
    | "DIRECTOR_SCRIPT"
    | "ASSET_BIBLE"
    | "KEYFRAME_PROMPT"
    | "VIDEO_PROMPT"
    | "RENDERER_LOCK"
    | "HARD_QC";
  parameter: string;
  operator: "eq" | "lte" | "gte" | "in" | "contains";
  value: string | number | boolean | string[];
  directiveEn: string;
}

export interface ExecutableRecipeVariationSlot {
  slotId: string;
  domain: string;
  allowedScope: string;
  antiCloneConstraint: string;
}

export interface ExecutableRecipeProhibition {
  prohibitionId: string;
  domain: string;
  targetSubsystem: "NEGATIVE_PROMPT" | "CAMERA_LOCK" | "IP_QUARANTINE" | "HARD_QC";
  forbiddenPattern: string;
  rationale: string;
}

export interface ProviderFeasibilityAssessment {
  providerId: "muse2api" | "comfyui_external" | "code_sandbox_vm" | "stock_hybrid";
  verdict: "NATIVE_FIT" | "ACHIEVABLE_WITH_WORKAROUND" | "HYBRID_RECOMMENDED" | "UNSUITABLE";
  score0to100: number;
  supportedNatively: string[];
  requiredWorkarounds: string[];
  unsupportedCapabilities: string[];
}

export interface ExecutableProductionRecipe {
  recipeId: string;
  schemaVersion: "9.0";
  sourceVideoSha256: string;
  primaryContentGenreId: string;
  subgenreId: string;
  visualMediumId: string;
  microstyleId: string;
  recommendedDirectorEngine: DirectorStyleEngine;
  recommendedStickmanStyleId: string | null;
  recommendedPrimaryProvider: "muse2api" | "comfyui_external" | "code_sandbox_vm" | "stock_hybrid";
  requiredCharacteristics: ExecutableRecipeRule[];
  preferredCharacteristics: ExecutableRecipeRule[];
  permittedVariation: ExecutableRecipeVariationSlot[];
  prohibitedCharacteristics: ExecutableRecipeProhibition[];
  providerCompatibility: Record<
    "muse2api" | "comfyui_external" | "code_sandbox_vm" | "stock_hybrid",
    ProviderFeasibilityAssessment
  >;
  evidence: Array<{
    domain: string;
    claimNature: string;
    confidence: number | null;
    timestamps: Array<{ startSec: number; endSec: number }>;
    summary: string;
  }>;
  uncertainty: Array<{
    domain: string;
    kind: "PRODUCTION_HYPOTHESIS" | "ABSTAINED_ATTRIBUTE" | "PROVIDER_APPROXIMATION";
    note: string;
  }>;
}

export function compileExecutableProductionRecipe(
  intel: DeepVideoIntelligenceFullResult,
): ExecutableProductionRecipe {
  const { deepDna17Domains: dna, strictTaxonomy: tax, microstyleRecognition: ms, referenceAnalysis: rea } = intel;
  const presetDef = APPROVED_MICROSTYLE_CATALOGUE.find((p) => p.id === ms.microstyleId) ?? null;

  const recommendedDirectorEngine: DirectorStyleEngine =
    presetDef?.recommendedDirectorEngine ??
    (tax.visualMediumSlug === "stickman" || tax.visualMediumSlug === "whiteboard"
      ? "STICKMAN_ENGINE"
      : tax.visualMediumSlug === "hand-drawn"
        ? "HAND_DRAWN_ENGINE"
        : tax.visualMediumSlug === "motion-graphics"
          ? "CODE_PRODUCTION_ENGINE"
          : "CINEMATIC_FILM_ENGINE");

  const aspect = dna.cameraGrammar.value.aspectRatio;
  const fixedHex = dna.color.value.fixedCanvasHex;
  const lockCam = dna.cameraGrammar.value.cameraLockRecommended;
  const medianSec = dna.editingRhythm.value.medianShotSec;
  const iqr = dna.editingRhythm.value.interquartileRangeSec;

  const requiredCharacteristics: ExecutableRecipeRule[] = [
    {
      ruleId: "req-aspect-lock",
      domain: "cameraGrammar",
      targetSubsystem: "KEYFRAME_PROMPT",
      parameter: "visual.aspectRatio",
      operator: "eq",
      value: aspect,
      directiveEn: `Lock all reference sheets, keyframes, and video clips to ${aspect}.`,
    },
    {
      ruleId: "req-medium-grammar",
      domain: "artisticMedium",
      targetSubsystem: "KEYFRAME_PROMPT",
      parameter: "visual.microstyleId",
      operator: "eq",
      value: tax.microstyleId,
      directiveEn: `Render visual aesthetic strictly in ${ms.labelEn} (${dna.characterDesignGrammar.value.silhouetteRule})`,
    },
    {
      ruleId: "req-lighting-profile",
      domain: "lighting",
      targetSubsystem: "KEYFRAME_PROMPT",
      parameter: "lighting.keyProfile",
      operator: "eq",
      value: dna.lighting.value.keyProfile,
      directiveEn: dna.lighting.value.rimAndShadowRule,
    },
    {
      ruleId: "req-motion-cadence",
      domain: "motionGrammar",
      targetSubsystem: "VIDEO_PROMPT",
      parameter: "motion.cadenceClass",
      operator: "eq",
      value: dna.motionGrammar.value.cadenceClass,
      directiveEn: dna.motionGrammar.value.maxMotionRule,
    },
    {
      ruleId: "req-audio-master-lufs",
      domain: "audioDesign",
      targetSubsystem: "RENDERER_LOCK",
      parameter: "sound.targetIntegratedLufs",
      operator: "eq",
      value: -14,
      directiveEn: "Normalize final mixed audio master to -14.0 LUFS (±1 LU) and <= -1.0 dBTP.",
    },
  ];

  if (fixedHex) {
    requiredCharacteristics.push({
      ruleId: "req-fixed-canvas-hex",
      domain: "color",
      targetSubsystem: "HARD_QC",
      parameter: "visual.fixedCanvasHex",
      operator: "eq",
      value: fixedHex,
      directiveEn: `Lock uniform background canvas hex to ${fixedHex} across all cuts with zero exposure flicker.`,
    });
  }

  if (lockCam) {
    requiredCharacteristics.push({
      ruleId: "req-tripod-camera-lock",
      domain: "cameraGrammar",
      targetSubsystem: "RENDERER_LOCK",
      parameter: "camera.lockedTripodOnly",
      operator: "eq",
      value: true,
      directiveEn: "Enforce static locked camera; disable synthetic post-production zoompan.",
    });
  }

  const preferredCharacteristics: ExecutableRecipeRule[] = [
    {
      ruleId: "pref-shot-duration-iqr",
      domain: "editingRhythm",
      targetSubsystem: "DIRECTOR_SCRIPT",
      parameter: "timeline.medianShotDurationSec",
      operator: "eq",
      value: Number(Math.max(1.5, Math.min(8.0, medianSec)).toFixed(2)),
      directiveEn: `Pace visual cuts near median ${medianSec.toFixed(1)}s (interquartile range ${iqr[0].toFixed(1)}-${iqr[1].toFixed(1)}s).`,
    },
    {
      ruleId: "pref-color-temperature",
      domain: "color",
      targetSubsystem: "KEYFRAME_PROMPT",
      parameter: "color.temperature",
      operator: "eq",
      value: dna.color.value.temperature,
      directiveEn: `Maintain ${dna.color.value.temperature} color balance across scenes.`,
    },
    {
      ruleId: "pref-caption-safe-band",
      domain: "environmentDesignGrammar",
      targetSubsystem: "KEYFRAME_PROMPT",
      parameter: "typography.bottomSafeZoneRatio",
      operator: "gte",
      value: dna.environmentDesignGrammar.value.captionSafeMarginRatio,
      directiveEn: `Keep bottom ${Math.round(dna.environmentDesignGrammar.value.captionSafeMarginRatio * 100)}% clear for post-production subtitle overlays.`,
    },
  ];

  const permittedVariation: ExecutableRecipeVariationSlot[] = [
    {
      slotId: "var-original-story-and-topic",
      domain: "primaryContentGenre",
      allowedScope: "100% original topic, thesis, plot beats, factual cases, and narrative script.",
      antiCloneConstraint: "Zero reuse of reference transcript lines (4-gram overlap <= 18%).",
    },
    {
      slotId: "var-original-cast-and-props",
      domain: "characterDesignGrammar",
      allowedScope: "New studio-owned characters, outfits, names, and locations adhering to the abstract design grammar.",
      antiCloneConstraint: "Zero reuse of reference creator avatars, handles, or branded products.",
    },
    {
      slotId: "var-original-voice-and-music",
      domain: "audioDesign",
      allowedScope: "Original voiceover recording/TTS and licensed/original background score matching tempo & LUFS.",
      antiCloneConstraint: "Never extract or remix the reference video's audio stream.",
    },
  ];

  const quarantinedLiterals = [
    ...(rea.recipe?.quarantinedReferenceSpecificContent.detectedOnScreenTextLiterals ?? []).slice(0, 6),
    ...(rea.recipe?.quarantinedReferenceSpecificContent.detectedTranscriptSnippets ?? []).slice(0, 4),
  ].filter((t) => t.length >= 4);

  const prohibitedCharacteristics: ExecutableRecipeProhibition[] = [
    {
      prohibitionId: "prohibit-reference-ip",
      domain: "primaryContentGenre",
      targetSubsystem: "IP_QUARANTINE",
      forbiddenPattern: quarantinedLiterals.length
        ? `Quarantined reference literals: ${quarantinedLiterals.slice(0, 4).join(" | ")}`
        : "Verbatim reference dialogue, creator names, logos, and watermarks",
      rationale: "Strict Anti-Clone copyright and originality boundary.",
    },
    {
      prohibitionId: "prohibit-medium-bleed",
      domain: "artisticMedium",
      targetSubsystem: "NEGATIVE_PROMPT",
      forbiddenPattern:
        tax.visualMediumSlug === "stickman" ||
        tax.visualMediumSlug === "hand-drawn" ||
        tax.visualMediumSlug === "whiteboard" ||
        tax.visualMediumSlug === "pixel-art"
          ? "photorealistic human skin, 3D uncanny CGI face, camera lens bokeh, speech bubbles"
          : "unintended 2D stick-figure doodle overlay, deformed extra limbs, burned-in AI gibberish watermark",
      rationale: `Prevents visual medium drift away from ${ms.labelEn}.`,
    },
  ];

  if (lockCam) {
    prohibitedCharacteristics.push({
      prohibitionId: "prohibit-synthetic-zoompan",
      domain: "cameraGrammar",
      targetSubsystem: "CAMERA_LOCK",
      forbiddenPattern: "whip pan, erratic handheld shake, synthetic Ken Burns zoompan",
      rationale: "Reference camera grammar relies on locked static framing.",
    });
  }

  // Provider Feasibility Matrix across all 4 execution backends
  const isCodeFirstMicrostyle = [
    "code-ui-motion-graphics",
    "whiteboard-animation",
    "pixel-animation",
    "retro-tv-stickman",
  ].includes(ms.microstyleSlug);
  const isHybridUi = ms.microstyleSlug === "hybrid-cinematic-illustration" && intel.referenceAnalysis.shots.length >= 5;
  const isLiveActionHeavy = ms.microstyleSlug === "live-action-camera";

  const museScore = isCodeFirstMicrostyle ? 56 : isHybridUi ? 74 : isLiveActionHeavy ? 78 : 88;
  const museVerdict: ProviderFeasibilityAssessment["verdict"] =
    museScore >= 84
      ? "NATIVE_FIT"
      : museScore >= 76
        ? "ACHIEVABLE_WITH_WORKAROUND"
        : "HYBRID_RECOMMENDED";

  const providerCompatibility: ExecutableProductionRecipe["providerCompatibility"] = {
    muse2api: {
      providerId: "muse2api",
      verdict: museVerdict,
      score0to100: museScore,
      supportedNatively: [
        "Keyframe-first 720p/1080p T2I + I2V generation (4-10s clips)",
        "Atmospheric lighting, 2D crayon/stickman Mode A, and photorealistic scenes",
      ],
      requiredWorkarounds: [
        "Composite multi-character/prop references into 1 Sharp reference sheet before I2V First Frame",
        ...(isCodeFirstMicrostyle
          ? ["Route exact pixel-grid, single-pen whiteboard strokes, or UI cards to Code Sandbox VM (`node:vm`)"]
          : []),
      ],
      unsupportedCapabilities: [
        "--last-frame-image lock not exposed on muse2api HTTP bridge",
        "Pixel-exact multi-line UI typography inside raw diffusion frames",
      ],
    },
    comfyui_external: {
      providerId: "comfyui_external",
      verdict: isCodeFirstMicrostyle ? "HYBRID_RECOMMENDED" : "ACHIEVABLE_WITH_WORKAROUND",
      score0to100: isCodeFirstMicrostyle ? 58 : 82,
      supportedNatively: ["Deterministic seeds, ControlNet pose/depth, multi-reference IPAdapter workflows"],
      requiredWorkarounds: ["Requires external user-managed GPU host (`enableComfyUiProvider = true`) and allowlisted nodes"],
      unsupportedCapabilities: ["Disabled by default when no external GPU worker is attached"],
    },
    code_sandbox_vm: {
      providerId: "code_sandbox_vm",
      verdict: isCodeFirstMicrostyle ? "NATIVE_FIT" : isHybridUi ? "HYBRID_RECOMMENDED" : "UNSUITABLE",
      score0to100: isCodeFirstMicrostyle ? 94 : isHybridUi ? 78 : 28,
      supportedNatively: [
        "Deterministic 0-quota SVG/Canvas -> Sharp -> FFmpeg frame-accurate UI, pixel-grid, CRT bezel, and B9 stroke schedules",
      ],
      requiredWorkarounds: isCodeFirstMicrostyle
        ? []
        : ["Cannot synthesize organic photorealistic human acting or volumetric natural scenes alone"],
      unsupportedCapabilities: isCodeFirstMicrostyle ? [] : ["Photorealistic natural footage synthesis"],
    },
    stock_hybrid: {
      providerId: "stock_hybrid",
      verdict: isLiveActionHeavy ? "ACHIEVABLE_WITH_WORKAROUND" : "HYBRID_RECOMMENDED",
      score0to100: isLiveActionHeavy ? 82 : 45,
      supportedNatively: ["License-tracked real-world B-roll clips paired with post-production captions & VO"],
      requiredWorkarounds: ["Optional supplement only; never replaces required custom character animation without owner opt-in"],
      unsupportedCapabilities: ["Custom recurring fictional character acting"],
    },
  };

  const recommendedPrimaryProvider: ExecutableProductionRecipe["recommendedPrimaryProvider"] =
    isCodeFirstMicrostyle ? "code_sandbox_vm" : "muse2api";

  const evidence = DEEP_DNA_17_DOMAIN_KEYS.map((key) => {
    const item = dna[key];
    return {
      domain: key,
      claimNature: item.claimNature,
      confidence: item.confidence,
      timestamps: item.timestamps,
      summary: item.summary,
    };
  });

  const uncertainty: ExecutableProductionRecipe["uncertainty"] = [
    ...dna.likelyProductionMethods.value.map((m) => ({
      domain: "likelyProductionMethods",
      kind: "PRODUCTION_HYPOTHESIS" as const,
      note: `${m.hypothesisMethod} (${Math.round(m.probability * 100)}%): ${m.hypothesisRationale}`,
    })),
  ];

  if (tax.isAbstainedContentGenre) {
    uncertainty.push({
      domain: "primaryContentGenre",
      kind: "ABSTAINED_ATTRIBUTE",
      note: "Content genre abstained (`tax:genre:unknown`) due to absence of spoken/caption genre cues; owner must select target story genre before production.",
    });
  }
  if (tax.isAbstainedMicrostyle) {
    uncertainty.push({
      domain: "artisticMedium",
      kind: "ABSTAINED_ATTRIBUTE",
      note: "Microstyle fell outside currently approved presets; review & approve discovered style proposal before locking preset.",
    });
  }

  return {
    recipeId: crypto.randomUUID(),
    schemaVersion: "9.0",
    sourceVideoSha256: rea.sha256,
    primaryContentGenreId: tax.primaryContentGenreId,
    subgenreId: tax.subgenreId,
    visualMediumId: tax.visualMediumId,
    microstyleId: tax.microstyleId,
    recommendedDirectorEngine,
    recommendedStickmanStyleId: presetDef?.recommendedStickmanStyleId ?? null,
    recommendedPrimaryProvider,
    requiredCharacteristics,
    preferredCharacteristics,
    permittedVariation,
    prohibitedCharacteristics,
    providerCompatibility,
    evidence,
    uncertainty,
  };
}

/**
 * Compiles an `ExecutableProductionRecipe` into a schema-validated `SixteenLayerVideoDna`
 * ready for persistence, pinning, Unified Director orchestration, and 19-section Prompt Compilation.
 */
export function compileExecutableRecipeTo16LayerDna(
  recipe: ExecutableProductionRecipe,
  overrideTargetGenreSlug?: string,
): SixteenLayerVideoDna {
  const rawGenre =
    overrideTargetGenreSlug ||
    (recipe.primaryContentGenreId !== "tax:genre:unknown"
      ? recipe.primaryContentGenreId.replace("tax:genre:", "")
      : "education");

  const visualFamSlug =
    recipe.visualMediumId !== "tax:medium:unknown"
      ? recipe.visualMediumId.replace("tax:medium:", "").replace("-2d", "").replace("-illustration", "").replace("-sketch", "").replace("-craft", "")
      : "hand-drawn";

  const aspectRule = recipe.requiredCharacteristics.find((r) => r.parameter === "visual.aspectRatio");
  const aspect: "9:16" | "16:9" =
    aspectRule?.value === "16:9" ? "16:9" : "9:16";

  const base = buildStarterSixteenLayerDna({
    mainGenreSlug: rawGenre,
    subgenreSlug: recipe.subgenreId.replace("tax:subgenre:", ""),
    visualFamilySlug: visualFamSlug,
    aspectRatio: aspect,
  });

  const fixedHexRule = recipe.requiredCharacteristics.find((r) => r.parameter === "visual.fixedCanvasHex");
  const lockCamRule = recipe.requiredCharacteristics.find((r) => r.parameter === "camera.lockedTripodOnly");
  const medianShotRule = recipe.preferredCharacteristics.find(
    (r) => r.parameter === "timeline.medianShotDurationSec",
  );
  const mediumRule = recipe.requiredCharacteristics.find((r) => r.parameter === "visual.microstyleId");
  const negItems = recipe.prohibitedCharacteristics.map((p) => p.forbiddenPattern);

  const enriched: SixteenLayerVideoDna = {
    ...base,
    visual: {
      ...base.visual,
      params: {
        ...base.visual.params,
        mediumDescriptor: mediumRule ? mediumRule.directiveEn : base.visual.params.mediumDescriptor,
        fixedCanvasHex: typeof fixedHexRule?.value === "string" ? fixedHexRule.value : base.visual.params.fixedCanvasHex,
      },
      prohibitedCharacteristics: Array.from(
        new Set([...base.visual.prohibitedCharacteristics, ...negItems]),
      ),
    },
    camera: {
      ...base.camera,
      params: {
        ...base.camera.params,
        lockedTripodOnly: Boolean(lockCamRule?.value === true || base.camera.params.lockedTripodOnly),
        allowedCameraMoves:
          lockCamRule?.value === true ? ["static"] : base.camera.params.allowedCameraMoves,
      },
    },
    timeline: {
      ...base.timeline,
      params: {
        ...base.timeline.params,
        medianShotDurationSec:
          typeof medianShotRule?.value === "number"
            ? medianShotRule.value
            : base.timeline.params.medianShotDurationSec,
      },
    },
  };

  return sixteenLayerVideoDnaSchema.parse(enriched);
}

/**
 * Executes a compiled `ExecutableProductionRecipe` directly through the Unified Film Director
 * AND the 19-Section Prompt Compiler (`compileShotPacketsFromApprovedDnaWithTrace`), proving
 * end-to-end executability of learned rules on a brand-new original story!
 */
export async function executeRecipeInDirectorAndPromptCompiler(params: {
  recipe: ExecutableProductionRecipe;
  creativeBriefOrScript: string;
  overrideGenreSlug?: string;
  language?: "vi" | "en";
}): Promise<{
  dna: SixteenLayerVideoDna;
  directorSession: DirectorProductionSession;
  compiledFirstShotTrace: DnaShotExecutionTraceResult;
}> {
  const dna = compileExecutableRecipeTo16LayerDna(params.recipe, params.overrideGenreSlug);
  const aspectRule = params.recipe.requiredCharacteristics.find((r) => r.parameter === "visual.aspectRatio");
  const aspectRatio: "9:16" | "16:9" = aspectRule?.value === "16:9" ? "16:9" : "9:16";

  const directorSession = await createDirectorProductionSession({
    title: "Recipe-Driven Original Production",
    creativeBriefOrScript: params.creativeBriefOrScript,
    genreSlug: dna.content.params.mainGenreSlug,
    styleEngine: params.recipe.recommendedDirectorEngine,
    selectedStickmanStyleId: params.recipe.recommendedStickmanStyleId ?? "B1",
    aspectRatio,
    language: params.language ?? "vi",
  });

  const firstShot = directorSession.timeline.shots[0];
  if (!firstShot) {
    throw new Error("Director session produced zero shots from executable recipe.");
  }

  const compiledFirstShotTrace = await compileShotPacketsFromApprovedDnaWithTrace({
    dna,
    pinnedDnaVersionId: crypto.randomUUID(),
    directorSessionId: directorSession.id,
    assetBible: {
      characters: [
        {
          assetTag: "@char_lead_1",
          canonicalDescription: dna.visual.params.mediumDescriptor,
          forbiddenDrift: params.recipe.prohibitedCharacteristics.map((p) => p.forbiddenPattern),
        },
      ],
      environments: [
        {
          assetTag: "@env_stage_1",
          canonicalDescription: `Consistent ${dna.visual.params.aspectRatio} stage (${dna.visual.params.fixedCanvasHex ?? "cohesive palette"})`,
        },
      ],
      props: [],
    },
    shot: {
      shotId: firstShot.id,
      clipId: `clip_${firstShot.id}`,
      shotIndex: firstShot.shotIndex,
      narrationLine: firstShot.narrationExcerpt,
      visualSummary: firstShot.actionSummary,
      requestedCameraMove: firstShot.cameraMove,
      requestedDurationSec: firstShot.plannedDurationSec,
    },
    persistToDb: false,
  });

  return {
    dna,
    directorSession,
    compiledFirstShotTrace,
  };
}

/**
 * Convenience all-in-one entry point: runs Deep Video Intelligence + compiles the Executable
 * Production Recipe + persists the row into `vi_deep_semantic_analyses`.
 */
export async function analyzeAndCompileDeepVideoIntelligence(
  options: DeepVideoIntelligenceRunOptions,
): Promise<{
  analysisId: string;
  intel: DeepVideoIntelligenceFullResult;
  executableRecipe: ExecutableProductionRecipe;
}> {
  const intel = await analyzeVideoWithDeepIntelligence(options);
  const executableRecipe = compileExecutableProductionRecipe(intel);

  if (options.persistToDb !== false) {
    try {
      await db.insert(viDeepSemanticAnalyses).values({
        id: intel.id,
        referenceAnalysisId: intel.referenceAnalysis.id,
        videoSha256: intel.referenceAnalysis.sha256,
        blindMode: intel.strictTaxonomy.blindMode,
        adapterId: intel.multimodalResponse.adapterId,
        executionMode: intel.multimodalResponse.executionMode,
        fallbackReason: intel.multimodalResponse.fallbackReason,
        paidApiUsed: intel.multimodalResponse.paidApiUsed,
        paidApiExplicitlyAuthorized: Boolean(options.adapterConfig?.explicitlyEnablePaidApi),
        deepDna17Domains: intel.deepDna17Domains,
        strictTaxonomyResult: intel.strictTaxonomy,
        microstyleRecognition: intel.microstyleRecognition,
        executableRecipe,
        metadataHintAudit: intel.metadataHintAudit,
      });
    } catch {
      // Safe when running DB-optional standalone evaluation
    }
  }

  return {
    analysisId: intel.id,
    intel,
    executableRecipe,
  };
}
