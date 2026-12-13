/**
 * UNIVERSAL FILM DIRECTOR ENGINE
 * Pure Zod v4 Contracts & Unified Project / 5-Tier Timeline Schemas.
 * Safe for import in both Server and Client ("use client") components (zero DB/FS imports).
 */
import { z } from "zod";

export const DIRECTOR_WORKFLOW_STAGES = [
  "CREATIVE_BRIEF",
  "GENRE_SELECTION",
  "VIDEO_DNA_RESOLUTION",
  "SCRIPT_VALIDATION",
  "NARRATIVE_BEATS",
  "SCENE_BREAKDOWN",
  "SHOT_PLANNING",
  "ASSET_EXTRACTION",
  "STORYBOARD",
  "PROMPT_COMPILATION",
  "PRODUCTION_PLAN",
  "REVIEW",
] as const;
export type DirectorWorkflowStage = (typeof DIRECTOR_WORKFLOW_STAGES)[number];

export const DIRECTOR_PRODUCTION_MODES = [
  "FAST_MODE",
  "STANDARD_MODE",
  "CINEMATIC_MODE",
  "REFERENCE_MODE",
  "SCRIPT_LOCK_MODE",
] as const;
export type DirectorProductionMode = (typeof DIRECTOR_PRODUCTION_MODES)[number];

export const DIRECTOR_STYLE_ENGINES = [
  "STICKMAN_ENGINE",
  "HAND_DRAWN_ENGINE",
  "CINEMATIC_FILM_ENGINE",
  "CODE_PRODUCTION_ENGINE",
] as const;
export type DirectorStyleEngine = (typeof DIRECTOR_STYLE_ENGINES)[number];

export const SCRIPT_INPUT_LEVELS = [
  "L1_ONE_LINER",
  "L2_OUTLINE",
  "L3_COMPLETE_SCRIPT",
] as const;
export type ScriptInputLevel = (typeof SCRIPT_INPUT_LEVELS)[number];

export const CODE_RENDER_TECHNOLOGIES = [
  "svg_procedural",
  "html_canvas_2d",
  "motion_graphics_kinetic",
  "remotion_composition",
] as const;
export type CodeRenderTechnology = (typeof CODE_RENDER_TECHNOLOGIES)[number];

export const CODE_PROVENANCE_LEVELS = [
  "trusted_builtin",
  "owner_authored_sandboxed",
  "untrusted_reference_metadata",
] as const;
export type CodeProvenanceLevel = (typeof CODE_PROVENANCE_LEVELS)[number];

/**
 * Section 2 — Stickman Style Engine Preset Schema
 * Preserves every style's distinct 8 dimensions + hybrid & versioned custom lineage.
 */
export const stickmanStylePresetSchema = z.object({
  styleId: z.string().min(2),
  slug: z.string().min(2),
  version: z.number().int().min(1).default(1),
  engineGroup: z.enum(["MODEL_ENGINE_A", "CODE_ENGINE_B", "HYBRID"]),
  isSystemCatalogue: z.boolean().default(true),
  parentStyleIds: z.array(z.string()).default([]),
  hybridBlendRatio: z.number().min(0).max(1).nullable().default(null),
  nameEn: z.string().min(1),
  nameVi: z.string().min(1),
  nameZh: z.string().default(""),
  characterGeometry: z.string().min(10),
  facialExpressions: z.string().min(5),
  colorScheme: z.object({
    backgroundHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    primaryInkHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    accentColors: z.array(z.string()).min(1),
    forbidTechnicalColorCodesInPrompt: z.boolean().default(false),
    summary: z.string(),
  }),
  environmentTreatment: z.string().min(10),
  composition: z.string().min(10),
  animationBehavior: z.string().min(10),
  narrativeCompatibility: z.object({
    recommendedGenres: z.array(z.string()).min(1),
    suitableTopics: z.array(z.string()).min(1),
    supportedAspectRatios: z.array(z.enum(["9:16", "16:9", "1:1"])).min(1),
    typicalShotDurationSecRange: z.tuple([z.number().positive(), z.number().positive()]),
  }),
  motionRestrictions: z.object({
    maxPrincipalStateDwellSec: z.number().positive().nullable().default(null),
    forbidLiquidMorphing: z.boolean().default(true),
    forbidScissorLegWalk: z.boolean().default(false),
    requireSinglePenStrokeQueue: z.boolean().default(false),
    lockedCameraRequired: z.boolean().default(false),
    prohibitedVisualTells: z.array(z.string()).default([]),
  }),
  frozenCharacterAnchorPrompt: z.string().min(15),
  mandatoryNegativePrompt: z.string().min(10),
});
export type StickmanStylePreset = z.infer<typeof stickmanStylePresetSchema>;

