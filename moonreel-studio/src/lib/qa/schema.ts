import { z } from "zod";

/**
 * QUALITY ASSURANCE, STRICT GENRE FIDELITY, VISUAL-SEMANTIC QA,
 * INDEPENDENT MP4 VALIDATION, TARGETED CORRECTION & PRODUCTION RELEASE GATE
 * Pure Zod contracts & TypeScript types (client- and server-safe, zero Node-only imports).
 */

export const SHOT_QA_CHECK_KEYS = [
  "characterIdentity",
  "costume",
  "anatomy",
  "facialExpressions",
  "environment",
  "props",
  "spatialRelationships",
  "physicalContinuity",
  "cameraBehavior",
  "motionBehavior",
  "lighting",
  "visualStyle",
  "aspectRatio",
  "resolution",
  "textArtifacts",
  "unwantedWatermarks",
  "audioDefects",
] as const;
export type ShotQaCheckKey = (typeof SHOT_QA_CHECK_KEYS)[number];

export const PROJECT_QA_CHECK_KEYS = [
  "narrativeProgression",
  "shotContinuity",
  "emotionalPacing",
  "visualConsistency",
  "styleConsistency",
  "audioVideoSynchronization",
  "subtitleTiming",
  "subtitleReadability",
  "transitionDefects",
  "accidentalFreezes",
  "blackFrames",
  "unintendedFlashes",
  "loudnessAndSilence",
  "missingOrDuplicateShots",
  "finalDuration",
  "exportIntegrity",
] as const;
export type ProjectQaCheckKey = (typeof PROJECT_QA_CHECK_KEYS)[number];

export const HARD_REJECTION_CODES = [
  "WRONG_PRIMARY_GENRE",
  "UNKNOWN_OUTPUT_GENRE_CLASSIFICATION",
  "LOCKED_VISUAL_STYLE_VIOLATION",
  "CHARACTER_IDENTITY_DRIFT",
  "MISSING_SCENES",
  "UNAUTHORIZED_SCRIPT_MODIFICATION",
  "AUDIO_CORRUPTION",
  "BROKEN_FINAL_OUTPUT",
  "EXPLICIT_MOTION_RESTRICTION_VIOLATION",
  "MISSING_MANDATORY_REFERENCE_ASSETS",
  "UNRESOLVED_LICENSING_OR_SAFETY_VIOLATION",
  "PREVIEW_ASSET_SUBSTITUTION",
  "INCOMPLETE_OUTPUT_ARTIFACT",
] as const;
export type HardRejectionCode = (typeof HARD_REJECTION_CODES)[number];

export const QA_RESPONSIBILITY_LAYERS = [
  "LAYER_1_ASSET_FACT",
  "LAYER_2_SHOT_CONTRACT",
  "LAYER_3_PROMPT_EXPRESSION",
  "LAYER_4_PROVIDER_CAPABILITY",
  "LAYER_5_GENERATION_RANDOMNESS",
  "LAYER_6_POST_PRODUCTION",
] as const;
export type QaResponsibilityLayer = (typeof QA_RESPONSIBILITY_LAYERS)[number];

export const qaMeasuredCheckResultSchema = z.object({
  checkKey: z.string().min(1),
  passed: z.boolean(),
  scoreRatio: z.number().min(0).max(1),
  measuredValue: z.string().min(1),
  expectedThreshold: z.string().min(1),
  measurementMethod: z.enum([
    "MEASURED_SIGNAL",
    "OBSERVED_METADATA",
    "HEURISTIC_ESTIMATE",
    "SEMANTIC_VISION_ASSESSMENT",
    "NOT_EVALUATED",
  ]),
  confidence: z.number().min(0).max(1),
  failureCode: z.string().nullable().default(null),
  detail: z.string().default(""),
});
export type QaMeasuredCheckResult = z.infer<typeof qaMeasuredCheckResultSchema>;

export const rejectedFrameEvidenceSchema = z.object({
  shotId: z.string().min(1),
  timestampSec: z.number().min(0),
  frameIndex: z.number().int().min(0),
  failureCode: z.string().min(1),
  reason: z.string().min(1),
  frameStorageKey: z.string().nullable().default(null),
});
export type RejectedFrameEvidence = z.infer<typeof rejectedFrameEvidenceSchema>;

