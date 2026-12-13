/**
 * PERSISTENT VIDEO DNA LIBRARY: 16-LAYER EXECUTABLE SCHEMA
 *
 * Enforces structured, versioned, machine-executable Video DNA across 16 independent
 * layers, 7 lifecycle states, 5-level deterministic inheritance, provider compatibility
 * constraints, production reuse contracts, and feedback learning candidate revisions.
 */
import { z } from "zod";
import { EPISTEMIC_STATUSES } from "@/lib/video-intelligence/schema";

export const DNA_LIFECYCLE_STATUSES = [
  "DRAFT",
  "ANALYZED",
  "PENDING_REVIEW",
  "APPROVED",
  "ACTIVE",
  "DEPRECATED",
  "ARCHIVED",
] as const;
export type DnaLifecycleStatus = (typeof DNA_LIFECYCLE_STATUSES)[number];

export const IMMUTABLE_DNA_STATUSES: readonly DnaLifecycleStatus[] = [
  "APPROVED",
  "ACTIVE",
] as const;

export const GENRE_MATURITY_LEVELS = [
  "EXPERIMENTAL",
  "APPROVED_PRODUCTION",
] as const;
export type GenreMaturityLevel = (typeof GENRE_MATURITY_LEVELS)[number];

export const TEMPLATE_HIERARCHY_LEVELS = [
  "GENRE",
  "SUBGENRE",
  "STYLE",
] as const;
export type TemplateHierarchyLevel = (typeof TEMPLATE_HIERARCHY_LEVELS)[number];

export const DNA_16_LAYER_KEYS = [
  "content",
  "narrative",
  "emotion",
  "visual",
  "character",
  "world",
  "colorAndLighting",
  "camera",
  "motion",
  "timeline",
  "editing",
  "voice",
  "sound",
  "typography",
  "generation",
  "quality",
] as const;
export type DnaLayerKey = (typeof DNA_16_LAYER_KEYS)[number];

export const DNA_LAYER_LABELS: Record<DnaLayerKey, { index: number; labelEn: string; labelVi: string }> = {
  content: { index: 1, labelEn: "1. Content DNA", labelVi: "1. DNA Nội dung" },
  narrative: { index: 2, labelEn: "2. Narrative DNA", labelVi: "2. DNA Tự sự" },
  emotion: { index: 3, labelEn: "3. Emotion DNA", labelVi: "3. DNA Cảm xúc" },
  visual: { index: 4, labelEn: "4. Visual DNA", labelVi: "4. DNA Thị giác" },
  character: { index: 5, labelEn: "5. Character DNA", labelVi: "5. DNA Nhân vật" },
  world: { index: 6, labelEn: "6. World DNA", labelVi: "6. DNA Thế giới & Bối cảnh" },
  colorAndLighting: { index: 7, labelEn: "7. Color & Lighting DNA", labelVi: "7. DNA Màu sắc & Ánh sáng" },
  camera: { index: 8, labelEn: "8. Camera DNA", labelVi: "8. DNA Máy quay" },
  motion: { index: 9, labelEn: "9. Motion DNA", labelVi: "9. DNA Chuyển động" },
  timeline: { index: 10, labelEn: "10. Timeline DNA", labelVi: "10. DNA Thời lượng & Nhịp độ" },
  editing: { index: 11, labelEn: "11. Editing DNA", labelVi: "11. DNA Dựng phim" },
  voice: { index: 12, labelEn: "12. Voice DNA", labelVi: "12. DNA Giọng đọc" },
  sound: { index: 13, labelEn: "13. Sound DNA", labelVi: "13. DNA Âm thanh & Nhạc nền" },
  typography: { index: 14, labelEn: "14. Typography DNA", labelVi: "14. DNA Chữ & Phụ đề" },
  generation: { index: 15, labelEn: "15. Generation DNA", labelVi: "15. DNA Sinh tạo AI & Engine" },
  quality: { index: 16, labelEn: "16. Quality DNA", labelVi: "16. DNA Kiểm định Chất lượng" },
};

export const dnaRuleOperatorSchema = z.enum([
  "eq",
  "neq",
  "gte",
  "lte",
  "between",
  "in",
  "not_in",
  "must_include",
]);
export type DnaRuleOperator = z.infer<typeof dnaRuleOperatorSchema>;

