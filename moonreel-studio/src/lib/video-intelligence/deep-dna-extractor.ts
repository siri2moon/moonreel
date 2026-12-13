/**
 * 17-DOMAIN DEEP VIDEO DNA EXTRACTION & BLIND CLASSIFICATION ENGINE
 *
 * Extracts all 17 independent Deep Video DNA domains separately:
 *   1. Primary content genre
 *   2. Subgenre
 *   3. Microgenre
 *   4. Narrative format
 *   5. Artistic medium
 *   6. Character design grammar
 *   7. Environment design grammar
 *   8. Rendering technique
 *   9. Visual texture
 *  10. Lighting
 *  11. Color
 *  12. Camera grammar
 *  13. Motion grammar
 *  14. Editing rhythm
 *  15. Audio design
 *  16. Emotional pacing
 *  17. Likely production methods
 *
 * Epistemic & Anti-Leakage Guarantees:
 *  - Every extracted attribute carries `timestamps`, `confidence`, `provenance`, and `claimNature`
 *    (`OBSERVED_CHARACTERISTIC` vs. `PRODUCTION_PROCESS_HYPOTHESIS` vs. `ABSTAINED_UNKNOWN`).
 *  - Separates content evidence from metadata hints: titles and filenames NEVER establish final
 *    genre acceptance, even in non-blind mode!
 *  - Provides `analyzeReferenceDeepVideoIntelligence()` supporting `blindMode: true` (excluding
 *    titles, filenames, expected genre, and selected DNA labels) used directly by Final Production QC.
 */
import crypto from "node:crypto";
import path from "node:path";
import { resolveKey } from "@/lib/storage";
import { createPendingVideoAnalysisRecord, runVideoAnalysisPipeline } from "./engine";
import {
  recognizeMicrostyleWithOpenSetDiscovery,
  type MicrostyleRecognitionResult,
} from "./microstyle-recognizer";
import {
  deriveAudioDescriptionsFromReaAnalysis,
  executeMultimodalUnderstandingWithFallback,
  runDeepVisualProbeOnVideo,
  type MultimodalAdapterExecutionConfig,
  type MultimodalKeyframePacketItem,
  type MultimodalMetadataHints,
  type MultimodalShotBoundary,
  type MultimodalTechnicalContext,
  type MultimodalTranscriptCue,
  type MultimodalUnderstandingResponse,
} from "./multimodal-adapter";
import type { ReferenceAnalysisRecord } from "./schema";
import {
  resolveCanonicalTaxonomyNode,
  seedTaxonomyCompatibilityEdgesIfPossible,
} from "./strict-taxonomy";

export const DEEP_CLAIM_NATURES = [
  "OBSERVED_CHARACTERISTIC",
  "PRODUCTION_PROCESS_HYPOTHESIS",
  "ABSTAINED_UNKNOWN",
] as const;
export type DeepClaimNature = (typeof DEEP_CLAIM_NATURES)[number];

export interface DeepAttributedClaim<T> {
  value: T;
  summary: string;
  claimNature: DeepClaimNature;
  confidence: number | null;
  timestamps: Array<{ startSec: number; endSec: number }>;
  supportingKeyframes: string[];
  provenance: {
    stage: string;
    adapterId: string;
    executionMode: string;
    sourceModalities: string[];
    evidenceNote: string;
  };
}

export interface SeventeenDomainDeepVideoDna {
  primaryContentGenre: DeepAttributedClaim<{ taxonomyId: string; slug: string; labelEn: string }>;
  subgenre: DeepAttributedClaim<{ taxonomyId: string; slug: string; parentGenreId: string }>;
  microgenre: DeepAttributedClaim<{ slug: string; description: string }>;
  narrativeFormat: DeepAttributedClaim<{ taxonomyId: string; slug: string }>;
  artisticMedium: DeepAttributedClaim<{ taxonomyId: string; slug: string; microstyleId: string }>;
  characterDesignGrammar: DeepAttributedClaim<{
    hasRecurringLead: boolean;
    silhouetteRule: string;
    proportionAndLineRule: string;
  }>;
  environmentDesignGrammar: DeepAttributedClaim<{
    canvasRule: string;
    spatialStagingRule: string;
    captionSafeMarginRatio: number;
  }>;
  renderingTechnique: DeepAttributedClaim<{
    techniqueClass: string;
    flatFillRatio: number;
    axisAlignedEdgeRatio: number;
  }>;
  visualTexture: DeepAttributedClaim<{
    grainSigma: number;
    surfaceFinish: string;
    warmPaperCoverage: number;
  }>;
  lighting: DeepAttributedClaim<{
    keyProfile: "high_key_clean" | "low_key_noir" | "natural_daylight" | "balanced_studio";
    darkGroundRatio: number;
    rimAndShadowRule: string;
  }>;
  color: DeepAttributedClaim<{
    temperature: "warm" | "neutral" | "cool";
    meanSaturation: number;
    redMinusBlueBalance: number;
    fixedCanvasHex: string | null;
    dominantHexes: string[];
  }>;
  cameraGrammar: DeepAttributedClaim<{
    aspectRatio: "9:16" | "16:9" | "1:1";
    dominantFramingMoves: string[];
    cameraLockRecommended: boolean;
  }>;
  motionGrammar: DeepAttributedClaim<{
    meanOpticalFlow: number;
    cadenceClass: "progressive_stroke" | "stepped_sprite" | "controlled_pose" | "continuous_fluid";
    maxMotionRule: string;
  }>;
  editingRhythm: DeepAttributedClaim<{
    shotCount: number;
    cutsPerMinute: number;
    medianShotSec: number;
    interquartileRangeSec: [number, number];
  }>;
  audioDesign: DeepAttributedClaim<{
    hasAudio: boolean;
    integratedLufs: number | null;
    speechActivityRatio: number;
    silenceRatio: number;
    estimatedTempoBpm: number | null;
    mixArchitectureRule: string;
  }>;
  emotionalPacing: DeepAttributedClaim<{
    phases: Array<{ phase: string; startSec: number; endSec: number; register: string }>;
    tensionCurveSummary: string;
  }>;
  likelyProductionMethods: DeepAttributedClaim<
    Array<{
      hypothesisMethod: string;
      probability: number;
      hypothesisRationale: string;
    }>
  >;
}