/**
 * 1. Shot-Level Quality Inspection (All 17 Mandatory Shot Contract Checks)
 */
export const shotQualityInspectionSchema = z.object({
  schemaVersion: z.literal("7.0").default("7.0"),
  inspectionId: z.string().uuid(),
  projectEvaluationId: z.string().uuid().nullable().default(null),
  shotId: z.string().min(1),
  chapterIndex: z.number().int().min(0).default(0),
  clipStorageKey: z.string().min(1),
  passed: z.boolean(),
  overallShotScore: z.number().min(0).max(100),
  epistemicConfidence: z.number().min(0).max(1),
  checks: z.record(z.enum(SHOT_QA_CHECK_KEYS), qaMeasuredCheckResultSchema),
  rejectedFrames: z.array(rejectedFrameEvidenceSchema),
  createdAt: z.string(),
});
export type ShotQualityInspection = z.infer<typeof shotQualityInspectionSchema>;

/**
 * 2. Project-Level Quality Inspection (All 16 Mandatory Project Checks)
 */
export const projectQualityInspectionSchema = z.object({
  schemaVersion: z.literal("7.0").default("7.0"),
  inspectionId: z.string().uuid(),
  renderJobId: z.string().uuid().nullable().default(null),
  videoStorageKey: z.string().min(1),
  passed: z.boolean(),
  overallProjectTechnicalScore: z.number().min(0).max(100),
  epistemicConfidence: z.number().min(0).max(1),
  checks: z.record(z.enum(PROJECT_QA_CHECK_KEYS), qaMeasuredCheckResultSchema),
  detectedBlackFrameTimestampsSec: z.array(z.number()),
  detectedFlashTimestampsSec: z.array(z.number()),
  detectedFreezeWindows: z.array(
    z.object({ fromSec: z.number(), toSec: z.number(), durationSec: z.number() }),
  ),
  detectedTransitionPopTimestampsSec: z.array(z.number()),
  avSyncDriftSec: z.number().nonnegative(),
  measuredIntegratedLufs: z.number().nullable(),
  measuredTruePeakDbtp: z.number().nullable(),
  createdAt: z.string(),
});
export type ProjectQualityInspection = z.infer<typeof projectQualityInspectionSchema>;

/**
 * 3 & 4 & 5. Configurable 100-Point Genre Fidelity Rubric, Separate Confidence & Hard Rejections
 */
export const genreFidelityRubricWeightsSchema = z.object({
  genreAndSubgenre: z.number().positive().default(25),
  visualStyle: z.number().positive().default(20),
  characterAndWorldConsistency: z.number().positive().default(15),
  narrativePacing: z.number().positive().default(10),
  cameraAndMotion: z.number().positive().default(10),
  editing: z.number().positive().default(10),
  audio: z.number().positive().default(5),
  technicalIntegrity: z.number().positive().default(5),
  acceptanceThreshold: z.number().min(50).max(100).default(90),
  lowConfidenceWarningFloor: z.number().min(0.1).max(0.99).default(0.75),
});
export type GenreFidelityRubricWeights = z.infer<typeof genreFidelityRubricWeightsSchema>;

export const rubricDimensionScoreSchema = z.object({
  dimensionKey: z.string().min(1),
  earnedPoints: z.number().min(0),
  maxPoints: z.number().positive(),
  ratio: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  evidenceSummary: z.string().min(1),
});

export const hardRejectionFindingSchema = z.object({
  code: z.enum(HARD_REJECTION_CODES),
  action: z.enum(["HARD_REJECT", "REQUIRE_MANUAL_REVIEW"]),
  affectedShotIds: z.array(z.string()).default([]),
  explanation: z.string().min(1),
});
export type HardRejectionFinding = z.infer<typeof hardRejectionFindingSchema>;