export const dnaScalarOrRangeSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.tuple([z.number(), z.number()]),
]);
export type DnaRuleValue = z.infer<typeof dnaScalarOrRangeSchema>;

export const dnaRuleConstraintSchema = z.object({
  ruleId: z.string().min(1),
  parameter: z.string().min(1),
  operator: dnaRuleOperatorSchema,
  value: dnaScalarOrRangeSchema,
  statement: z.string().min(1),
});
export type DnaRuleConstraint = z.infer<typeof dnaRuleConstraintSchema>;

export const dnaEvidenceRefSchema = z.object({
  evidenceId: z.string().min(1),
  sourceAnalysisId: z.string().nullable().default(null),
  epistemicStatus: z.enum(EPISTEMIC_STATUSES),
  timestamps: z.array(z.object({ startSec: z.number().min(0), endSec: z.number().min(0) })).default([]),
  keyframes: z.array(z.string()).default([]),
  summary: z.string().min(1),
});
export type DnaEvidenceRef = z.infer<typeof dnaEvidenceRefSchema>;

export const dnaUserOverrideSchema = z.object({
  parameter: z.string().min(1),
  overrideValue: dnaScalarOrRangeSchema,
  reason: z.string().default("Owner override"),
  overriddenAt: z.string(),
});
export type DnaUserOverride = z.infer<typeof dnaUserOverrideSchema>;

export const dnaProviderLimitationSchema = z.object({
  providerId: z.string().min(1),
  limitation: z.string().min(1),
  workaround: z.string().min(1),
  severity: z.enum(["info", "workaround_required", "incompatible"]).default("workaround_required"),
});
export type DnaProviderLimitation = z.infer<typeof dnaProviderLimitationSchema>;

/**
 * Common 8-field governance envelope required on EVERY one of the 16 layers (Section 2).
 */
export function buildLayerSchema<T extends z.ZodTypeAny>(paramsSchema: T) {
  return z.object({
    requiredRules: z.array(dnaRuleConstraintSchema).default([]),
    preferredRules: z.array(dnaRuleConstraintSchema).default([]),
    allowedVariations: z.array(z.string()).default([]),
    prohibitedCharacteristics: z.array(z.string()).default([]),
    supportingEvidence: z.array(dnaEvidenceRefSchema).default([]),
    confidence: z.number().min(0).max(1).default(0.75),
    userOverrides: z.array(dnaUserOverrideSchema).default([]),
    providerLimitations: z.array(dnaProviderLimitationSchema).default([]),
    params: paramsSchema,
  });
}

// 16 Structured Layer Parameter Schemas
export const contentLayerParamsSchema = z.object({
  domainSlug: z.string().min(1),
  mainGenreSlug: z.string().min(1),
  subgenreSlug: z.string().default("general"),
  microgenreSlug: z.string().default("general"),
  targetAudienceRegister: z.enum(["mass_shortform", "educational_explainer", "mature_atmospheric", "family_all_ages", "professional_b2b"]).default("mass_shortform"),
  abstractionBoundary: z.literal("zero_reference_ip_retained").default("zero_reference_ip_retained"),
});

export const narrativeLayerParamsSchema = z.object({
  narrativeFormat: z.enum(["voiceover_monologue", "visual_text_cards", "wordless_parable", "character_dialogue", "ambient_loop", "lyric_mv"]).default("voiceover_monologue"),
  hookDeadlineSec: z.number().min(0.5).max(10).default(3.0),
  beatStructure: z.array(z.string().min(1)).min(1),
  payoffWindowRatio: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).default([0.68, 0.9]),
});

export const emotionLayerParamsSchema = z.object({
  primaryMood: z.string().min(1),
  tensionCurve: z.enum(["steady_calm", "rising_suspense", "curiosity_to_aha", "high_energy_pulse", "melancholic_reflective"]).default("curiosity_to_aha"),
  intensityFloor: z.number().min(0).max(1).default(0.3),
  intensityPeak: z.number().min(0).max(1).default(0.85),
});

export const visualLayerParamsSchema = z.object({
  visualFamilySlug: z.string().min(1),
  secondaryHybridFamilySlug: z.string().nullable().default(null),
  aspectRatio: z.enum(["9:16", "16:9"]).default("9:16"),
  mediumDescriptor: z.string().min(1),
  fixedCanvasHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().default(null),
  textureRealismMode: z.enum(["flat_2d_ink", "wax_crayon_paper", "stylized_3d_cel", "natural_optical_grain", "swiss_vector_ui"]).default("natural_optical_grain"),
});

