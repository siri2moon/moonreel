/**
 * REFERENCE_ANALYSIS_SCHEMA — MoonReel Video Intelligence Studio 
 *
 * Enforces strict epistemic separation (OBSERVED | MEASURED | INFERRED | USER_CONFIRMED | UNKNOWN),
 * probabilistic production-method estimation, 13-axis hierarchical genre classification,
 * provider-neutral production recipe extraction, Muse feasibility assessment, and
 * multiple-reference comparative learning.
 */
import { z } from "zod";

export const EPISTEMIC_STATUSES = [
  "OBSERVED",
  "MEASURED",
  "INFERRED",
  "USER_CONFIRMED",
  "UNKNOWN",
] as const;
export type EpistemicStatus = (typeof EPISTEMIC_STATUSES)[number];

export const REFERENCE_INPUT_SOURCES = [
  "local_upload",
  "public_url",
  "videomd_import",
  "moonreel_video",
] as const;
export type ReferenceInputSource = (typeof REFERENCE_INPUT_SOURCES)[number];

export const ANALYSIS_JOB_STATUSES = [
  "queued",
  "analyzing",
  "ready",
  "failed",
] as const;
export type AnalysisJobStatus = (typeof ANALYSIS_JOB_STATUSES)[number];

export const TAXONOMY_AXES = [
  "contentDomain",
  "mainGenre",
  "subgenre",
  "microgenre",
  "narrativeFormat",
  "visualMedium",
  "artStyle",
  "productionMethod",
  "motionTechnique",
  "cameraGrammar",
  "editingGrammar",
  "audioTreatment",
  "targetPlatform",
] as const;
export type TaxonomyAxis = (typeof TAXONOMY_AXES)[number];

export const timeSpanSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
});

export const provenanceMetaSchema = z.object({
  stage: z.string().min(1),
  tool: z.string().min(1),
  version: z.string().optional(),
  method: z.string().min(1),
  rawMetrics: z.record(z.string(), z.union([z.number(), z.string(), z.boolean(), z.null()])).optional(),
});

export const evidenceItemSchema = z.object({
  id: z.string().min(1),
  claimKey: z.string().min(1),
  titleEn: z.string().min(1),
  titleVi: z.string().min(1),
  valueSummary: z.string().min(1),
  epistemicStatus: z.enum(EPISTEMIC_STATUSES),
  /** Null for UNKNOWN; [0, 1] for probabilistic/measured/confirmed claims. */
  confidence: z.number().min(0).max(1).nullable(),
  timestamps: z.array(timeSpanSchema).default([]),
  supportingKeyframes: z.array(z.string()).default([]),
  provenance: provenanceMetaSchema,
  uncertaintyNote: z.string().optional(),
});
export type EvidenceItem = z.infer<typeof evidenceItemSchema>;

export const scoredAxisLabelSchema = z.object({
  slug: z.string().min(1),
  labelEn: z.string().min(1),
  labelVi: z.string().min(1),
  confidence: z.number().min(0).max(1).nullable(),
  epistemicStatus: z.enum(EPISTEMIC_STATUSES),
  rationale: z.string().default(""),
  isProposedNewNode: z.boolean().default(false),
});
export type ScoredAxisLabel = z.infer<typeof scoredAxisLabelSchema>;

export const axisClassificationSchema = z.object({
  axis: z.enum(TAXONOMY_AXES),
  labels: z.array(scoredAxisLabelSchema).min(1),
  isHybrid: z.boolean().default(false),
  epistemicStatus: z.enum(EPISTEMIC_STATUSES),
  notes: z.string().optional(),
});
export type AxisClassification = z.infer<typeof axisClassificationSchema>;

export const proposedTaxonomyNodeSchema = z.object({
  axis: z.enum(TAXONOMY_AXES),
  proposedSlug: z.string().min(1),
  labelEn: z.string().min(1),
  labelVi: z.string().min(1),
  parentSlug: z.string().nullable().default(null),
  triggerEvidence: z.string().min(1),
  confidence: z.number().min(0).max(1),
});
export type ProposedTaxonomyNode = z.infer<typeof proposedTaxonomyNodeSchema>;