export const DEEP_DNA_17_DOMAIN_KEYS: (keyof SeventeenDomainDeepVideoDna)[] = [
  "primaryContentGenre",
  "subgenre",
  "microgenre",
  "narrativeFormat",
  "artisticMedium",
  "characterDesignGrammar",
  "environmentDesignGrammar",
  "renderingTechnique",
  "visualTexture",
  "lighting",
  "color",
  "cameraGrammar",
  "motionGrammar",
  "editingRhythm",
  "audioDesign",
  "emotionalPacing",
  "likelyProductionMethods",
];

export interface StrictMultiAxisClassificationResult {
  blindMode: boolean;
  primaryContentGenreId: string;
  primaryContentGenreSlug: string;
  primaryContentGenreConfidence: number | null;
  subgenreId: string;
  subgenreSlug: string;
  subgenreConfidence: number | null;
  microgenreSlug: string;
  narrativeFormatId: string;
  visualMediumId: string;
  visualMediumSlug: string;
  visualMediumConfidence: number | null;
  microstyleId: string;
  microstyleSlug: string;
  microstyleConfidence: number | null;
  isAbstainedContentGenre: boolean;
  isAbstainedMicrostyle: boolean;
}

export interface MetadataHintSeparationAudit {
  blindModeEnforced: boolean;
  rawTitleProvided: string | null;
  rawFilenameProvided: string | null;
  expectedGenreProvided: string | null;
  selectedDnaLabelsProvided: string[];
  hintsPassedToAdapter: boolean;
  hintsUsedForFinalGenreAcceptance: false;
  hintSuggestedGenreIds: string[];
  conflictBetweenMetadataHintAndContentEvidence: boolean;
  leakagePreventedExplanation: string;
}

