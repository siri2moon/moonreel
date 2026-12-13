import { z } from "zod";

/**
 * POST-PRODUCTION AND BATCH VIDEO ENGINE
 * Pure Zod contracts & TypeScript types (client- and server-safe, zero Node-only imports).
 */

export const UNIFIED_MEDIA_SOURCE_TYPES = [
  "MUSE_VIDEO",
  "COMFYUI_VIDEO",
  "GENERATED_STILL_IMAGE",
  "AUTHORIZED_STOCK_FOOTAGE",
  "USER_UPLOADED_FOOTAGE",
  "CODE_RENDERED_ANIMATION",
  "EXISTING_AUDIO",
  "VOICEOVER",
  "MUSIC",
  "SOUND_EFFECTS",
] as const;
export type UnifiedMediaSourceType = (typeof UNIFIED_MEDIA_SOURCE_TYPES)[number];

export const AUDIO_FIRST_VISUAL_STRATEGIES = [
  "FULL_MOTION_VIDEO",
  "STILL_IMAGE_CINEMATIC_SEQUENCE",
  "HYBRID_STILL_AND_ANIMATION",
  "SELECTIVE_KEY_MOMENT_ANIMATION",
] as const;
export type AudioFirstVisualStrategy = (typeof AUDIO_FIRST_VISUAL_STRATEGIES)[number];

export const CAMERA_PAN_ZOOM_MODES = [
  "NONE_LOCKED",
  "GENTLE_PUSH_IN",
  "GENTLE_PULL_OUT",
  "GENTLE_PAN_LR",
] as const;
export type CameraPanZoomMode = (typeof CAMERA_PAN_ZOOM_MODES)[number];

export const APPROVED_TRANSITION_TYPES = [
  "hard_cut",
  "dissolve",
  "fade_black",
] as const;
export type ApprovedTransitionType = (typeof APPROVED_TRANSITION_TYPES)[number];

export const RENDER_QUALITY_PROFILES = [
  "PREVIEW_DRAFT",
  "STANDARD_720P",
  "MASTER_1080P",
] as const;
export type RenderQualityProfile = (typeof RENDER_QUALITY_PROFILES)[number];

export const NON_DISTORTING_FIT_STRATEGIES = [
  "CONTAIN_PAD_SAFE",
  "BLURRED_BACKDROP_SAFE",
] as const;
export type NonDistortingFitStrategy = (typeof NON_DISTORTING_FIT_STRATEGIES)[number];

export const SHORT_SELECTION_CRITERIA = [
  "HOOK_OPENING",
  "EMOTIONAL_PEAK",
  "CLIFFHANGER_ENDING",
] as const;
export type ShortSelectionCriterion = (typeof SHORT_SELECTION_CRITERIA)[number];

/**
 * 1. Stock Media Attribution & License Record (Mandatory for AUTHORIZED_STOCK_FOOTAGE)
 */
export const stockMediaAttributionSchema = z.object({
  provider: z.enum(["pexels", "pixabay", "local_curated_cc0"]),
  externalAssetId: z.string().min(1),
  publicSourceUrl: z.string().url(),
  creatorName: z.string().min(1),
  creatorProfileUrl: z.string().url().nullable().default(null),
  licenseName: z.string().min(1), // e.g. "Pexels License", "Pixabay Content License", "CC0-1.0"
  licenseUrl: z.string().url(),
  searchKeyword: z.string().min(1),
  ownerAuthorizedForCinematicSubstitution: z.boolean().default(false),
  retrievedAt: z.string(),
});
export type StockMediaAttribution = z.infer<typeof stockMediaAttributionSchema>;

/**
 * 2. Unified Media Asset Registry Entry (Resolves all 10 media types)
 */