export const hierarchicalGenreClassificationSchema = z.object({
  axes: z.record(z.enum(TAXONOMY_AXES), axisClassificationSchema),
  visualProductionFamilies: z.array(scoredAxisLabelSchema).min(1),
  isHybridStyle: z.boolean().default(false),
  hybridSummary: z.string().default(""),
  proposedNewNodes: z.array(proposedTaxonomyNodeSchema).default([]),
  lastEditedByUserAt: z.string().nullable().default(null),
});
export type HierarchicalGenreClassification = z.infer<typeof hierarchicalGenreClassificationSchema>;

export const analyzedKeyframeSchema = z.object({
  role: z.string().min(1),
  timeSec: z.number().min(0),
  storageKey: z.string().min(1),
});

export const ocrDetectionSchema = z.object({
  text: z.string(),
  confidence: z.number().min(0).max(1),
  bboxNorm: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  normalizedHeightPx1080: z.number().min(0),
  contrastRatio: z.number().min(0),
  zone: z.enum(["top_header", "center_canvas", "bottom_subtitle_band"]),
  shotIndex: z.number().int().min(1).optional(),
  timeSec: z.number().min(0).optional(),
});

export const analyzedShotSchema = z.object({
  index: z.number().int().min(1),
  id: z.string().min(1),
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  durationSec: z.number().positive(),
  transitionIn: z.string().default("cut"),
  cameraMove: z.string().default("static"),
  reaBaseLabel: z.string(),
  reaBaseConfidence: z.number().min(0).max(1),
  reaDeterministicProbs: z.record(z.string(), z.number()),
  visualFamilyProbs: z.record(z.string(), z.number()),
  topVisualFamily: z.string(),
  topVisualFamilyConfidence: z.number().min(0).max(1),
  epistemicStatus: z.enum(EPISTEMIC_STATUSES).default("INFERRED"),
  uncertaintyReasons: z.array(z.string()).default([]),
  contactSheetKey: z.string().nullable().default(null),
  firstFrameKey: z.string().nullable().default(null),
  lastFrameKey: z.string().nullable().default(null),
  adaptiveKeyframes: z.array(analyzedKeyframeSchema).default([]),
  motion: z.object({
    opticalFlowMean: z.number().min(0),
    opticalFlowPeak: z.number().min(0),
    steppedCadenceRatio: z.number().min(0).max(1),
    kenBurnsScore: z.number().min(0),
    dupRatio: z.number().min(0).max(1),
    zoomPerSec: z.number(),
    panPxPerSec: z.number(),
  }),
  visualSemantics: z.object({
    warmPaperRatio: z.number().min(0).max(1),
    whiteGroundRatio: z.number().min(0).max(1),
    darkGroundRatio: z.number().min(0).max(1),
    thinStrokeRatio: z.number().min(0).max(1),
    edgeDensity: z.number().min(0).max(1),
    flatFillRatio: z.number().min(0).max(1),
    highFreqGrainSigma: z.number().min(0),
    saturationMean: z.number().min(0).max(1),
    saturationStd: z.number().min(0).max(1),
    luminanceMean: z.number().min(0).max(1),
    luminanceContrast: z.number().min(0).max(1),
    colorTemperature: z.enum(["warm", "neutral", "cool"]),
    dominantHexPalette: z.array(z.string()).default([]),
    accentColorCount: z.number().int().min(0),
  }),
  ocrItems: z.array(ocrDetectionSchema).default([]),
});
export type AnalyzedShot = z.infer<typeof analyzedShotSchema>;

export const museFeasibilitySchema = z.object({
  score0to100: z.number().min(0).max(100),
  verdict: z.enum(["native_fit", "achievable_with_workarounds", "hybrid_recommended", "poor_fit"]),
  nativeStrengths: z.array(z.string()),
  muse2ApiConstraints: z.array(z.string()),
  recommendedWorkarounds: z.array(z.string()),
  recommendedCompanionEngines: z.array(z.string()),
});
export type MuseFeasibilityReport = z.infer<typeof museFeasibilitySchema>;