export const characterLayerParamsSchema = z.object({
  presenceMode: z.enum(["recurring_lead", "ensemble_cast", "stickman_rig", "faceless_hands_broll", "no_characters"]).default("recurring_lead"),
  maxCharactersPerShot: z.number().int().min(0).max(6).default(2),
  strictAspectRatioReferenceLock: z.boolean().default(true),
  verbatimDescriptorEnforcement: z.boolean().default(true),
});

export const worldLayerParamsSchema = z.object({
  settingArchetype: z.string().min(1),
  spatialContinuityLock: z.boolean().default(true),
  scaleLawEnforcement: z.boolean().default(true),
  environmentDensity: z.enum(["minimal_clean_ground", "focused_stage", "rich_cinematic_depth"]).default("focused_stage"),
});

export const colorAndLightingLayerParamsSchema = z.object({
  colorTemperature: z.enum(["warm", "neutral", "cool"]).default("neutral"),
  contrastProfile: z.enum(["high_key", "low_key", "balanced_natural", "flat_graphic"]).default("balanced_natural"),
  paletteHexAnchors: z.array(z.string().regex(/^#[0-9A-Fa-f]{6}$/)).max(6).default([]),
  maxSaturatedAccentCount: z.number().int().min(0).max(6).default(3),
  lightingSetup: z.string().min(1),
});

export const cameraLayerParamsSchema = z.object({
  allowedShotSizes: z.array(z.enum(["extreme_wide", "wide", "medium", "close_up", "macro_insert", "pov"])).min(1),
  allowedCameraMoves: z.array(z.string().min(1)).min(1),
  lockedTripodOnly: z.boolean().default(false),
  horizonAnd180AxisLock: z.boolean().default(true),
});

export const motionLayerParamsSchema = z.object({
  motionRegime: z.enum(["minimal_stillness", "anchored_pose_parallax", "articulated_character_action", "stepped_on_twos", "deterministic_spring_code"]).default("articulated_character_action"),
  targetOpticalFlowRange: z.tuple([z.number().min(0), z.number().min(0)]).default([0.15, 2.5]),
  i2vPromptSubtractionEnabled: z.boolean().default(true),
  physicalRealismCheck: z.boolean().default(true),
});

export const timelineLayerParamsSchema = z.object({
  targetTotalDurationSecRange: z.tuple([z.number().positive(), z.number().positive()]).default([18, 60]),
  medianShotDurationSec: z.number().min(0.4).max(30).default(4.5),
  shotDurationRangeSec: z.tuple([z.number().min(0.3), z.number().max(60)]).default([3.0, 8.0]),
  cutsPerMinuteRange: z.tuple([z.number().min(0), z.number().max(180)]).default([8, 24]),
  masterClock: z.enum(["voice", "music_grid", "reads"]).default("voice"),
});

export const editingLayerParamsSchema = z.object({
  dominantTransitions: z.array(z.enum(["hard_cut", "match_cut", "dissolve", "xfade_smoothstep", "whip_pan", "jump_cut"])).min(1),
  maxChainedContinuationShots: z.number().int().min(0).max(5).default(3),
  beatSyncCutting: z.boolean().default(true),
  holdLastFrameForVoiceoverPad: z.boolean().default(true),
});

export const voiceLayerParamsSchema = z.object({
  voiceEnabled: z.boolean().default(true),
  speechDutyCycleRange: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).default([0.45, 0.78]),
  targetWordsPerMinute: z.number().min(0).max(240).default(145),
  strategicBreathPauseSec: z.number().min(0).max(3).default(0.4),
  defaultLanguage: z.string().default("Vietnamese"),
});

export const soundLayerParamsSchema = z.object({
  musicRole: z.enum(["bed_under_vo", "primary_pulse_driver", "ambient_drone_only", "silent"]).default("bed_under_vo"),
  bgmDuckLinearUnderVoice: z.number().min(0).max(1).default(0.25),
  targetIntegratedLufs: z.number().min(-24).max(-9).default(-14),
  maxTruePeakDbtp: z.number().max(0).default(-1.0),
  cutAlignedSfxAccents: z.boolean().default(false),
});

export const typographyLayerParamsSchema = z.object({
  captionPolicy: z.enum(["soft_srt_only", "burned_satori_captions", "kinetic_hero_typography", "no_captions"]).default("soft_srt_only"),
  bottomSafeZoneRatio: z.number().min(0).max(0.4).default(0.15),
  minHookFontPx1080: z.number().int().min(24).max(220).default(84),
  minBodyFontPx1080: z.number().int().min(18).max(160).default(48),
  minContrastRatio: z.number().min(3).max(21).default(7.0),
});

export const generationLayerParamsSchema = z.object({
  defaultProviderId: z.string().default("muse2api"),
  workflowMode: z.enum(["muse_keyframe_first", "stickman_mode_a", "stickman_mode_b", "code_motion_deterministic", "comfyui_flf2v", "stock_broll_hybrid"]).default("muse_keyframe_first"),
  fallbackProviderIds: z.array(z.string()).default(["code-motion"]),
  surgicalSingleVariableRetryMax: z.number().int().min(0).max(4).default(2),
});

export const qualityLayerParamsSchema = z.object({
  minDnaAlignmentScore: z.number().min(50).max(100).default(82),
  requireAntiCloneOriginality: z.boolean().default(true),
  maxAllowedBlackFrame0LuminanceFloor: z.number().min(0).max(0.2).default(0.02),
  enforceZeroCharacterDuplication: z.boolean().default(true),
  enforceStrictAspectRatioMatch: z.boolean().default(true),
});

export const sixteenLayerVideoDnaSchema = z.object({
  schemaVersion: z.literal("3.0"),
  content: buildLayerSchema(contentLayerParamsSchema),
  narrative: buildLayerSchema(narrativeLayerParamsSchema),
  emotion: buildLayerSchema(emotionLayerParamsSchema),
  visual: buildLayerSchema(visualLayerParamsSchema),
  character: buildLayerSchema(characterLayerParamsSchema),
  world: buildLayerSchema(worldLayerParamsSchema),
  colorAndLighting: buildLayerSchema(colorAndLightingLayerParamsSchema),
  camera: buildLayerSchema(cameraLayerParamsSchema),
  motion: buildLayerSchema(motionLayerParamsSchema),
  timeline: buildLayerSchema(timelineLayerParamsSchema),
  editing: buildLayerSchema(editingLayerParamsSchema),
  voice: buildLayerSchema(voiceLayerParamsSchema),
  sound: buildLayerSchema(soundLayerParamsSchema),
  typography: buildLayerSchema(typographyLayerParamsSchema),
  generation: buildLayerSchema(generationLayerParamsSchema),
  quality: buildLayerSchema(qualityLayerParamsSchema),
});
export type SixteenLayerVideoDna = z.infer<typeof sixteenLayerVideoDnaSchema>;

/**
 * Reusable Visual Style Preset Schema (Section 4: strictly separated from narrative genre definitions!)
 * Only touches visual/aesthetic execution layers (4, 7, 8, 9, 14, 15).
 */
export const reusableStylePresetPayloadSchema = z.object({
  visualFamilySlug: z.string().min(1),
  previewPaletteHexes: z.array(z.string().regex(/^#[0-9A-Fa-f]{6}$/)).min(1).max(6),
  visualOverrides: visualLayerParamsSchema.partial(),
  colorAndLightingOverrides: colorAndLightingLayerParamsSchema.partial(),
  cameraOverrides: cameraLayerParamsSchema.partial(),
  motionOverrides: motionLayerParamsSchema.partial(),
  typographyOverrides: typographyLayerParamsSchema.partial(),
  generationOverrides: generationLayerParamsSchema.partial(),
  requiredRules: z.array(dnaRuleConstraintSchema).default([]),
  prohibitedCharacteristics: z.array(z.string()).default([]),
});
export type ReusableStylePresetPayload = z.infer<typeof reusableStylePresetPayloadSchema>;

/**
 * Niche Channel Profile Extensions (Section 5: all 9 required channel-level DNA parameters).
 */
export const nicheChannelDnaProfileSchema = z.object({
  nicheId: z.string().uuid(),
  compatibleTemplateIds: z.array(z.string().uuid()).default([]),
  defaultTemplateId: z.string().uuid().nullable().default(null),
  defaultGenreSlug: z.string().default("education"),
  defaultStylePresetId: z.string().uuid().nullable().default(null),
  defaultProductionWorkflow: z.enum([
    "muse_keyframe_first",
    "stickman_mode_a",
    "stickman_mode_b",
    "code_motion_deterministic",
    "comfyui_flf2v",
    "stock_broll_hybrid",
  ]).default("muse_keyframe_first"),
  defaultAspectRatio: z.enum(["9:16", "16:9"]).default("9:16"),
  defaultLanguage: z.string().default("Vietnamese"),
  brandAssets: z.object({
    brandName: z.string().default(""),
    logoStorageKey: z.string().nullable().default(null),
    accentHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#D6B783"),
    secondaryHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#141824"),
    watermarkPolicy: z.enum(["none", "corner_subtle", "end_card_only"]).default("none"),
  }).default({
    brandName: "",
    logoStorageKey: null,
    accentHex: "#D6B783",
    secondaryHex: "#141824",
    watermarkPolicy: "none",
  }),
  defaultProviderId: z.string().default("muse2api"),
  customMotionRestrictions: z.object({
    lockedTripodOnly: z.boolean().default(false),
    maxOpticalFlow: z.number().min(0).max(20).nullable().default(null),
    bannedCameraMoves: z.array(z.string()).default([]),
    maxChainedScenes: z.number().int().min(0).max(5).default(3),
  }).default({
    lockedTripodOnly: false,
    maxOpticalFlow: null,
    bannedCameraMoves: [],
    maxChainedScenes: 3,
  }),
  defaultQualityThresholds: z.object({
    minDnaAlignmentScore: z.number().min(50).max(100).default(82),
    targetIntegratedLufs: z.number().min(-24).max(-9).default(-14),
    maxTruePeakDbtp: z.number().max(0).default(-1.0),
    minHookContrastRatio: z.number().min(3).max(21).default(7.0),
    requireAntiCloneOriginality: z.boolean().default(true),
  }).default({
    minDnaAlignmentScore: 82,
    targetIntegratedLufs: -14,
    maxTruePeakDbtp: -1.0,
    minHookContrastRatio: 7.0,
    requireAntiCloneOriginality: true,
  }),
});
export type NicheChannelDnaProfile = z.infer<typeof nicheChannelDnaProfileSchema>;

/**
 * Project-level Overrides (5th level in Genre -> Subgenre -> Style -> Channel -> Project inheritance).
 */
export const projectDnaOverridesSchema = z.object({
  aspectRatioOverride: z.enum(["9:16", "16:9"]).optional(),
  providerIdOverride: z.string().optional(),
  workflowModeOverride: z.enum([
    "muse_keyframe_first",
    "stickman_mode_a",
    "stickman_mode_b",
    "code_motion_deterministic",
    "comfyui_flf2v",
    "stock_broll_hybrid",
  ]).optional(),
  targetDurationSecOverride: z.number().positive().optional(),
  lockedTripodOverride: z.boolean().optional(),
  fixedCanvasHexOverride: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional(),
  captionPolicyOverride: z.enum(["soft_srt_only", "burned_satori_captions", "kinetic_hero_typography", "no_captions"]).optional(),
  customProhibitedCharacteristics: z.array(z.string()).default([]),
});
export type ProjectDnaOverrides = z.infer<typeof projectDnaOverridesSchema>;

/**
 * Portable Production Template Export / Import Bundle Schema (Section 6 & Required Output).
 */
export const videoDnaExportBundleSchema = z.object({
  bundleFormat: z.literal("moonreel-video-dna-bundle"),
  bundleVersion: z.literal("3.0"),
  exportedAt: z.string(),
  template: z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    description: z.string().default(""),
    hierarchyLevel: z.enum(TEMPLATE_HIERARCHY_LEVELS),
    genreSlug: z.string().min(1),
    subgenreSlug: z.string().nullable().default(null),
    maturity: z.enum(GENRE_MATURITY_LEVELS),
    lifecycleStatus: z.enum(DNA_LIFECYCLE_STATUSES),
  }),
  version: z.object({
    versionNumber: z.number().int().min(1),
    changeSummary: z.string(),
    checksumSha256: z.string().min(16),
    sixteenLayers: sixteenLayerVideoDnaSchema,
  }),
  stylePreset: z
    .object({
      slug: z.string().regex(/^[a-z0-9-]+$/),
      name: z.string().min(1),
      payload: reusableStylePresetPayloadSchema,
    })
    .nullable()
    .default(null),
});
export type VideoDnaExportBundle = z.infer<typeof videoDnaExportBundleSchema>;