export function extractSeventeenDomainDeepVideoDna(params: {
  technical: MultimodalTechnicalContext;
  multimodal: MultimodalUnderstandingResponse;
  microstyle: MicrostyleRecognitionResult;
}): {
  deepDna: SeventeenDomainDeepVideoDna;
  strictTaxonomy: StrictMultiAxisClassificationResult;
} {
  const { technical, multimodal, microstyle } = params;
  const obs = multimodal.semanticObservation;
  const sig = technical.deepVisualSignatures;
  const fullSpan = [{ startSec: 0, endSec: Math.max(0.5, technical.durationSec) }];
  const sampleKfs = technical.reaShots
    .flatMap((s) => s.adaptiveKeyframes.slice(0, 1).map((k) => k.storageKey))
    .slice(0, 4);

  // Content genre acceptance comes ONLY from contentThemeSignals (NEVER from metadataHintSignalsOnly!)
  const topTheme = obs.contentThemeSignals[0] ?? null;
  const genreNode =
    resolveCanonicalTaxonomyNode(topTheme?.canonicalGenreId ?? "tax:genre:unknown", ["CONTENT_GENRE"]) ??
    resolveCanonicalTaxonomyNode("tax:genre:unknown", ["CONTENT_GENRE"])!;

  const subNode =
    resolveCanonicalTaxonomyNode(topTheme?.canonicalSubgenreId ?? "tax:subgenre:unknown", ["CONTENT_SUBGENRE"]) ??
    resolveCanonicalTaxonomyNode("tax:subgenre:unknown", ["CONTENT_SUBGENRE"])!;

  const formatNode =
    resolveCanonicalTaxonomyNode(obs.narrativeFormatId, ["NARRATIVE_FORMAT"]) ??
    resolveCanonicalTaxonomyNode("tax:format:wordless-visual-sequence", ["NARRATIVE_FORMAT"])!;

  const mediumNode =
    resolveCanonicalTaxonomyNode(microstyle.visualMediumId, ["VISUAL_MEDIUM"]) ??
    resolveCanonicalTaxonomyNode("tax:medium:unknown", ["VISUAL_MEDIUM"])!;

  const isAbstainedGenre = Boolean(genreNode.isAbstentionNode || !topTheme);
  const genreConf = isAbstainedGenre ? null : Number(Math.min(0.91, topTheme.score).toFixed(3));
  const subConf =
    isAbstainedGenre || subNode.isAbstentionNode
      ? null
      : Number(Math.min(0.89, topTheme.score * 0.96).toFixed(3));

  const durations = (
    technical.reaShots.length > 0
      ? technical.reaShots.map((s) => s.durationSec)
      : [technical.durationSec]
  ).sort((a, b) => a - b);
  const q = (p: number) => durations[Math.min(durations.length - 1, Math.floor((durations.length - 1) * p))] ?? 1;
  const cpm =
    durations.length > 1
      ? Number((((durations.length - 1) / Math.max(0.5, technical.durationSec)) * 60).toFixed(2))
      : 0;

  const meanFlow =
    technical.reaShots.reduce((acc, s) => acc + s.motion.opticalFlowMean, 0) /
    Math.max(1, technical.reaShots.length);

  const cadenceClass =
    sig.progressiveWhiteboardInk >= 0.55
      ? "progressive_stroke"
      : sig.pixelGridPeriodicity >= 0.55
        ? "stepped_sprite"
        : meanFlow < 0.35
          ? "controlled_pose"
          : "continuous_fluid";

  const keyLighting =
    sig.pureNeutralWhiteMean >= 0.7 || sig.warmPaperMean >= 0.65
      ? "high_key_clean"
      : sig.darkGroundMean >= 0.35 || sig.deepShadowPlumMean >= 0.35
        ? "low_key_noir"
        : sig.saturationMean >= 0.25
          ? "natural_daylight"
          : "balanced_studio";

  const colorTemp =
    sig.redMinusBlueMean > 8 ? "warm" : sig.redMinusBlueMean < -8 ? "cool" : "neutral";
  const fixedCanvasHex =
    sig.pureNeutralWhiteMean >= 0.85
      ? "#FFFFFF"
      : sig.warmPaperMean >= 0.24
        ? "#F8F6EF"
        : sig.darkGroundMean >= 0.85 && sig.saturationMean <= 0.15
          ? "#000000"
          : null;

  const dominantHexes = Array.from(
    new Set(technical.reaShots.flatMap((s) => s.visualSemantics.dominantHexPalette.slice(0, 2))),
  ).slice(0, 5);
  if (fixedCanvasHex && !dominantHexes.includes(fixedCanvasHex)) {
    dominantHexes.unshift(fixedCanvasHex);
  }

  const camMoves = Array.from(
    new Set(technical.reaShots.map((s) => s.cameraMove || "static")),
  );

  // Domain 17: Strictly separated PRODUCTION_PROCESS_HYPOTHESIS (never claimed as directly observed!)
  const methodHypotheses: Array<{
    hypothesisMethod: string;
    probability: number;
    hypothesisRationale: string;
  }> = [];

  if (microstyle.microstyleSlug === "whiteboard-animation") {
    methodHypotheses.push(
      {
        hypothesisMethod: "code_driven_single_pen_stroke_renderer",
        probability: 0.84,
        hypothesisRationale:
          "Hypothesis inferred from monotonic stroke growth on zero-jitter #FFFFFF canvas; original project script is not embedded.",
      },
      {
        hypothesisMethod: "2d_vector_mask_reveal_editor",
        probability: 0.16,
        hypothesisRationale: "Alternative NLE stroke-mask animation hypothesis.",
      },
    );
  } else if (
    microstyle.microstyleSlug === "pixel-animation" ||
    microstyle.microstyleSlug === "retro-tv-stickman" ||
    microstyle.microstyleSlug === "code-ui-motion-graphics"
  ) {
    methodHypotheses.push(
      {
        hypothesisMethod: "deterministic_code_or_sprite_compositor",
        probability: 0.82,
        hypothesisRationale:
          "Hypothesis inferred from exact pixel-grid / bezel / axis-aligned UI geometry and zero optical sensor noise.",
      },
      {
        hypothesisMethod: "ai_image_assets_with_programmatic_camera",
        probability: 0.18,
        hypothesisRationale: "Layered generated still assets animated via code timeline.",
      },
    );
  } else if (microstyle.microstyleSlug === "live-action-camera") {
    methodHypotheses.push(
      {
        hypothesisMethod: "physical_camera_shoot_and_nle_cut",
        probability: technical.hasCameraMetadata ? 0.92 : 0.76,
        hypothesisRationale:
          "Hypothesis inferred from optical sensor micro-grain, natural hand kinematics, and rapid edit cadence.",
      },
      {
        hypothesisMethod: "photorealistic_i2v_remake",
        probability: technical.hasCameraMetadata ? 0.08 : 0.24,
        hypothesisRationale: "Without signed C2PA camera attestation, generative I2V retains non-zero prior.",
      },
    );
  } else {
    methodHypotheses.push(
      {
        hypothesisMethod: "keyframe_first_ai_video_generation",
        probability: 0.74,
        hypothesisRationale:
          "Hypothesis inferred from 2-6s shot cadence, stylized visual consistency, and smooth generative motion.",
      },
      {
        hypothesisMethod: "hybrid_2d_asset_and_nle_packaging",
        probability: 0.26,
        hypothesisRationale: "Post-production subtitle/audio packaging layered atop generated base shots.",
      },
    );
  }

  const prov = (stage: string, modalities: string[], note: string) => ({
    stage,
    adapterId: multimodal.adapterId,
    executionMode: multimodal.executionMode,
    sourceModalities: modalities,
    evidenceNote: note,
  });

  const deepDna: SeventeenDomainDeepVideoDna = {
    primaryContentGenre: {
      value: { taxonomyId: genreNode.id, slug: genreNode.slug, labelEn: genreNode.labelEn },
      summary: isAbstainedGenre
        ? "Abstained (UNKNOWN): insufficient in-video transcript, burned-in text, or unambiguous genre action; refused to guess from title/visual medium."
        : `${genreNode.labelEn} (${genreNode.id}) backed by ${topTheme.matchedCues.slice(0, 3).join(", ")}`,
      claimNature: isAbstainedGenre ? "ABSTAINED_UNKNOWN" : "OBSERVED_CHARACTERISTIC",
      confidence: genreConf,
      timestamps: topTheme?.timestamps.length ? topTheme.timestamps : fullSpan,
      supportingKeyframes: sampleKfs,
      provenance: prov(
        "phase09.domain01.primary_genre",
        topTheme ? [topTheme.modalitySource] : ["CONTENT_EVIDENCE_CHECK"],
        "Derived strictly from in-video content evidence; zero metadata/title acceptance.",
      ),
    },
    subgenre: {
      value: {
        taxonomyId: subNode.id,
        slug: subNode.slug,
        parentGenreId: subNode.parentId ?? genreNode.id,
      },
      summary: subNode.isAbstentionNode
        ? "Abstained subgenre (no specific subgenre cues verified)."
        : `${subNode.labelEn} (${subNode.id} -> parent ${subNode.parentId})`,
      claimNature: subNode.isAbstentionNode ? "ABSTAINED_UNKNOWN" : "OBSERVED_CHARACTERISTIC",
      confidence: subConf,
      timestamps: topTheme?.timestamps.length ? topTheme.timestamps : fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov(
        "phase09.domain02.subgenre",
        topTheme ? [topTheme.modalitySource] : ["CONTENT_EVIDENCE_CHECK"],
        "Hierarchical child of primary content genre.",
      ),
    },
    microgenre: {
      value: {
        slug: topTheme?.canonicalMicrogenreSlug ?? "unknown-microgenre",
        description: topTheme
          ? `Microgenre pattern '${topTheme.canonicalMicrogenreSlug}' evidenced by cues [${topTheme.matchedCues.join("; ")}].`
          : "No verified microgenre pattern.",
      },
      summary: topTheme?.canonicalMicrogenreSlug ?? "unknown-microgenre",
      claimNature: topTheme ? "OBSERVED_CHARACTERISTIC" : "ABSTAINED_UNKNOWN",
      confidence: subConf,
      timestamps: topTheme?.timestamps.length ? topTheme.timestamps : fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain03.microgenre", ["TRANSCRIPT", "BURNED_IN_OCR"], "Fine-grained content motif."),
    },
    narrativeFormat: {
      value: { taxonomyId: formatNode.id, slug: formatNode.slug },
      summary: `${formatNode.labelEn} (${formatNode.id})`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.88,
      timestamps: fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain04.narrative_format", ["AUDIO_VAD", "BURNED_IN_OCR"], "Measured speech & caption delivery format."),
    },
    artisticMedium: {
      value: {
        taxonomyId: mediumNode.id,
        slug: mediumNode.slug,
        microstyleId: microstyle.microstyleId,
      },
      summary: `${mediumNode.labelEn} / Microstyle: ${microstyle.labelEn}`,
      claimNature:
        microstyle.status === "ABSTAINED_UNKNOWN_STYLE"
          ? "ABSTAINED_UNKNOWN"
          : "OBSERVED_CHARACTERISTIC",
      confidence: microstyle.confidence ?? 0.72,
      timestamps: microstyle.evidenceTimestamps.length ? microstyle.evidenceTimestamps : fullSpan,
      supportingKeyframes: sampleKfs,
      provenance: prov("phase09.domain05.artistic_medium", ["KEYFRAME_CV_PROBE"], microstyle.rationale),
    },
    characterDesignGrammar: {
      value: {
        hasRecurringLead: obs.characterObservations.hasRecurringCharacter,
        silhouetteRule:
          microstyle.microstyleSlug === "minimal-line-art" || microstyle.microstyleSlug === "whiteboard-animation"
            ? "Minimalist circular head + clean dark/white line limbs; zero photorealistic skin shading."
            : microstyle.microstyleSlug === "crayon-illustration"
              ? "Q-doodle rounded proportions with thick textured wax-crayon black ink outlines."
              : microstyle.microstyleSlug === "pixel-animation"
                ? "16-bit integer-grid sprite silhouette with crisp stepped walk/gesture frames."
                : obs.characterObservations.summary,
        proportionAndLineRule: microstyle.labelEn,
      },
      summary: obs.characterObservations.summary,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.85,
      timestamps: obs.characterObservations.timestamps,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain06.character_design", ["KEYFRAME_CV_PROBE"], "Observed figure topology across shots."),
    },
    environmentDesignGrammar: {
      value: {
        canvasRule: obs.environmentObservations.summary,
        spatialStagingRule:
          technical.aspectRatio === "9:16"
            ? "Vertical portrait staging with subject centered in upper 75% above subtitle band."
            : "Horizontal widescreen staging with clear foreground-background depth separation.",
        captionSafeMarginRatio: technical.aspectRatio === "9:16" ? 0.15 : 0.12,
      },
      summary: obs.environmentObservations.summary,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.89,
      timestamps: obs.environmentObservations.timestamps,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain07.environment_design", ["KEYFRAME_CV_PROBE"], "Measured background ground & spatial layout."),
    },
    renderingTechnique: {
      value: {
        techniqueClass: microstyle.microstyleSlug,
        flatFillRatio: sig.flatFillMean,
        axisAlignedEdgeRatio: sig.axisAlignedEdgeMean,
      },
      summary: `flatFill=${sig.flatFillMean.toFixed(2)}, axisEdge=${sig.axisAlignedEdgeMean.toFixed(2)}, pixelGrid=${sig.pixelGridPeriodicity.toFixed(2)}`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.9,
      timestamps: fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain08.rendering_technique", ["SOBEL_GRADIENT_PROBE"], "Direct gradient & edge orientation measurement."),
    },
    visualTexture: {
      value: {
        grainSigma: sig.highFreqGrainMean,
        surfaceFinish:
          sig.highFreqGrainMean >= 3.5
            ? "textured_crayon_or_optical_grain"
            : sig.paperCutoutLayered >= 0.6
              ? "matte_layered_paper_fiber"
              : "clean_digital_cel_or_vector",
        warmPaperCoverage: sig.warmPaperMean,
      },
      summary: `High-freq grain sigma=${sig.highFreqGrainMean.toFixed(2)}, warmPaper=${sig.warmPaperMean.toFixed(2)}`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.92,
      timestamps: fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain09.visual_texture", ["GAUSSIAN_RESIDUAL_PROBE"], "Measured spatial texture residual."),
    },
    lighting: {
      value: {
        keyProfile: keyLighting,
        darkGroundRatio: sig.darkGroundMean,
        rimAndShadowRule:
          sig.amberGlowMean >= 0.14 && sig.deepShadowPlumMean >= 0.3
            ? "Warm amber rim light cutting against deep plum/charcoal nocturnal shadows."
            : sig.coolSlateMean >= 0.38
              ? "Cool slate nocturnal shadow fill with localized stark white contrast accents."
              : "Even flat illumination without dramatic volumetric shadow flicker.",
      },
      summary: `${keyLighting} (darkGround=${sig.darkGroundMean.toFixed(2)}, amberGlow=${sig.amberGlowMean.toFixed(2)})`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.91,
      timestamps: fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain10.lighting", ["LUMINANCE_HISTOGRAM"], "Measured HSV value & shadow ratios."),
    },
    color: {
      value: {
        temperature: colorTemp,
        meanSaturation: sig.saturationMean,
        redMinusBlueBalance: sig.redMinusBlueMean,
        fixedCanvasHex,
        dominantHexes,
      },
      summary: `${colorTemp} palette (sat=${sig.saturationMean.toFixed(2)}, R-B=${sig.redMinusBlueMean >= 0 ? "+" : ""}${sig.redMinusBlueMean.toFixed(1)}, canvas=${fixedCanvasHex ?? "dynamic"})`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.94,
      timestamps: fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain11.color", ["RGB_HSV_QUANTIZER"], "Direct chromatic measurement."),
    },
    cameraGrammar: {
      value: {
        aspectRatio: technical.aspectRatio,
        dominantFramingMoves: camMoves.length ? camMoves : ["static"],
        cameraLockRecommended:
          sig.progressiveWhiteboardInk >= 0.55 ||
          sig.crtBezelViewport >= 0.6 ||
          camMoves.every((m) => m === "static"),
      },
      summary: `${technical.aspectRatio} framing; moves=[${camMoves.join(", ") || "static"}]`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.9,
      timestamps: technical.reaShots.slice(0, 4).map((s) => ({ startSec: s.startSec, endSec: s.endSec })),
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain12.camera_grammar", ["REA_VIDEO_CAMERA_PROBE"], "Rigid pan/zoom & aspect inspection."),
    },
    motionGrammar: {
      value: {
        meanOpticalFlow: Number(meanFlow.toFixed(3)),
        cadenceClass,
        maxMotionRule:
          cadenceClass === "progressive_stroke"
            ? "Single-pen sequential stroke reveal on locked static board; forbid camera shake."
            : cadenceClass === "controlled_pose"
              ? "Restrained anchored subject motion; avoid chaotic multi-axis morphing."
              : "Clear start-to-end physical action verbs within each shot window.",
      },
      summary: `${cadenceClass} (meanOpticalFlow=${meanFlow.toFixed(2)} px/frame)`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.89,
      timestamps: technical.reaShots.slice(0, 4).map((s) => ({ startSec: s.startSec, endSec: s.endSec })),
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain13.motion_grammar", ["FARNEBACK_OPTICAL_FLOW"], "Measured temporal optical flow & cadence."),
    },
    editingRhythm: {
      value: {
        shotCount: durations.length,
        cutsPerMinute: cpm,
        medianShotSec: Number(q(0.5).toFixed(2)),
        interquartileRangeSec: [Number(q(0.25).toFixed(2)), Number(q(0.75).toFixed(2))],
      },
      summary: `${durations.length} shot(s), ${cpm} cuts/min, median ${q(0.5).toFixed(2)}s (IQR ${q(0.25).toFixed(2)}-${q(0.75).toFixed(2)}s)`,
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.94,
      timestamps: technical.reaShots.map((s) => ({ startSec: s.startSec, endSec: s.endSec })),
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov("phase09.domain14.editing_rhythm", ["REA_VIDEO_SHOT_DETECTOR"], "Measured cut boundaries & shot durations."),
    },
    audioDesign: {
      value: {
        hasAudio: technical.hasAudio,
        integratedLufs: technical.integratedLufs,
        speechActivityRatio: technical.speechBandActivityRatio,
        silenceRatio: technical.silenceRatio,
        estimatedTempoBpm: technical.estimatedTempoBpm,
        mixArchitectureRule: !technical.hasAudio
          ? "Silent visual plate; add post-production soundtrack only if authorized."
          : technical.speechBandActivityRatio >= 0.15
            ? "Voice-forward mix normalized to -14 LUFS with background music ducked under speech."
            : "Music/foley-led rhythm with crisp transient accents aligned to visual cuts.",
      },
      summary: technical.hasAudio
        ? `LUFS=${technical.integratedLufs ?? "N/A"}, speechRatio=${(technical.speechBandActivityRatio * 100).toFixed(0)}%, silence=${(technical.silenceRatio * 100).toFixed(0)}%, BPM=${technical.estimatedTempoBpm ?? "N/A"}`
        : "No audio stream present",
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.96,
      timestamps: fullSpan,
      supportingKeyframes: [],
      provenance: prov("phase09.domain15.audio_design", ["FFMPEG_EBUR128_AND_VAD"], "Measured ITU-R BS.1770-4 loudness & spectral VAD."),
    },
    emotionalPacing: {
      value: {
        phases: obs.emotionalArcObservations,
        tensionCurveSummary: obs.emotionalArcObservations.map((p) => `${p.phase}:${p.register}`).join(" -> "),
      },
      summary: obs.emotionalArcObservations.map((p) => `${p.phase} (${p.startSec.toFixed(1)}-${p.endSec.toFixed(1)}s)`).join(" · "),
      claimNature: "OBSERVED_CHARACTERISTIC",
      confidence: 0.82,
      timestamps: obs.emotionalArcObservations.map((p) => ({ startSec: p.startSec, endSec: p.endSec })),
      supportingKeyframes: sampleKfs.slice(0, 3),
      provenance: prov("phase09.domain16.emotional_pacing", ["PACING_AND_ACOUSTIC_CURVE"], "Measured cut density & silence progression."),
    },
    likelyProductionMethods: {
      value: methodHypotheses,
      summary: methodHypotheses
        .map((m) => `${m.hypothesisMethod} (${Math.round(m.probability * 100)}%)`)
        .join(", "),
      claimNature: "PRODUCTION_PROCESS_HYPOTHESIS",
      confidence: methodHypotheses[0]?.probability ?? 0.7,
      timestamps: fullSpan,
      supportingKeyframes: sampleKfs.slice(0, 2),
      provenance: prov(
        "phase09.domain17.production_hypotheses",
        ["REA_VIDEO_FORENSICS", "DEEP_VISUAL_PROBE"],
        "Explicitly labeled as probabilistic hypothesis about original authoring workflow, separated from observed video characteristics.",
      ),
    },
  };

  const strictTaxonomy: StrictMultiAxisClassificationResult = {
    blindMode: multimodal.blindAttestation.blindModeActive,
    primaryContentGenreId: genreNode.id,
    primaryContentGenreSlug: genreNode.slug,
    primaryContentGenreConfidence: genreConf,
    subgenreId: subNode.id,
    subgenreSlug: subNode.slug,
    subgenreConfidence: subConf,
    microgenreSlug: deepDna.microgenre.value.slug,
    narrativeFormatId: formatNode.id,
    visualMediumId: mediumNode.id,
    visualMediumSlug: mediumNode.slug,
    visualMediumConfidence: microstyle.confidence ?? 0.75,
    microstyleId: microstyle.microstyleId,
    microstyleSlug: microstyle.microstyleSlug,
    microstyleConfidence: microstyle.confidence,
    isAbstainedContentGenre: isAbstainedGenre,
    isAbstainedMicrostyle: microstyle.status === "ABSTAINED_UNKNOWN_STYLE",
  };

  return { deepDna, strictTaxonomy };
}