export const postProductionAssetEntrySchema = z.object({
  assetId: z.string().min(1),
  sourceType: z.enum(UNIFIED_MEDIA_SOURCE_TYPES),
  storageKey: z.string().min(1),
  sha256: z.string().min(8),
  mimeType: z.string().min(3),
  durationSec: z.number().min(0).default(0),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
  characterTagIds: z.array(z.string()).default([]),
  stockAttribution: stockMediaAttributionSchema.nullable().default(null),
});
export type PostProductionAssetEntry = z.infer<typeof postProductionAssetEntrySchema>;

/**
 * 3. Unified Visual & Multi-Track Audio Timeline Schemas
 */
export const unifiedVisualTimelineItemSchema = z.object({
  itemId: z.string().min(1),
  chapterIndex: z.number().int().min(0).default(0),
  assetId: z.string().min(1),
  sourceType: z.enum([
    "MUSE_VIDEO",
    "COMFYUI_VIDEO",
    "GENERATED_STILL_IMAGE",
    "AUTHORIZED_STOCK_FOOTAGE",
    "USER_UPLOADED_FOOTAGE",
    "CODE_RENDERED_ANIMATION",
  ]),
  sourceTrimInSec: z.number().min(0).default(0),
  sourceTrimOutSec: z.number().positive(),
  timelineStartSec: z.number().min(0),
  timelineEndSec: z.number().positive(),
  isImportantNarrativeMoment: z.boolean().default(false),
  requestedPanZoom: z.enum(CAMERA_PAN_ZOOM_MODES).default("NONE_LOCKED"),
  effectivePanZoom: z.enum(CAMERA_PAN_ZOOM_MODES).default("NONE_LOCKED"),
  transitionIn: z.enum(APPROVED_TRANSITION_TYPES).default("hard_cut"),
  transitionDurationSec: z.number().min(0).max(2.0).default(0),
  fitStrategy: z.enum(NON_DISTORTING_FIT_STRATEGIES).default("CONTAIN_PAD_SAFE"),
  captionText: z.string().default(""),
});
export type UnifiedVisualTimelineItem = z.infer<typeof unifiedVisualTimelineItemSchema>;

export const unifiedAudioTrackItemSchema = z.object({
  trackId: z.string().min(1),
  assetId: z.string().min(1),
  role: z.enum([
    "LOCKED_NARRATION",
    "EXISTING_NARRATION",
    "VOICEOVER",
    "DIALOGUE",
    "NATIVE_PROVIDER_AUDIO",
    "AMBIENCE",
    "AMBIENT_SOUND",
    "MUSIC",
    "SOUND_EFFECTS",
    "SFX",
    "BACKGROUND_MUSIC",
  ]),
  sourceTrimInSec: z.number().min(0).default(0),
  sourceTrimOutSec: z.number().positive(),
  timelineStartSec: z.number().min(0),
  gainLinear: z.number().min(0).max(2.0).default(1.0),
  duckUnderDialogue: z.boolean().default(false),
  isLockedNarration: z.boolean().default(false),
});
export type UnifiedAudioTrackItem = z.infer<typeof unifiedAudioTrackItemSchema>;

export const dramaticSilenceWindowSchema = z.object({
  windowId: z.string().min(1),
  startSec: z.number().min(0),
  durationSec: z.number().min(0.4).max(6.0),
  reason: z.string().default("Pre-payoff dramatic pause"),
});
export type DramaticSilenceWindow = z.infer<typeof dramaticSilenceWindowSchema>;

/**
 * 4. Audio-First Production Plan Schema
 */
export const audioFirstNarrationSegmentSchema = z.object({
  segmentIndex: z.number().int().min(0),
  chapterIndex: z.number().int().min(0),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  durationSec: z.number().positive(),
  transcriptText: z.string(),
  semanticRole: z.enum(["HOOK", "EXPOSITION", "TURNING_POINT", "EMOTIONAL_PEAK", "CLIFFHANGER"]),
  assignedVisualKind: z.enum(["ANIMATED_MOTION_CLIP", "CINEMATIC_STILL_FRAME"]),
  effectivePanZoom: z.enum(CAMERA_PAN_ZOOM_MODES),
});
export type AudioFirstNarrationSegment = z.infer<typeof audioFirstNarrationSegmentSchema>;