export const shotDurationDistributionSchema = z.object({
  shotCount: z.number().int().min(1),
  totalDurationSec: z.number().positive(),
  cutsPerMinute: z.number().min(0),
  minSec: z.number().positive(),
  p25Sec: z.number().positive(),
  medianSec: z.number().positive(),
  meanSec: z.number().positive(),
  p75Sec: z.number().positive(),
  maxSec: z.number().positive(),
  stdDevSec: z.number().min(0),
  buckets: z.object({
    rapidUnder2s: z.number().int().min(0),
    short2to4s: z.number().int().min(0),
    medium4to7s: z.number().int().min(0),
    longOver7s: z.number().int().min(0),
  }),
});

export const productionRecipeSchema = z.object({
  recipeVersion: z.literal("2.0"),
  providerNeutralSummary: z.string().min(1),
  categoryDistinctives: z.array(z.string()).min(1),
  mustRemainConsistent: z.array(z.string()).min(1),
  mayVaryFreely: z.array(z.string()).min(1),
  shotConstructionRules: z.array(z.string()).min(1),
  shotDurationDistribution: shotDurationDistributionSchema,
  cameraFramingPatterns: z.array(z.string()).min(1),
  characterMovementPatterns: z.array(z.string()).min(1),
  colorAndLightingPatterns: z.object({
    dominantPaletteRoles: z.array(z.string()),
    sampleNeutralizedHexes: z.array(z.string()),
    colorTemperature: z.enum(["warm", "neutral", "cool"]),
    contrastProfile: z.string(),
    lightingNotes: z.array(z.string()),
  }),
  emotionalProgression: z.array(
    z.object({
      phase: z.enum(["hook", "setup", "escalation", "climax", "resolution"]),
      windowPct: z.tuple([z.number(), z.number()]),
      pacingNote: z.string(),
      visualAudioCue: z.string(),
    }),
  ),
  transitionPatterns: z.object({
    dominantTransitions: z.array(z.string()),
    cutCadenceRule: z.string(),
  }),
  narrationAndSoundDesign: z.object({
    voiceCoverageRatio: z.number().min(0).max(1),
    silenceRatio: z.number().min(0).max(1),
    measuredLoudnessLufs: z.number().nullable(),
    targetLoudnessLufs: z.number().default(-14),
    estimatedTempoBpm: z.number().nullable(),
    audioRoleNotes: z.array(z.string()),
  }),
  likelyProductionTechniques: z.array(
    z.object({
      technique: z.string(),
      probability: z.number().min(0).max(1),
      epistemicStatus: z.enum(EPISTEMIC_STATUSES),
      rationale: z.string(),
    }),
  ),
  museFeasibility: museFeasibilitySchema,
  /** Strictly quarantined reference-specific items that are stripped when saving as Video DNA. */
  quarantinedReferenceSpecificContent: z.object({
    detectedOnScreenTextLiterals: z.array(z.string()),
    detectedTranscriptSnippets: z.array(z.string()),
    sourceFilename: z.string(),
    sourceUrl: z.string().nullable(),
    quarantineNotice: z.string(),
  }),
});
export type ProductionRecipe = z.infer<typeof productionRecipeSchema>;

export const pipelineStageProgressSchema = z.object({
  stageNumber: z.number().int().min(1).max(14),
  stageKey: z.string(),
  labelEn: z.string(),
  labelVi: z.string(),
  status: z.enum(["pending", "running", "completed", "skipped", "failed"]),
  durationMs: z.number().min(0).optional(),
  detail: z.string().optional(),
});
export type PipelineStageProgress = z.infer<typeof pipelineStageProgressSchema>;