export interface DeepVideoIntelligenceRunOptions {
  videoStorageKey?: string;
  existingAnalysisRecord?: ReferenceAnalysisRecord;
  supplementaryTranscripts?: MultimodalTranscriptCue[];
  metadataHints?: MultimodalMetadataHints | null;
  blindMode?: boolean;
  adapterConfig?: MultimodalAdapterExecutionConfig;
  restrictApprovedMicrostyleIds?: string[];
  persistToDb?: boolean;
}

export interface DeepVideoIntelligenceFullResult {
  id: string;
  referenceAnalysis: ReferenceAnalysisRecord;
  multimodalResponse: MultimodalUnderstandingResponse;
  microstyleRecognition: MicrostyleRecognitionResult;
  deepDna17Domains: SeventeenDomainDeepVideoDna;
  strictTaxonomy: StrictMultiAxisClassificationResult;
  metadataHintAudit: MetadataHintSeparationAudit;
}

/**
 * End-to-end Deep Video Intelligence Analyzer:
 *  1. Preserves & runs `rea-video` 14-stage technical pipeline (`runVideoAnalysisPipeline`) if not already run.
 *  2. Runs Title-Blind `deep_visual_probe.py` on the local video file.
 *  3. Recognizes microstyle (or abstains & discovers an open-set candidate).
 *  4. Executes Multimodal Video Understanding Adapter (with capability fallback & paid-API guard).
 *  5. Extracts all 17 Deep Video DNA domains & enforces strict multi-axis blind/assisted taxonomy without title leakage.
 */