export const audioFirstProductionPlanSchema = z.object({
  schemaVersion: z.literal("6.0").default("6.0"),
  planId: z.string().uuid(),
  title: z.string().min(1),
  narrationStorageKey: z.string().min(1),
  lockedAudioSha256: z.string().length(64),
  isAudioLocked: z.boolean().default(true),
  totalAudioDurationSec: z.number().positive(),
  visualStrategy: z.enum(AUDIO_FIRST_VISUAL_STRATEGIES),
  dnaProhibitsPanZoom: z.boolean().default(false),
  configuredPanZoomMode: z.enum(CAMERA_PAN_ZOOM_MODES).default("NONE_LOCKED"),
  chapterDurationTargetSec: z.number().min(10).max(900).default(120),
  segments: z.array(audioFirstNarrationSegmentSchema).min(1),
  createdAt: z.string(),
});
export type AudioFirstProductionPlan = z.infer<typeof audioFirstProductionPlanSchema>;

/**
 * 5. Unified Render Configuration, Chapter Artifact & Resource Usage Report
 */
export const unifiedRenderJobSpecSchema = z.object({
  schemaVersion: z.literal("6.0").default("6.0"),
  renderJobId: z.string().uuid(),
  projectId: z.string().uuid().nullable().default(null),
  directorSessionId: z.string().uuid().nullable().default(null),
  dnaVersionId: z.string().uuid().nullable().default(null),
  title: z.string().min(1),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]).default("16:9"),
  qualityProfile: z.enum(RENDER_QUALITY_PROFILES).default("MASTER_1080P"),
  targetFps: z.union([z.literal(24), z.literal(30)]).default(30),
  dnaProhibitsPanZoom: z.boolean().default(false),
  stockFootageEnabled: z.boolean().default(false),
  requiresCinematicAnimationOnly: z.boolean().default(false),
  subtitles: z.object({
    embedSoftSubtitles: z.boolean().default(true),
    burnInSubtitles: z.boolean().default(false),
    fontSizePx: z.number().int().min(18).max(96).default(44),
  }),
  branding: z.object({
    enabled: z.boolean().default(false),
    watermarkText: z.string().default("MoonReel Studio"),
    position: z.enum(["top_right", "top_left", "bottom_right"]).default("top_right"),
    opacity: z.number().min(0.1).max(1.0).default(0.72),
  }),
  exportThumbnail: z.boolean().default(true),
  audioMixDna: z.object({
    targetIntegratedLufs: z.number().min(-26).max(-9).default(-14),
    maxTruePeakDbtp: z.number().max(0).default(-1.0),
    bgmDuckUnderDialogueLinear: z.number().min(0.05).max(1.0).default(0.25),
    normalizeLoudness: z.boolean().default(true),
  }),
  assets: z.array(postProductionAssetEntrySchema),
  visualTimeline: z.array(unifiedVisualTimelineItemSchema).min(1),
  audioTracks: z.array(unifiedAudioTrackItemSchema),
  dramaticSilences: z.array(dramaticSilenceWindowSchema).default([]),
});
export type UnifiedRenderJobSpec = z.infer<typeof unifiedRenderJobSpecSchema>;

export const chapterArtifactRecordSchema = z.object({
  chapterIndex: z.number().int().min(0),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  expectedDurationSec: z.number().positive(),
  measuredDurationSec: z.number().positive(),
  storageKey: z.string().min(1),
  sha256: z.string().length(64),
  regeneratedCount: z.number().int().min(0).default(0),
  renderedAt: z.string(),
});
export type ChapterArtifactRecord = z.infer<typeof chapterArtifactRecordSchema>;