/**
 * Section 3 — Hand-Drawn Style Engine Shot Contract
 * Generalized across Vietnamese, English & multilingual scripts + 9:16 / 16:9 / 1:1.
 */
export const handDrawnShotSpecSchema = z.object({
  shotNumber: z.number().int().min(1),
  sourceNarration: z.string(),
  language: z.string().default("vi"),
  aspectRatio: z.enum(["9:16", "16:9", "1:1"]).default("9:16"),
  suggestedDurationSec: z.number().min(2).max(15),
  semanticTurnType: z.enum([
    "hook_paradox",
    "argument_turn",
    "causal_change",
    "concrete_example",
    "conclusion_payoff",
  ]),
  visualMetaphor: z.object({
    relationCategory: z.enum([
      "competition",
      "cost_drain",
      "verification",
      "choice_decision",
      "risk_pressure",
      "growth_compounding",
      "transformation",
    ]),
    metaphorSummary: z.string(),
    spatialLayout: z.string(),
  }),
  onPaperKeyword: z.object({
    keywordText: z.string(),
    placementZone: z.enum(["upper_left", "upper_right", "side_margin", "beside_object", "none"]),
    maxFrameHeightRatio: z.number().min(0.04).max(0.12).default(0.1),
    requiresDeterministicLayerFallback: z.boolean().default(false),
  }),
  captionSafeZone: z.object({
    bottomReservedRatio: z.number().min(0.12).max(0.22).default(0.15),
    verifiedArtworkClear: z.boolean().default(true),
  }),
  imagePrompt: z.string().min(20),
  textFreeSafeImagePrompt: z.string().min(20),
  motionPrompt: z.string().min(20),
  entityAccuracyNote: z.string(),
});
export type HandDrawnShotSpec = z.infer<typeof handDrawnShotSpecSchema>;

/**
 * Section 5 — Universal Asset Consistency System
 * Persistent asset identity, version history, variation governance & usage history.
 */
export const assetReferenceItemSchema = z.object({
  role: z.enum([
    "turnaround_sheet",
    "emotion_sheet",
    "angle_3_4_location",
    "prop_hero_state",
    "prop_variant_state",
  ]),
  storageKey: z.string().nullable(),
  aspectRatio: z.enum(["9:16", "16:9", "1:1"]),
  aspectRatioLockedAndVerified: z.boolean().default(true),
  generationPrompt: z.string(),
});

export const assetVersionEntrySchema = z.object({
  versionNumber: z.number().int().min(1),
  canonicalDescription: z.string(),
  approvedVisualAttributes: z.array(z.string()),
  allowedVariationRules: z.array(z.string()),
  forbiddenVariationRules: z.array(z.string()),
  changeReason: z.string(),
  createdAt: z.string(),
});

export const assetUsageEntrySchema = z.object({
  sessionId: z.string(),
  projectId: z.string().nullable(),
  sceneId: z.string(),
  shotId: z.string(),
  appliedStateSummary: z.string(),
  usedAt: z.string(),
});