export const referenceAnalysisRecordSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  inputSource: z.enum(REFERENCE_INPUT_SOURCES),
  sourceUrl: z.string().nullable().default(null),
  moonreelProjectId: z.string().nullable().default(null),
  videoStorageKey: z.string().nullable().default(null),
  storyboardStorageKey: z.string().nullable().default(null),
  videomdStorageKey: z.string().nullable().default(null),
  sha256: z.string().min(16),
  status: z.enum(ANALYSIS_JOB_STATUSES),
  error: z.string().nullable().default(null),
  processingTimeMs: z.number().min(0).default(0),
  stages: z.array(pipelineStageProgressSchema).default([]),
  mediaInfo: z
    .object({
      filename: z.string(),
      byteSize: z.number().int().min(0),
      formatName: z.string(),
      videoCodec: z.string(),
      audioCodec: z.string().nullable(),
      width: z.number().int().min(0),
      height: z.number().int().min(0),
      aspectRatio: z.enum(["9:16", "16:9", "1:1"]),
      fps: z.number().min(0),
      durationSec: z.number().min(0),
      hasAudio: z.boolean(),
      embeddedTags: z.record(z.string(), z.string().nullable()).default({}),
    })
    .nullable()
    .default(null),
  shots: z.array(analyzedShotSchema).default([]),
  speech: z
    .object({
      epistemicStatus: z.enum(EPISTEMIC_STATUSES),
      cues: z.array(
        z.object({
          startSec: z.number(),
          endSec: z.number(),
          text: z.string(),
          source: z.string(),
        }),
      ),
      vadSegments: z.array(timeSpanSchema),
    })
    .nullable()
    .default(null),
  audioSummary: z
    .object({
      hasAudio: z.boolean(),
      integratedLufs: z.number().nullable(),
      loudnessRangeLu: z.number().nullable(),
      truePeakDbtp: z.number().nullable(),
      silenceRatio: z.number(),
      speechBandActivityRatio: z.number(),
      spectralCentroidHz: z.number(),
      estimatedTempoBpm: z.number().nullable(),
      cutAlignedTransients: z.number().int().min(0),
    })
    .nullable()
    .default(null),
  evidenceLedger: z.array(evidenceItemSchema).default([]),
  classification: hierarchicalGenreClassificationSchema.nullable().default(null),
  recipe: productionRecipeSchema.nullable().default(null),
  videomdText: z.string().default(""),
  unsupportedCapabilities: z
    .array(
      z.object({
        capability: z.string(),
        status: z.string(),
        impact: z.string(),
      }),
    )
    .default([]),
  savedDnaId: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ReferenceAnalysisRecord = z.infer<typeof referenceAnalysisRecordSchema>;

export const multiReferenceStudySchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  referenceIds: z.array(z.string().uuid()).min(2),
  commonCharacteristics: z.array(
    z.object({
      dimension: z.string(),
      sharedRule: z.string(),
      agreementRatio: z.number().min(0).max(1),
      epistemicStatus: z.enum(EPISTEMIC_STATUSES),
    }),
  ),
  variableCharacteristics: z.array(
    z.object({
      dimension: z.string(),
      observedRange: z.string(),
      recommendation: z.string(),
    }),
  ),
  outliers: z.array(
    z.object({
      referenceId: z.string().uuid(),
      referenceTitle: z.string(),
      metric: z.string(),
      observedValue: z.string(),
      cohortMedianValue: z.string(),
      reason: z.string(),
    }),
  ),
  proposedSharedGenreRules: z.object({
    dominantAxes: z.record(z.string(), z.array(z.string())),
    targetShotDurationWindowSec: z.tuple([z.number(), z.number()]),
    targetCutsPerMinuteRange: z.tuple([z.number(), z.number()]),
    sharedInvariants: z.array(z.string()),
    flexibleSlots: z.array(z.string()),
  }),
  preservedSubstyles: z.array(
    z.object({
      substyleSlug: z.string(),
      labelEn: z.string(),
      labelVi: z.string(),
      memberReferenceIds: z.array(z.string().uuid()),
      distinguishingTraits: z.array(z.string()),
    }),
  ),
  createdAt: z.string(),
});
export type MultiReferenceStudyRecord = z.infer<typeof multiReferenceStudySchema>;