export const resourceUsageReportSchema = z.object({
  schemaVersion: z.literal("6.0").default("6.0"),
  renderJobId: z.string().uuid(),
  qualityProfile: z.enum(RENDER_QUALITY_PROFILES),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]),
  outputWidth: z.number().int().positive(),
  outputHeight: z.number().int().positive(),
  chapterCount: z.number().int().min(1),
  regeneratedChaptersOnly: z.boolean().default(false),
  wallTimeMs: z.number().nonnegative(),
  cpuUserMs: z.number().nonnegative(),
  cpuSystemMs: z.number().nonnegative(),
  peakRssBytes: z.number().int().positive(),
  ffmpegPassCount: z.number().int().min(1),
  intermediateBytesWritten: z.number().int().nonnegative(),
  finalOutputBytes: z.number().int().positive(),
  expectedDurationSec: z.number().positive(),
  measuredVideoDurationSec: z.number().positive(),
  measuredAudioDurationSec: z.number().positive(),
  avSyncDriftSec: z.number().nonnegative(),
  measuredIntegratedLufs: z.number().nullable(),
  measuredTruePeakDbtp: z.number().nullable(),
  detectedSilenceCount: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type ResourceUsageReport = z.infer<typeof resourceUsageReportSchema>;

/**
 * 6. Batch Production Campaign & Verified Quota Estimate Schemas
 */
export const BATCH_CAMPAIGN_STATUSES = [
  "DRAFT",
  "RUNNING",
  "PAUSED",
  "COMPLETED",
  "CANCELLED",
] as const;
export type BatchCampaignStatus = (typeof BATCH_CAMPAIGN_STATUSES)[number];