export const universalConsistencyAssetSchema = z.object({
  id: z.string().uuid(),
  canonicalTag: z.string().regex(/^@(char|env|prop)_[a-z0-9_]+$/),
  assetType: z.enum(["CHARACTER", "ENVIRONMENT", "PROP"]),
  linkedMoonReelCharacterId: z.string().uuid().nullable().default(null),
  name: z.string().min(1),
  canonicalDescription: z.string().min(10),
  scaleAnchor: z.object({
    actualHeightOrSize: z.string(),
    everydayComparison: z.string(),
    humanReferenceRatio: z.number().positive().default(1),
    isNonStandardScale: z.boolean().default(false),
  }),
  referenceAssets: z.array(assetReferenceItemSchema).default([]),
  versionNumber: z.number().int().min(1).default(1),
  versionHistory: z.array(assetVersionEntrySchema).default([]),
  approvedVisualAttributes: z.array(z.string()).default([]),
  allowedVariationRules: z.array(z.string()).default([]),
  forbiddenVariationRules: z.array(z.string()).default([]),
  usageHistory: z.array(assetUsageEntrySchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type UniversalConsistencyAsset = z.infer<typeof universalConsistencyAssetSchema>;

export const shotAssetContinuityStateSchema = z.object({
  assetId: z.string().uuid(),
  canonicalTag: z.string(),
  assetType: z.enum(["CHARACTER", "ENVIRONMENT", "PROP"]),
  costumeState: z.string().default("canonical_default"),
  propStateAndHolder: z.string().default("at_rest"),
  locationAnchor: z.string().default("center_stage"),
  physicalCondition: z.string().default("intact_dry"),
  screenDirectionFacing: z.enum(["left_to_right", "right_to_left", "frontal", "three_quarter"]).default("frontal"),
  continuityValid: z.boolean().default(true),
  continuityNotes: z.array(z.string()).default([]),
});
export type ShotAssetContinuityState = z.infer<typeof shotAssetContinuityStateSchema>;

/**
 * Section 4 — Cinematic Film Engine Package (4 Bibles + GEO + Scale Law + Match Cuts)
 */
export const cinematicFilmPackageSchema = z.object({
  aspectRatioLockBanner: z.string().min(20),
  storyBible: z.object({
    title: z.string(),
    logline: z.string(),
    themeAndTurn: z.string(),
    lockedAspectRatio: z.enum(["9:16", "16:9"]),
    language: z.string(),
    targetDurationSec: z.number().positive(),
    worldRules: z.array(z.string()),
    continuityLaws: z.array(z.string()),
  }),
  characterBibleIds: z.array(z.string().uuid()),
  environmentBibleIds: z.array(z.string().uuid()),
  propBibleIds: z.array(z.string().uuid()),
  geoSpatialLayouts: z.array(
    z.object({
      locationTag: z.string(),
      primaryLightDirection: z.string(),
      camera180AxisLine: z.string(),
      spatialAnchorsNorthSouthEastWest: z.array(z.string()).min(2),
    }),
  ),
  physicalRealismAudits: z.array(
    z.object({
      shotId: z.string(),
      passed: z.boolean(),
      causalMechanismVerified: z.string(),
      repairedViolation: z.string().nullable(),
    }),
  ),
  matchCutPlans: z.array(
    z.object({
      fromShotId: z.string(),
      toShotId: z.string(),
      sharedActionBoundary: z.string(),
      firstFrameStrategy: z.string(),
      lastFrameStrategy: z.string(),
      providerCapabilityNote: z.string(),
    }),
  ),
});
export type CinematicFilmPackage = z.infer<typeof cinematicFilmPackageSchema>;

/**
 * Section 7 — Sandboxed Deterministic Code-Based Production Spec
 */
export const codeSceneProductionSpecSchema = z.object({
  technology: z.enum(CODE_RENDER_TECHNOLOGIES),
  provenance: z.enum(CODE_PROVENANCE_LEVELS),
  routingReason: z.string(),
  fps: z.number().int().min(10).max(60).default(24),
  width: z.number().int().min(240).max(3840).default(1080),
  height: z.number().int().min(240).max(3840).default(1920),
  durationSec: z.number().positive().max(120),
  seed: z.number().int().default(42),
  declarativePayload: z.object({
    backgroundHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#F8F6EF"),
    primaryInkHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#18181B"),
    accentHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#E63946"),
    headline: z.string().default(""),
    subheadline: z.string().default(""),
    diagramNodes: z.array(z.string()).default([]),
    dataSeries: z.array(z.object({ label: z.string(), value: z.number() })).default([]),
    stickmanPose: z.enum(["explain", "point_chart", "think", "celebrate", "none"]).default("explain"),
    crtScanlines: z.boolean().default(false),
    singlePenProgressiveDraw: z.boolean().default(false),
  }),
  customRenderExpressionJs: z.string().nullable().default(null),
});
export type CodeSceneProductionSpec = z.infer<typeof codeSceneProductionSpecSchema>;

/**
 * Section 6 — 5-Tier Multi-Level Timeline Schema
 * Separates NarrativeBeat -> DirectorScene -> DirectorShot <-> ProviderGenerationClip -> FinalEditSegment.
 */
export const narrativeBeatNodeSchema = z.object({
  id: z.string(),
  beatIndex: z.number().int().min(0),
  role: z.enum(["golden_hook", "context_setup", "escalation_mechanism", "climax_turn", "payoff_resolution"]),
  summary: z.string(),
  narrativeStartSec: z.number().min(0),
  narrativeEndSec: z.number().positive(),
});

export const directorSceneNodeSchema = z.object({
  id: z.string(),
  sceneIndex: z.number().int().min(0),
  beatId: z.string(),
  title: z.string(),
  locationTag: z.string(),
  timeOfDay: z.string().default("day"),
  narrationText: z.string(),
  audioCueStartSec: z.number().min(0),
  audioCueEndSec: z.number().positive(),
  shotIds: z.array(z.string()).min(1),
});

export const directorShotNodeSchema = z.object({
  id: z.string(),
  shotIndex: z.number().int().min(0),
  sceneId: z.string(),
  plannedDurationSec: z.number().positive(),
  framing: z.enum(["extreme_wide", "wide_establishing", "medium", "medium_closeup", "closeup_insert"]),
  cameraMove: z.string(),
  cameraAngle: z.string().default("eye_level"),
  motionIntensity: z.enum(["locked_still", "micro_cutout", "restrained", "dynamic"]).default("restrained"),
  renderRoute: z.enum(["PROVIDER_VIDEO_MODEL", "CODE_SANDBOX"]),
  providerId: z.string().default("muse2api"),
  actionSummary: z.string(),
  narrationExcerpt: z.string(),
  activeAssetTags: z.array(z.string()).default([]),
  assetContinuityStates: z.array(shotAssetContinuityStateSchema).default([]),
  firstFramePlan: z.string(),
  lastFramePlan: z.string(),
  matchCutWithNext: z.boolean().default(false),
  compiledKeyframePrompt: z.string(),
  compiledMotionPrompt: z.string(),
  compiledNegativePrompt: z.string(),
  codeProductionSpec: codeSceneProductionSpecSchema.nullable().default(null),
  storyboardPreviewKey: z.string().nullable().default(null),
  revisionCount: z.number().int().min(1).default(1),
});

export const providerGenerationClipNodeSchema = z.object({
  id: z.string(),
  clipIndex: z.number().int().min(0),
  providerId: z.string(),
  generationMode: z.enum([
    "single_shot_keyframe_i2v",
    "multi_shot_single_generation",
    "flf2v_bounded",
    "deterministic_code_sandbox",
  ]),
  coveredShotIds: z.array(z.string()).min(1),
  rawGeneratedDurationSec: z.number().positive(),
  aspectRatio: z.enum(["9:16", "16:9"]),
  providerPrompt: z.string(),
  providerAdaptationNote: z.string(),
  status: z.enum(["planned", "rendered", "failed"]).default("planned"),
  artifactStorageKey: z.string().nullable().default(null),
});

export const finalEditSegmentNodeSchema = z.object({
  id: z.string(),
  segmentIndex: z.number().int().min(0),
  shotId: z.string(),
  sceneId: z.string(),
  generationClipId: z.string(),
  sourceTrimInSec: z.number().min(0),
  sourceTrimOutSec: z.number().positive(),
  timelineStartSec: z.number().min(0),
  timelineEndSec: z.number().positive(),
  transitionIn: z.enum(["hard_cut", "match_cut", "gentle_dissolve"]).default("hard_cut"),
  captionText: z.string().default(""),
});

export const multiLevelTimelineSchema = z.object({
  schemaVersion: z.literal("4.0").default("4.0"),
  clockMode: z.enum(["voice", "music_grid", "reads"]).default("voice"),
  aspectRatio: z.enum(["9:16", "16:9"]).default("9:16"),
  fps: z.number().int().min(12).max(60).default(24),
  totalDurationSec: z.number().positive(),
  narrativeBeats: z.array(narrativeBeatNodeSchema).min(1),
  scenes: z.array(directorSceneNodeSchema).min(1),
  shots: z.array(directorShotNodeSchema).min(1),
  providerGenerationClips: z.array(providerGenerationClipNodeSchema).min(1),
  finalEditSegments: z.array(finalEditSegmentNodeSchema).min(1),
});
export type MultiLevelTimeline = z.infer<typeof multiLevelTimelineSchema>;
export type NarrativeBeatNode = z.infer<typeof narrativeBeatNodeSchema>;
export type DirectorSceneNode = z.infer<typeof directorSceneNodeSchema>;
export type DirectorShotNode = z.infer<typeof directorShotNodeSchema>;
export type ProviderGenerationClipNode = z.infer<typeof providerGenerationClipNodeSchema>;
export type FinalEditSegmentNode = z.infer<typeof finalEditSegmentNodeSchema>;

export const audioCueTimestampSchema = z.object({
  cueIndex: z.number().int().min(0),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  text: z.string(),
});
export type AudioCueTimestamp = z.infer<typeof audioCueTimestampSchema>;

export const directorCameraSettingsSchema = z.object({
  aspectRatio: z.enum(["9:16", "16:9"]).default("9:16"),
  strictAspectRatioLock: z.boolean().default(true),
  lockedTripodOnly: z.boolean().default(false),
  defaultOpeningFraming: z.enum(["wide_establishing", "medium", "medium_closeup"]).default("medium"),
  allowedCameraMoves: z.array(z.string()).default(["static", "slow_push_in", "gentle_pan"]),
  enforce180DegreeAxis: z.boolean().default(true),
});

export const directorMotionSettingsSchema = z.object({
  maxOpticalFlow: z.number().min(0).max(20).default(7.5),
  i2vStaticPromptSubtraction: z.boolean().default(true),
  paperStopMotionFps: z.number().int().min(8).max(30).nullable().default(null),
  maxChainedContinuationShots: z.number().int().min(0).max(5).default(3),
  forbidLiquidMorphing: z.boolean().default(true),
});

export const directorAudioSettingsSchema = z.object({
  clockMode: z.enum(["voice", "music_grid", "reads"]).default("voice"),
  language: z.string().default("vi"),
  targetWpm: z.number().min(80).max(220).default(145),
  targetIntegratedLufs: z.number().min(-24).max(-9).default(-14),
  maxTruePeakDbtp: z.number().max(0).default(-1.0),
  bgmDuckUnderVoiceLinear: z.number().min(0.05).max(1).default(0.25),
  lockedNarrationAudioKey: z.string().nullable().default(null),
});

/**
 * Unified Director Production Session Schema (Section 1, 8, 9)
 */
export const directorProductionSessionSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  projectId: z.string().uuid().nullable().default(null),
  nicheId: z.string().uuid().nullable().default(null),
  genreSlug: z.string().default("education"),
  dnaTemplateId: z.string().uuid().nullable().default(null),
  pinnedDnaVersionId: z.string().uuid().nullable().default(null),
  productionMode: z.enum(DIRECTOR_PRODUCTION_MODES).default("STANDARD_MODE"),
  styleEngine: z.enum(DIRECTOR_STYLE_ENGINES).default("STICKMAN_ENGINE"),
  selectedStickmanStyleId: z.string().nullable().default("B1"),
  providerId: z.string().default("muse2api"),
  scriptInputLevel: z.enum(SCRIPT_INPUT_LEVELS),
  creativeBriefInput: z.string().min(1),
  validatedScriptText: z.string().min(1),
  isScriptLocked: z.boolean().default(false),
  lockedScriptSha256: z.string().nullable().default(null),
  audioCueTimestamps: z.array(audioCueTimestampSchema).default([]),
  currentStage: z.enum(DIRECTOR_WORKFLOW_STAGES),
  completedStages: z.array(z.enum(DIRECTOR_WORKFLOW_STAGES)),
  requiredApprovalGates: z.array(z.enum(DIRECTOR_WORKFLOW_STAGES)),
  approvedGates: z.array(
    z.object({
      stage: z.enum(DIRECTOR_WORKFLOW_STAGES),
      approvedBy: z.string(),
      approvedAt: z.string(),
      note: z.string().default(""),
    }),
  ),
  productionApproved: z.boolean().default(false),
  cameraSettings: directorCameraSettingsSchema,
  motionSettings: directorMotionSettingsSchema,
  audioSettings: directorAudioSettingsSchema,
  assetIds: z.array(z.string().uuid()).default([]),
  handDrawnShots: z.array(handDrawnShotSpecSchema).default([]),
  cinematicPackage: cinematicFilmPackageSchema.nullable().default(null),
  timeline: multiLevelTimelineSchema,
  regenerationHistory: z.array(
    z.object({
      shotId: z.string(),
      previousRevision: z.number().int(),
      newRevision: z.number().int(),
      reason: z.string(),
      regeneratedAt: z.string(),
    }),
  ).default([]),
  masterPreviewVideoKey: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DirectorProductionSession = z.infer<typeof directorProductionSessionSchema>;