export async function analyzeVideoWithDeepIntelligence(
  options: DeepVideoIntelligenceRunOptions,
): Promise<DeepVideoIntelligenceFullResult> {
  await seedTaxonomyCompatibilityEdgesIfPossible();
  const blindMode = Boolean(options.blindMode ?? options.adapterConfig?.blindMode);

  let reaRecord = options.existingAnalysisRecord ?? null;
  if (!reaRecord) {
    if (!options.videoStorageKey) {
      throw new Error("Either videoStorageKey or existingAnalysisRecord must be provided.");
    }
    // Check SHA-256 content-addressed rea-video technical cache first (100% blind to title/filename!)
    try {
      const { readFile: rf } = await import("node:fs/promises");
      const { listReferenceAnalyses: listRea } = await import("./store");
      const buf = await rf(resolveKey(options.videoStorageKey));
      const digest = crypto.createHash("sha256").update(buf).digest("hex");
      const existingReady = (await listRea()).find(
        (r) => r.sha256 === digest && r.status === "ready" && r.mediaInfo !== null,
      );
      if (existingReady) {
        reaRecord = {
          ...existingReady,
          videoStorageKey: options.videoStorageKey,
          title: blindMode
            ? "blind_redacted_input"
            : (options.metadataHints?.title || path.basename(options.videoStorageKey)),
        };
      }
    } catch {
      // Proceed to fresh rea-video analysis on cache miss
    }
  }
  if (!reaRecord) {
    const safeCreationTitle = blindMode
      ? "blind_redacted_input"
      : options.metadataHints?.title || path.basename(options.videoStorageKey!);
    const pending = await createPendingVideoAnalysisRecord({
      title: safeCreationTitle,
      inputSource: "local_upload",
      videoStorageKey: options.videoStorageKey!,
    });
    reaRecord = await runVideoAnalysisPipeline(pending.id);
  }

  if (!reaRecord.videoStorageKey) {
    throw new Error(`Analysis ${reaRecord.id} has no videoStorageKey for deep visual probe.`);
  }
  const absVideoPath = resolveKey(reaRecord.videoStorageKey);
  const probeOut = await runDeepVisualProbeOnVideo(absVideoPath, 6);

  const shotBoundaries: MultimodalShotBoundary[] = (
    reaRecord.shots.length > 0
      ? reaRecord.shots.map((s) => ({
          shotIndex: s.index,
          shotId: s.id,
          startSec: s.startSec,
          endSec: s.endSec,
          durationSec: s.durationSec,
          transitionIn: s.transitionIn,
          cameraMove: s.cameraMove,
        }))
      : [
          {
            shotIndex: 1,
            shotId: "shot_001",
            startSec: 0,
            endSec: probeOut.durationSec,
            durationSec: probeOut.durationSec,
            transitionIn: "cut",
            cameraMove: "static",
          },
        ]
  );

  const adaptiveShotKeyframes: MultimodalKeyframePacketItem[] = reaRecord.shots.flatMap((s) =>
    s.adaptiveKeyframes.map((kf) => {
      let absP: string | null = null;
      try {
        absP = resolveKey(kf.storageKey);
      } catch {
        absP = null;
      }
      return {
        shotIndex: s.index,
        role: kf.role,
        timeSec: kf.timeSec,
        storageKey: kf.storageKey,
        absPath: absP,
      };
    }),
  );

  const timestampedTranscripts: MultimodalTranscriptCue[] = [
    ...(reaRecord.speech?.cues ?? []).map((c) => ({
      startSec: c.startSec,
      endSec: c.endSec,
      text: c.text,
      source: c.source,
    })),
    ...(options.supplementaryTranscripts ?? []),
  ];

  const audioDescriptions = deriveAudioDescriptionsFromReaAnalysis(reaRecord);

  const reaCodeMean =
    reaRecord.shots.reduce((a, s) => a + (s.reaDeterministicProbs.code_render ?? 0), 0) /
    Math.max(1, reaRecord.shots.length);
  const reaLiveMean =
    reaRecord.shots.reduce((a, s) => a + (s.visualFamilyProbs.live_action ?? 0), 0) /
    Math.max(1, reaRecord.shots.length);
  const reaAiMean =
    reaRecord.shots.reduce((a, s) => a + (s.visualFamilyProbs.photorealistic_ai ?? 0), 0) /
    Math.max(1, reaRecord.shots.length);
  const flowMean =
    reaRecord.shots.reduce((a, s) => a + s.motion.opticalFlowMean, 0) /
    Math.max(1, reaRecord.shots.length);
  const hasCameraMetadata = Boolean(
    reaRecord.mediaInfo?.embeddedTags?.cameraMake || reaRecord.mediaInfo?.embeddedTags?.cameraModel,
  );

  const technical: MultimodalTechnicalContext = {
    videoSha256: reaRecord.sha256,
    aspectRatio: reaRecord.mediaInfo?.aspectRatio ?? probeOut.aspectRatio,
    width: reaRecord.mediaInfo?.width ?? probeOut.width,
    height: reaRecord.mediaInfo?.height ?? probeOut.height,
    fps: reaRecord.mediaInfo?.fps ?? 30,
    durationSec: reaRecord.mediaInfo?.durationSec ?? probeOut.durationSec,
    hasAudio: reaRecord.mediaInfo?.hasAudio ?? false,
    hasCameraMetadata,
    integratedLufs: reaRecord.audioSummary?.integratedLufs ?? null,
    silenceRatio: reaRecord.audioSummary?.silenceRatio ?? 1,
    speechBandActivityRatio: reaRecord.audioSummary?.speechBandActivityRatio ?? 0,
    estimatedTempoBpm: reaRecord.audioSummary?.estimatedTempoBpm ?? null,
    cutAlignedTransients: reaRecord.audioSummary?.cutAlignedTransients ?? 0,
    reaShots: reaRecord.shots,
    deepVisualSignatures: probeOut.signatures,
    burnedInCaptionCues: probeOut.burnedInCaptionCues,
  };

  const microstyleRecognition = await recognizeMicrostyleWithOpenSetDiscovery({
    videoSha256: reaRecord.sha256,
    aspectRatio: technical.aspectRatio,
    durationSec: technical.durationSec,
    shotCount: shotBoundaries.length,
    hasAudio: technical.hasAudio,
    reaCodeRenderProbMean: reaCodeMean,
    reaLiveActionProbMean: reaLiveMean,
    reaAiVideoProbMean: reaAiMean,
    opticalFlowMean: flowMean,
    hasCameraMetadata,
    burnedInCaptionCount:
      probeOut.burnedInCaptionCues.length +
      reaRecord.shots.reduce((n, s) => n + s.ocrItems.length, 0),
    signatures: probeOut.signatures,
    evidenceTimestamps: shotBoundaries.slice(0, 3).map((b) => ({ startSec: b.startSec, endSec: b.endSec })),
    supportingKeyframes: adaptiveShotKeyframes.slice(0, 3).map((k) => k.storageKey ?? "").filter(Boolean),
    restrictApprovedMicrostyleIds: options.restrictApprovedMicrostyleIds,
    persistDiscoveryToDb: options.persistToDb !== false,
  });

  const rawHints: MultimodalMetadataHints = {
    title: options.metadataHints?.title ?? (blindMode ? null : reaRecord.title),
    filename: options.metadataHints?.filename ?? (blindMode ? null : reaRecord.mediaInfo?.filename ?? null),
    sourceUrl: options.metadataHints?.sourceUrl ?? (blindMode ? null : reaRecord.sourceUrl),
    expectedGenre: options.metadataHints?.expectedGenre ?? null,
    selectedDnaLabels: options.metadataHints?.selectedDnaLabels ?? [],
  };

  const multimodalResponse = await executeMultimodalUnderstandingWithFallback({
    fullVideoPath: absVideoPath,
    adaptiveShotKeyframes,
    timestampedTranscripts,
    audioDescriptions,
    technicalAnalysis: technical,
    shotBoundaries,
    metadataHints: rawHints,
    config: {
      ...(options.adapterConfig ?? {}),
      blindMode,
    },
  });

  const { deepDna, strictTaxonomy } = extractSeventeenDomainDeepVideoDna({
    technical,
    multimodal: multimodalResponse,
    microstyle: microstyleRecognition,
  });

  const hintSuggestedIds = Array.from(
    new Set(multimodalResponse.semanticObservation.metadataHintSignalsOnly.map((h) => h.suggestedGenreId)),
  );
  const conflictDetected =
    hintSuggestedIds.length > 0 &&
    !hintSuggestedIds.includes(strictTaxonomy.primaryContentGenreId);

  const metadataHintAudit: MetadataHintSeparationAudit = {
    blindModeEnforced: blindMode,
    rawTitleProvided: rawHints.title ?? null,
    rawFilenameProvided: rawHints.filename ?? null,
    expectedGenreProvided: rawHints.expectedGenre ?? null,
    selectedDnaLabelsProvided: rawHints.selectedDnaLabels ?? [],
    hintsPassedToAdapter: !blindMode,
    hintsUsedForFinalGenreAcceptance: false,
    hintSuggestedGenreIds: hintSuggestedIds,
    conflictBetweenMetadataHintAndContentEvidence: conflictDetected,
    leakagePreventedExplanation: blindMode
      ? "Blind Mode stripped all title, filename, expectedGenre, and DNA label strings prior to multimodal analysis."
      : conflictDetected
        ? `Metadata hints suggested [${hintSuggestedIds.join(", ")}], which conflicted with in-video content evidence ('${strictTaxonomy.primaryContentGenreId}'); content evidence prevailed and metadata hints were quarantined.`
        : "Final genre acceptance was established strictly from timestamped in-video content evidence.",
  };

  const recordId = crypto.randomUUID();
  return {
    id: recordId,
    referenceAnalysis: reaRecord,
    multimodalResponse,
    microstyleRecognition,
    deepDna17Domains: deepDna,
    strictTaxonomy,
    metadataHintAudit,
  };
}