export const BATCH_ITEM_STATUSES = [
  "QUEUED",
  "PLANNING",
  "PLAN_READY",
  "GENERATING",
  "QUOTA_PAUSED",
  "PAUSED",
  "RENDERING",
  "QC_PENDING",
  "QC_REJECTED",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export type BatchItemLifecycleStatus = (typeof BATCH_ITEM_STATUSES)[number];

export const batchItemSpecSchema = z.object({
  itemId: z.string().uuid(),
  orderIndex: z.number().int().min(0),
  priority: z.number().int().min(1).max(100).default(50),
  title: z.string().min(1),
  channelProfileSlug: z.string().default("default-channel"),
  dnaTemplateId: z.string().uuid().nullable().default(null),
  scriptText: z.string().min(1),
  isApprovedScript: z.boolean().default(true),
  targetDurationSec: z.number().positive().default(30),
  aspectRatio: z.enum(["9:16", "16:9", "1:1"]).default("9:16"),
  providerProfileId: z.string().default("muse2api:muse-spark-v1.5"),
  status: z.enum(BATCH_ITEM_STATUSES).default("QUEUED"),
  linkedProjectId: z.string().uuid().nullable().default(null),
  linkedLifecycleId: z.string().uuid().nullable().default(null),
  renderJobId: z.string().uuid().nullable().default(null),
  qaEvaluationId: z.string().uuid().nullable().default(null),
  outputArtifactKey: z.string().nullable().default(null),
  errorMessage: z.string().nullable().default(null),
  stateHistory: z.array(z.string()).default(["QUEUED"]),
});
export type BatchItemSpec = z.infer<typeof batchItemSpecSchema>;

export const verifiedBatchQuotaEstimateSchema = z.object({
  providerProfileId: z.string().min(1),
  totalItems: z.number().int().nonnegative(),
  estimatedKeyframeRequests: z.number().int().nonnegative(),
  estimatedVideoClipRequests: z.number().int().nonnegative(),
  totalRequestedVideoSeconds: z.number().nonnegative(),
  verifiedMaxClipDurationSec: z.number().nonnegative(),
  verifiedDefaultConcurrency: z.number().int().min(1),
  estimatedSerialWallMinutes: z.number().nonnegative(),
  quotaModel: z.string(),
  assumedDailyProductionCapacityUsed: z.literal(false).default(false),
  paidServiceAutoEnabled: z.literal(false).default(false),
  honestQuotaAdvisory: z.string().min(1),
});
export type VerifiedBatchQuotaEstimate = z.infer<typeof verifiedBatchQuotaEstimateSchema>;

export const batchCampaignSchema = z.object({
  schemaVersion: z.literal("6.0").default("6.0"),
  batchId: z.string().uuid(),
  name: z.string().min(1),
  sourceMode: z.enum([
    "ONE_DNA_MULTIPLE_SCRIPTS",
    "MULTI_CHANNEL_PROFILES",
    "CSV_IMPORT",
    "JSON_IMPORT",
    "APPROVED_SCRIPTS_TEMPLATE",
  ]),
  status: z.enum(BATCH_CAMPAIGN_STATUSES).default("DRAFT"),
  priority: z.number().int().min(1).max(100).default(50),
  items: z.array(batchItemSpecSchema).min(1),
  quotaEstimates: z.array(verifiedBatchQuotaEstimateSchema),
  progress: z.object({
    total: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    paused: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    percentComplete: z.number().min(0).max(100),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BatchCampaign = z.infer<typeof batchCampaignSchema>;

/**
 * 7. Configurable Shorts Extraction & Owner Approval Gate Schema
 */
export const configurableShortsPlanConfigSchema = z.object({
  shortCount: z.number().int().min(1).max(10).default(3),
  targetDurationSec: z.number().min(12).max(60).default(32),
  selectionCriteria: z
    .array(z.enum(SHORT_SELECTION_CRITERIA))
    .min(1)
    .default(["HOOK_OPENING", "EMOTIONAL_PEAK", "CLIFFHANGER_ENDING"]),
  captionStyle: z.enum(["BOLD_POP", "CLEAN_EDITORIAL", "MINIMAL_STORY"]).default("BOLD_POP"),
  ctaText: z.string().default("Xem trọn tập trên kênh"),
  brandBadgeText: z.string().default("MOONREEL"),
  accentHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#F5B942"),
  reframingStrategy: z
    .enum(["BLURRED_BACKDROP_16_9_SAFE", "LETTERBOX_CONTAIN_SAFE", "NATIVE_9_16_DIRECT"])
    .default("BLURRED_BACKDROP_16_9_SAFE"),
  autoPublish: z.literal(false).default(false),
});
export type ConfigurableShortsPlanConfig = z.infer<typeof configurableShortsPlanConfigSchema>;

export const extractedShortCandidateSchema = z.object({
  shortCandidateId: z.string().uuid(),
  renderJobId: z.string().uuid().nullable().default(null),
  sourceVideoKey: z.string().min(1),
  sourceAspect: z.enum(["16:9", "9:16", "1:1"]),
  criterion: z.enum(SHORT_SELECTION_CRITERIA),
  hookHeadline: z.string().min(1),
  ctaText: z.string(),
  brandBadgeText: z.string(),
  accentHex: z.string(),
  captionStyle: z.enum(["BOLD_POP", "CLEAN_EDITORIAL", "MINIMAL_STORY"]),
  reframingStrategy: z.enum([
    "BLURRED_BACKDROP_16_9_SAFE",
    "LETTERBOX_CONTAIN_SAFE",
    "NATIVE_9_16_DIRECT",
  ]),
  startSec: z.number().min(0),
  endSec: z.number().positive(),
  durationSec: z.number().positive(),
  narrationExcerpt: z.string(),
  approvalStatus: z
    .enum(["PENDING_OWNER_APPROVAL", "APPROVED", "RENDERED", "REJECTED"])
    .default("PENDING_OWNER_APPROVAL"),
  ownerApprovedBy: z.string().nullable().default(null),
  ownerApprovedAt: z.string().nullable().default(null),
  renderedShortStorageKey: z.string().nullable().default(null),
  autoPublished: z.literal(false).default(false),
});
export type ExtractedShortCandidate = z.infer<typeof extractedShortCandidateSchema>;