export const genreFidelityEvaluationSchema = z.object({
  schemaVersion: z.literal("7.0").default("7.0"),
  evaluationId: z.string().uuid(),
  projectId: z.string().uuid().nullable().default(null),
  renderJobId: z.string().uuid().nullable().default(null),
  dnaTemplateId: z.string().uuid().nullable().default(null),
  pinnedDnaVersionId: z.string().uuid().nullable().default(null),
  benchmarkProfileSlug: z.string().default("universal-default-90"),
  classifiedOutputPrimaryGenre: z.string().min(1),
  classifiedOutputSubgenre: z.string().min(1),
  classifiedOutputVisualMedium: z.string().min(1),
  expectedDnaPrimaryGenre: z.string().min(1),
  rubricConfig: genreFidelityRubricWeightsSchema,
  dimensions: z.object({
    genreAndSubgenreFidelity: rubricDimensionScoreSchema,
    visualStyleFidelity: rubricDimensionScoreSchema,
    characterAndWorldConsistency: rubricDimensionScoreSchema,
    narrativePacingFidelity: rubricDimensionScoreSchema,
    cameraAndMotionFidelity: rubricDimensionScoreSchema,
    editingFidelity: rubricDimensionScoreSchema,
    audioFidelity: rubricDimensionScoreSchema,
    technicalIntegrity: rubricDimensionScoreSchema,
  }),
  totalNumericScore: z.number().min(0).max(100),
  acceptanceThreshold: z.number().min(50).max(100),
  numericThresholdPassed: z.boolean(),
  // Confidence displayed strictly separately from quality score!
  separateConfidenceReport: z.object({
    overallEpistemicConfidence: z.number().min(0).max(1),
    isLowConfidence: z.boolean(),
    confidenceAdvisory: z.string().min(1),
  }),
  antiCloneOriginality: z.object({
    passed: z.boolean(),
    characterOverlapDetected: z.boolean(),
    dialogueOverlapRatio: z.number().min(0).max(1),
    rewardedReferenceAssetCopying: z.literal(false).default(false),
    note: z.string(),
  }),
  hardRejections: z.array(hardRejectionFindingSchema),
  finalVerdict: z.enum([
    "APPROVED_FOR_RELEASE",
    "NEEDS_TARGETED_CORRECTION",
    "MANUAL_REVIEW_REQUIRED",
    "HARD_REJECTED",
  ]),
  createdAt: z.string(),
});
export type GenreFidelityEvaluation = z.infer<typeof genreFidelityEvaluationSchema>;

/**
 * 6. Targeted Shot-Scoped Correction Plan (Preserves Approved Assets, Caps Retries)
 */
export const targetedShotDiagnosisSchema = z.object({
  shotId: z.string().min(1),
  chapterIndex: z.number().int().min(0),
  failureCodes: z.array(z.string()).min(1),
  responsibilityLayer: z.enum(QA_RESPONSIBILITY_LAYERS),
  likelyRootCause: z.string().min(1),
  singleVariableChange: z.string().min(1),
  hypothesis: z.string().min(1),
  retryAttempt: z.number().int().min(0),
  maxAutoRetries: z.number().int().min(1).max(5).default(2),
  action: z.enum([
    "REGENERATE_AUTHORIZED_SHOT_ONLY",
    "POST_TRIM_OR_CHAPTER_REMUX_ONLY",
    "AWAITING_SHOT_AUTHORIZATION",
    "ESCALATED_MANUAL_REVIEW",
  ]),
});
export type TargetedShotDiagnosis = z.infer<typeof targetedShotDiagnosisSchema>;

export const targetedCorrectionPlanSchema = z.object({
  schemaVersion: z.literal("7.0").default("7.0"),
  correctionPlanId: z.string().uuid(),
  evaluationId: z.string().uuid().nullable().default(null),
  fullProjectRegenerated: z.literal(false).default(false),
  preservedApprovedShotIds: z.array(z.string()),
  affectedShotIds: z.array(z.string()),
  regeneratedAuthorizedShotIds: z.array(z.string()),
  escalatedShotIds: z.array(z.string()),
  diagnoses: z.array(targetedShotDiagnosisSchema),
  status: z.enum([
    "NO_DEFECTS",
    "PROPOSED_AWAITING_AUTH",
    "EXECUTED_TARGETED_REGEN",
    "ESCALATED_TO_HUMAN_DIRECTOR",
  ]),
  createdAt: z.string(),
});
export type TargetedCorrectionPlan = z.infer<typeof targetedCorrectionPlanSchema>;
