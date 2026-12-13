/**
 * Starter Reusable Style Presets, Provider CompatibilityEvaluator &
 * 16-Layer Video DNA Builder (including ReferenceAnalysis -> 16-Layer DNA compiler).
 */
import { createHash } from "node:crypto";
import {
  COMFYUI_EXTERNAL_CAPABILITIES,
  MUSE2API_V15_CAPABILITIES,
  type ProviderCapabilities,
} from "@/lib/contracts/universal-studio";
import type { ReferenceAnalysisRecord } from "@/lib/video-intelligence/schema";
import {
  sixteenLayerVideoDnaSchema,
  type ReusableStylePresetPayload,
  type SixteenLayerVideoDna,
} from "./schema";

export const CODE_MOTION_CAPABILITIES: ProviderCapabilities = {
  providerId: "code-motion",
  displayName: "Deterministic Local Code & Satori Engine (CPU, 0 Quota)",
  isDefault: false,
  isOptional: false,
  executionBoundary: "local_cpu_worker",
  requiresGpu: false,
  supportsChat: false,
  supportsImageGeneration: true,
  supportsVideoGeneration: true,
  supportsFirstFrame: true,
  supportsLastFrame: true,
  supportsMultiReferenceImages: true,
  maxReferenceImages: 8,
  supportsNativeAudio: false,
  supportsAutonomousWebLinks: false,
  supportedAspectRatios: ["9:16", "16:9", "1:1"],
  minClipDurationSeconds: 1,
  maxClipDurationSeconds: 60,
  maxPromptChars: 16000,
  nativeVerticalResolution: { w: 1080, h: 1920 },
  nativeHorizontalResolution: { w: 1920, h: 1080 },
  requiresAsciiSafePrompt: false,
  strictContentFilter: false,
};

export const BUILTIN_PROVIDER_CAPABILITIES: ProviderCapabilities[] = [
  MUSE2API_V15_CAPABILITIES,
  COMFYUI_EXTERNAL_CAPABILITIES,
  CODE_MOTION_CAPABILITIES,
];

export interface StarterStylePresetDef {
  slug: string;
  nameEn: string;
  nameVi: string;
  descriptionEn: string;
  descriptionVi: string;
  visualFamilySlug: string;
  payload: ReusableStylePresetPayload;
}

/**
 * Reusable Visual Style Presets strictly decoupled from narrative genre definitions (Section 4).
 * Can be combined with ANY narrative genre (Finance, Horror, History, Science, Comedy, etc.).
 */
export const STARTER_STYLE_PRESETS: StarterStylePresetDef[] = [
  {
    slug: "warm-paper-wax-crayon",
    nameEn: "Warm Paper Wax-Crayon (#F8F6EF)",
    nameVi: "Sáp màu Vẽ tay Nền giấy ấm (#F8F6EF)",
    descriptionEn: "Anti-flicker #F8F6EF cream paper ground, dark hand-drawn ink outlines, 3 crayon accents, 15% bottom caption zone.",
    descriptionVi: "Nền giấy trắng ấm #F8F6EF chống nhấp nháy, nét mực đen vẽ tay, 3 màu nhấn sáp màu và vùng trống phụ đề 15% đáy.",
    visualFamilySlug: "hand-drawn",
    payload: {
      visualFamilySlug: "hand-drawn",
      previewPaletteHexes: ["#F8F6EF", "#1D1E22", "#E63946", "#219EBC", "#FFB703"],
      visualOverrides: {
        visualFamilySlug: "hand-drawn",
        mediumDescriptor: "Minimalist 2D wax-crayon doodle illustration with thick hand-drawn black ink outlines on warm textured paper",
        fixedCanvasHex: "#F8F6EF",
        textureRealismMode: "wax_crayon_paper",
      },
      colorAndLightingOverrides: {
        colorTemperature: "warm",
        contrastProfile: "flat_graphic",
        paletteHexAnchors: ["#F8F6EF", "#E63946", "#219EBC", "#FFB703"],
        maxSaturatedAccentCount: 3,
        lightingSetup: "Flat even paper illumination with zero vignette or background luminance flicker",
      },
      cameraOverrides: {
        allowedCameraMoves: ["static"],
        lockedTripodOnly: true,
      },
      motionOverrides: {
        motionRegime: "stepped_on_twos",
      },
      typographyOverrides: {
        bottomSafeZoneRatio: 0.15,
        captionPolicy: "burned_satori_captions",
      },
      generationOverrides: {
        workflowMode: "stickman_mode_a",
      },
      requiredRules: [
        {
          ruleId: "preset-crayon-bg",
          parameter: "visual.fixedCanvasHex",
          operator: "eq",
          value: "#F8F6EF",
          statement: "Background canvas must remain locked at #F8F6EF warm paper.",
        },
      ],
      prohibitedCharacteristics: ["photorealistic human skin", "3D raytraced bokeh", "dark vignette corners"],
    },
  },
  {
    slug: "monochrome-stickman-clean",
    nameEn: "Monochrome Minimalist Stickman",
    nameVi: "Người que Tối giản Đen Trắng",
    descriptionEn: "Crisp articulated black ink stick-figures on clean light ground, compatible with Muse Mode A and CPU Mode B.",
    descriptionVi: "Nhân vật người que nét mực đen trên nền sáng sạch, chạy tốt cả Muse Mode A và CPU Mode B không tốn quota.",
    visualFamilySlug: "stickman",
    payload: {
      visualFamilySlug: "stickman",
      previewPaletteHexes: ["#F7F7F7", "#121212", "#D6B783"],
      visualOverrides: {
        visualFamilySlug: "stickman",
        mediumDescriptor: "Clean high-contrast 2D monochrome stickman figure animation on uniform light canvas",
        fixedCanvasHex: "#F7F7F7",
        textureRealismMode: "flat_2d_ink",
      },
      colorAndLightingOverrides: {
        colorTemperature: "neutral",
        contrastProfile: "high_key",
        paletteHexAnchors: ["#F7F7F7", "#121212"],
        maxSaturatedAccentCount: 1,
        lightingSetup: "Uniform bright canvas without directional shadows",
      },
      cameraOverrides: {
        allowedCameraMoves: ["static", "gentle_pan"],
        lockedTripodOnly: false,
      },
      motionOverrides: {
        motionRegime: "articulated_character_action",
      },
      typographyOverrides: {
        bottomSafeZoneRatio: 0.15,
      },
      generationOverrides: {
        workflowMode: "stickman_mode_a",
      },
      requiredRules: [],
      prohibitedCharacteristics: ["photorealistic faces", "cluttered background scenery"],
    },
  },
  {
    slug: "amber-noir-cinematic",
    nameEn: "Amber Noir Low-Key Cinema",
    nameVi: "Điện ảnh Đêm Hổ phách (Amber Noir)",
    descriptionEn: "Deep chiaroscuro shadows, warm tungsten/amber rim light, atmospheric mist and suspense framing.",
    descriptionVi: "Bóng tối tương phản sâu, ánh sáng viền vàng hổ phách ấm, sương đêm giàu chiều sâu điện ảnh.",
    visualFamilySlug: "photorealistic",
    payload: {
      visualFamilySlug: "photorealistic",
      previewPaletteHexes: ["#0B0E17", "#1F2937", "#D97706", "#F59E0B"],
      visualOverrides: {
        visualFamilySlug: "photorealistic",
        mediumDescriptor: "Atmospheric anamorphic cinema with natural film grain and warm tungsten practical lighting",
        fixedCanvasHex: null,
        textureRealismMode: "natural_optical_grain",
      },
      colorAndLightingOverrides: {
        colorTemperature: "warm",
        contrastProfile: "low_key",
        paletteHexAnchors: ["#0B0E17", "#D97706", "#F59E0B"],
        maxSaturatedAccentCount: 2,
        lightingSetup: "Low-key chiaroscuro with practical amber rim lighting and volumetric night haze",
      },
      cameraOverrides: {
        allowedCameraMoves: ["slow_push_in", "static", "slow_pan"],
        lockedTripodOnly: false,
      },
      motionOverrides: {
        motionRegime: "anchored_pose_parallax",
      },
      typographyOverrides: {
        captionPolicy: "soft_srt_only",
      },
      generationOverrides: {
        workflowMode: "muse_keyframe_first",
      },
      requiredRules: [
        {
          ruleId: "preset-noir-contrast",
          parameter: "colorAndLighting.contrastProfile",
          operator: "eq",
          value: "low_key",
          statement: "Lighting must maintain low-key shadow dominance.",
        },
      ],
      prohibitedCharacteristics: ["flat white background", "neon cartoon outlines", "over-saturated daylight"],
    },
  },
  {
    slug: "kinetic-swiss-typography",
    nameEn: "Kinetic Swiss Data & Typography",
    nameVi: "Đồ họa Chữ động & Số liệu Swiss",
    descriptionEn: "Deterministic bold headline typography (>=84px), high-contrast metric cards and spring-driven bar charts.",
    descriptionVi: "Đồ họa chữ tiêu đề lớn (>=84px), thẻ số liệu tương phản cao >=7:1 và biểu đồ chuyển động tất định.",
    visualFamilySlug: "kinetic-typography",
    payload: {
      visualFamilySlug: "kinetic-typography",
      previewPaletteHexes: ["#10141E", "#FFFFFF", "#38BDF8", "#FACC15"],
      visualOverrides: {
        visualFamilySlug: "kinetic-typography",
        mediumDescriptor: "Crisp Swiss grid vector motion graphics with bold display typography and data cards",
        fixedCanvasHex: "#10141E",
        textureRealismMode: "swiss_vector_ui",
      },
      colorAndLightingOverrides: {
        colorTemperature: "cool",
        contrastProfile: "flat_graphic",
        paletteHexAnchors: ["#10141E", "#FFFFFF", "#38BDF8"],
        maxSaturatedAccentCount: 2,
        lightingSetup: "Pure vector luminance with >= 7:1 WCAG AAA foreground-background contrast",
      },
      cameraOverrides: {
        allowedCameraMoves: ["static"],
        lockedTripodOnly: true,
      },
      motionOverrides: {
        motionRegime: "deterministic_spring_code",
      },
      typographyOverrides: {
        captionPolicy: "kinetic_hero_typography",
        minHookFontPx1080: 88,
        minContrastRatio: 7.5,
      },
      generationOverrides: {
        defaultProviderId: "code-motion",
        workflowMode: "code_motion_deterministic",
      },
      requiredRules: [
        {
          ruleId: "preset-kinetic-hook-px",
          parameter: "typography.minHookFontPx1080",
          operator: "gte",
          value: 84,
          statement: "Hero hook typography must be >= 84px on 1080p short edge.",
        },
      ],
      prohibitedCharacteristics: ["diffusion-garbled AI text", "handheld camera shake"],
    },
  },
];

export function computeDnaChecksum(dna: SixteenLayerVideoDna): string {
  return createHash("sha256").update(JSON.stringify(dna)).digest("hex");
}

export function buildStarterSixteenLayerDna(opts?: {
  domainSlug?: string;
  mainGenreSlug?: string;
  subgenreSlug?: string;
  visualFamilySlug?: string;
  aspectRatio?: "9:16" | "16:9";
  language?: string;
}): SixteenLayerVideoDna {
  const aspectRatio = opts?.aspectRatio ?? "9:16";
  const mainGenreSlug = opts?.mainGenreSlug ?? "education";
  const visualFamilySlug = opts?.visualFamilySlug ?? "hand-drawn";
  const isCrayon = visualFamilySlug === "hand-drawn";

  return sixteenLayerVideoDnaSchema.parse({
    schemaVersion: "3.0",
    content: {
      requiredRules: [
        {
          ruleId: "content-no-ip",
          parameter: "content.abstractionBoundary",
          operator: "eq",
          value: "zero_reference_ip_retained",
          statement: "Retain zero characters, dialogue, audio, or branding from reference videos.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Original topic", "Original case studies", "Localized cultural idioms"],
      prohibitedCharacteristics: ["Copied dialogue", "Copied creator catchphrases", "Third-party trademarks"],
      supportingEvidence: [],
      confidence: 0.9,
      userOverrides: [],
      providerLimitations: [],
      params: {
        domainSlug: opts?.domainSlug ?? "nonfiction-knowledge",
        mainGenreSlug,
        subgenreSlug: opts?.subgenreSlug ?? "general",
        microgenreSlug: "general",
        targetAudienceRegister: "educational_explainer",
        abstractionBoundary: "zero_reference_ip_retained",
      },
    },
    narrative: {
      requiredRules: [
        {
          ruleId: "narrative-hook-3s",
          parameter: "narrative.hookDeadlineSec",
          operator: "lte",
          value: 3.0,
          statement: "Opening hook must establish visual and verbal tension within 3.0 seconds.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Number of supporting examples (2–4)", "Closing question vs summary takeaway"],
      prohibitedCharacteristics: ["Slow throat-clearing intro", "Unstructured rambling"],
      supportingEvidence: [],
      confidence: 0.85,
      userOverrides: [],
      providerLimitations: [],
      params: {
        narrativeFormat: "voiceover_monologue",
        hookDeadlineSec: 3.0,
        beatStructure: ["golden_hook", "context_setup", "core_mechanism", "hero_payoff", "clean_close"],
        payoffWindowRatio: [0.68, 0.9],
      },
    },
    emotion: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Warm curiosity", "Urgent warning", "Calm insight"],
      prohibitedCharacteristics: ["Flat monotone pacing without payoff peak"],
      supportingEvidence: [],
      confidence: 0.8,
      userOverrides: [],
      providerLimitations: [],
      params: {
        primaryMood: mainGenreSlug === "horror" ? "dread_and_suspense" : "curiosity_and_clarity",
        tensionCurve: mainGenreSlug === "horror" ? "rising_suspense" : "curiosity_to_aha",
        intensityFloor: 0.35,
        intensityPeak: 0.88,
      },
    },
    visual: {
      requiredRules: [
        {
          ruleId: "visual-aspect-lock",
          parameter: "visual.aspectRatio",
          operator: "eq",
          value: aspectRatio,
          statement: `All visual sheets, keyframes, and clips must lock to ${aspectRatio}.`,
        },
      ],
      preferredRules: [],
      allowedVariations: ["Scene metaphors", "Foreground props"],
      prohibitedCharacteristics: ["Mixed aspect ratio letterboxing", "Mid-video style drift"],
      supportingEvidence: [],
      confidence: 0.86,
      userOverrides: [],
      providerLimitations: [],
      params: {
        visualFamilySlug,
        secondaryHybridFamilySlug: null,
        aspectRatio,
        mediumDescriptor: isCrayon
          ? "2D hand-drawn wax-crayon illustration on warm cream paper (#F8F6EF)"
          : `Cohesive ${visualFamilySlug} visual production medium`,
        fixedCanvasHex: isCrayon ? "#F8F6EF" : null,
        textureRealismMode: isCrayon ? "wax_crayon_paper" : "natural_optical_grain",
      },
    },
    character: {
      requiredRules: [
        {
          ruleId: "char-verbatim-lock",
          parameter: "character.verbatimDescriptorEnforcement",
          operator: "eq",
          value: true,
          statement: "Inject full verbatim character appearance descriptor into every keyframe prompt.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Channel-owned character cast", "Pose and facial expression per beat"],
      prohibitedCharacteristics: ["Reference video characters", "Unplanned duplicate clones in a single frame"],
      supportingEvidence: [],
      confidence: 0.85,
      userOverrides: [],
      providerLimitations: [
        {
          providerId: "muse2api",
          limitation: "POST /v1/videos accepts only 1 reference_image (First Frame).",
          workaround: "Composite multiple character sheets via Sharp into a single Keyframe image first.",
          severity: "workaround_required",
        },
      ],
      params: {
        presenceMode: visualFamilySlug === "stickman" ? "stickman_rig" : "recurring_lead",
        maxCharactersPerShot: 2,
        strictAspectRatioReferenceLock: true,
        verbatimDescriptorEnforcement: true,
      },
    },
    world: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Original locations", "Time of day"],
      prohibitedCharacteristics: ["180-degree spatial axis flips within a continuous scene"],
      supportingEvidence: [],
      confidence: 0.8,
      userOverrides: [],
      providerLimitations: [],
      params: {
        settingArchetype: isCrayon ? "clean_paper_stage" : "grounded_cinematic_location",
        spatialContinuityLock: true,
        scaleLawEnforcement: true,
        environmentDensity: isCrayon ? "minimal_clean_ground" : "focused_stage",
      },
    },
    colorAndLighting: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Secondary prop accent hue"],
      prohibitedCharacteristics: ["Strobing exposure flicker across consecutive clips"],
      supportingEvidence: [],
      confidence: 0.84,
      userOverrides: [],
      providerLimitations: [],
      params: {
        colorTemperature: isCrayon ? "warm" : "neutral",
        contrastProfile: isCrayon ? "flat_graphic" : mainGenreSlug === "horror" ? "low_key" : "balanced_natural",
        paletteHexAnchors: isCrayon ? ["#F8F6EF", "#E63946", "#219EBC", "#FFB703"] : ["#141824", "#D6B783"],
        maxSaturatedAccentCount: 3,
        lightingSetup: isCrayon ? "Even paper lighting" : "Consistent directional key + subtle rim separation",
      },
    },
    camera: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Alternating medium and close-up framing on key turns"],
      prohibitedCharacteristics: ["Nauseating erratic zoom oscillation"],
      supportingEvidence: [],
      confidence: 0.84,
      userOverrides: [],
      providerLimitations: [],
      params: {
        allowedShotSizes: ["wide", "medium", "close_up"],
        allowedCameraMoves: isCrayon ? ["static"] : ["static", "slow_push_in", "gentle_pan"],
        lockedTripodOnly: isCrayon,
        horizonAnd180AxisLock: true,
      },
    },
    motion: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Subject gesture direction", "Secondary environmental motion"],
      prohibitedCharacteristics: ["Impossible physics interactions", "Frozen unintended dead frames"],
      supportingEvidence: [],
      confidence: 0.82,
      userOverrides: [],
      providerLimitations: [],
      params: {
        motionRegime: isCrayon ? "stepped_on_twos" : "articulated_character_action",
        targetOpticalFlowRange: [0.12, 2.4],
        i2vPromptSubtractionEnabled: true,
        physicalRealismCheck: true,
      },
    },
    timeline: {
      requiredRules: [
        {
          ruleId: "timeline-shot-window",
          parameter: "timeline.shotDurationRangeSec",
          operator: "between",
          value: [2.5, 10.0],
          statement: "Individual shot durations must stay within 2.5s–10.0s.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Total episode length scaled by scene count"],
      prohibitedCharacteristics: ["Monotonous >12s unsplit talking holds in short-form vertical videos"],
      supportingEvidence: [],
      confidence: 0.88,
      userOverrides: [],
      providerLimitations: [
        {
          providerId: "muse2api",
          limitation: "Single Muse video generation ceiling is 10 seconds.",
          workaround: "Split beats >10s into 5–8s match-cut shots.",
          severity: "workaround_required",
        },
      ],
      params: {
        targetTotalDurationSecRange: [20, 60],
        medianShotDurationSec: 5.0,
        shotDurationRangeSec: [3.5, 8.0],
        cutsPerMinuteRange: [9, 20],
        masterClock: "voice",
      },
    },
    editing: {
      requiredRules: [
        {
          ruleId: "edit-chain-cap",
          parameter: "editing.maxChainedContinuationShots",
          operator: "lte",
          value: 3,
          statement: "Never chain more than 3 consecutive last-frame continuations without a fresh keyframe.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Subtle dissolve at act break"],
      prohibitedCharacteristics: ["1-frame white flash pops at cut seams"],
      supportingEvidence: [],
      confidence: 0.9,
      userOverrides: [],
      providerLimitations: [
        {
          providerId: "muse2api",
          limitation: "No native --last-frame-image lock in muse2api HTTP.",
          workaround: "Use extractLastFrame continuation capped at MAX_CHAINED_SCENES = 3.",
          severity: "workaround_required",
        },
      ],
      params: {
        dominantTransitions: ["hard_cut", "match_cut"],
        maxChainedContinuationShots: 3,
        beatSyncCutting: true,
        holdLastFrameForVoiceoverPad: true,
      },
    },
    voice: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Narrator voice timbre", "Vietnamese or English delivery"],
      prohibitedCharacteristics: ["Robotic zero-breath wall-to-wall speech"],
      supportingEvidence: [],
      confidence: 0.83,
      userOverrides: [],
      providerLimitations: [],
      params: {
        voiceEnabled: true,
        speechDutyCycleRange: [0.5, 0.78],
        targetWordsPerMinute: 145,
        strategicBreathPauseSec: 0.4,
        defaultLanguage: opts?.language ?? "Vietnamese",
      },
    },
    sound: {
      requiredRules: [
        {
          ruleId: "sound-lufs",
          parameter: "sound.targetIntegratedLufs",
          operator: "between",
          value: [-15.0, -13.0],
          statement: "Master audio loudness must hit -14.0 LUFS ± 1.0 LU.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Royalty-cleared background track instrumentation"],
      prohibitedCharacteristics: ["Copyrighted reference music", "True peak clipping > -1.0 dBTP"],
      supportingEvidence: [],
      confidence: 0.92,
      userOverrides: [],
      providerLimitations: [],
      params: {
        musicRole: "bed_under_vo",
        bgmDuckLinearUnderVoice: 0.25,
        targetIntegratedLufs: -14,
        maxTruePeakDbtp: -1.0,
        cutAlignedSfxAccents: false,
      },
    },
    typography: {
      requiredRules: [
        {
          ruleId: "typo-contrast",
          parameter: "typography.minContrastRatio",
          operator: "gte",
          value: 7.0,
          statement: "On-screen captions and hooks must maintain >= 7.0:1 luminance contrast.",
        },
      ],
      preferredRules: [],
      allowedVariations: ["Accent highlight color on keyword"],
      prohibitedCharacteristics: ["Captions overlapping character faces or cramped < 48px body text"],
      supportingEvidence: [],
      confidence: 0.9,
      userOverrides: [],
      providerLimitations: [],
      params: {
        captionPolicy: isCrayon ? "burned_satori_captions" : "soft_srt_only",
        bottomSafeZoneRatio: 0.15,
        minHookFontPx1080: 84,
        minBodyFontPx1080: 48,
        minContrastRatio: 7.0,
      },
    },
    generation: {
      requiredRules: [],
      preferredRules: [],
      allowedVariations: ["Muse default vs CPU Code Engine for B-mode/typography shots"],
      prohibitedCharacteristics: ["Unbounded blind prompt retries"],
      supportingEvidence: [],
      confidence: 0.88,
      userOverrides: [],
      providerLimitations: [],
      params: {
        defaultProviderId: visualFamilySlug === "kinetic-typography" ? "code-motion" : "muse2api",
        workflowMode:
          visualFamilySlug === "kinetic-typography"
            ? "code_motion_deterministic"
            : visualFamilySlug === "stickman" || isCrayon
              ? "stickman_mode_a"
              : "muse_keyframe_first",
        fallbackProviderIds: ["code-motion"],
        surgicalSingleVariableRetryMax: 2,
      },
    },
    quality: {
      requiredRules: [
        {
          ruleId: "qa-anti-clone",
          parameter: "quality.requireAntiCloneOriginality",
          operator: "eq",
          value: true,
          statement: "Every generated video must pass Anti-Clone Originality verification.",
        },
      ],
      preferredRules: [],
      allowedVariations: [],
      prohibitedCharacteristics: ["Black frame 0", "Unverified IP leakage"],
      supportingEvidence: [],
      confidence: 0.95,
      userOverrides: [],
      providerLimitations: [],
      params: {
        minDnaAlignmentScore: 82,
        requireAntiCloneOriginality: true,
        maxAllowedBlackFrame0LuminanceFloor: 0.02,
        enforceZeroCharacterDuplication: true,
        enforceStrictAspectRatioMatch: true,
      },
    },
  });
}

/**
 * Converts a `ReferenceAnalysisRecord` directly into a structured 16-layer
 * `SixteenLayerVideoDna` object populated with real forensic evidence, measured pacing,
 * confidence scores, and provider limitations — stripping all reference-specific IP.
 */
export function compileAnalysisToSixteenLayerDna(record: ReferenceAnalysisRecord): SixteenLayerVideoDna {
  const ar = record.mediaInfo?.aspectRatio === "16:9" ? "16:9" : "9:16";
  const cls = record.classification;
  const rec = record.recipe;

  const domainSlug = cls?.axes.contentDomain.labels[0]?.slug ?? "nonfiction-knowledge";
  const mainGenreSlug =
    cls?.axes.mainGenre.labels[0]?.slug && cls.axes.mainGenre.labels[0].slug !== "unknown"
      ? cls.axes.mainGenre.labels[0].slug
      : "education";
  const subgenreSlug =
    cls?.axes.subgenre.labels[0]?.slug && cls.axes.subgenre.labels[0].slug !== "unknown"
      ? cls.axes.subgenre.labels[0].slug
      : "general";
  const microgenreSlug =
    cls?.axes.microgenre.labels[0]?.slug && cls.axes.microgenre.labels[0].slug !== "unknown"
      ? cls.axes.microgenre.labels[0].slug
      : "general";
  const primaryFam =
    cls?.visualProductionFamilies[0]?.slug && cls.visualProductionFamilies[0].slug !== "unknown"
      ? cls.visualProductionFamilies[0].slug
      : "photorealistic";
  const secondaryFam =
    cls?.visualProductionFamilies[1]?.slug && cls.visualProductionFamilies[1].slug !== "unknown"
      ? cls.visualProductionFamilies[1].slug
      : null;

  const base = buildStarterSixteenLayerDna({
    domainSlug: domainSlug === "unknown" ? "nonfiction-knowledge" : domainSlug,
    mainGenreSlug,
    subgenreSlug,
    visualFamilySlug: primaryFam,
    aspectRatio: ar,
  });

  const evRefs = record.evidenceLedger.slice(0, 6).map((e) => ({
    evidenceId: e.id,
    sourceAnalysisId: record.id,
    epistemicStatus: e.epistemicStatus,
    timestamps: e.timestamps.slice(0, 3),
    keyframes: e.supportingKeyframes.slice(0, 2),
    summary: e.valueSummary.slice(0, 180),
  }));

  base.content.params.microgenreSlug = microgenreSlug;
  base.content.supportingEvidence = evRefs.slice(0, 2);
  base.content.confidence = cls?.axes.mainGenre.labels[0]?.confidence ?? 0.65;

  base.visual.params.secondaryHybridFamilySlug = cls?.isHybridStyle ? secondaryFam : null;
  base.visual.supportingEvidence = evRefs.slice(0, 3);
  base.visual.confidence = cls?.visualProductionFamilies[0]?.confidence ?? 0.72;

  if (rec) {
    const dist = rec.shotDurationDistribution;
    base.timeline.params.medianShotDurationSec = Math.max(0.4, Math.min(30, dist.medianSec));
    base.timeline.params.shotDurationRangeSec = [
      Math.max(0.3, Number((dist.minSec * 0.85).toFixed(2))),
      Math.min(60, Math.max(dist.minSec + 0.5, Number((dist.maxSec * 1.15).toFixed(2)))),
    ];
    base.timeline.params.cutsPerMinuteRange = [
      Math.max(0, Number((dist.cutsPerMinute * 0.75).toFixed(1))),
      Math.min(180, Number(Math.max(4, dist.cutsPerMinute * 1.25).toFixed(1))),
    ];
    base.timeline.supportingEvidence = evRefs.filter((e) => e.evidenceId.includes("shot"));

    base.colorAndLighting.params.colorTemperature = rec.colorAndLightingPatterns.colorTemperature;
    const validHexes = rec.colorAndLightingPatterns.sampleNeutralizedHexes.filter((h) =>
      /^#[0-9A-Fa-f]{6}$/.test(h),
    );
    if (validHexes.length > 0) {
      base.colorAndLighting.params.paletteHexAnchors = validHexes.slice(0, 5);
    }

    const duty = rec.narrationAndSoundDesign.voiceCoverageRatio;
    base.voice.params.voiceEnabled = duty >= 0.05 || record.inputSource === "videomd_import";
    base.voice.params.speechDutyCycleRange = [
      Number(Math.max(0, duty - 0.15).toFixed(2)),
      Number(Math.min(1, duty + 0.2).toFixed(2)),
    ];

    base.generation.providerLimitations = rec.museFeasibility.muse2ApiConstraints.map((c, idx) => ({
      providerId: "muse2api",
      limitation: c,
      workaround:
        rec.museFeasibility.recommendedWorkarounds[idx] ??
        "Use Keyframe-First or Hybrid Code rendering where applicable.",
      severity: rec.museFeasibility.score0to100 >= 70 ? "workaround_required" : "incompatible",
    }));
  }

  return sixteenLayerVideoDnaSchema.parse(base);
}

export interface ProviderCompatibilitySummary {
  providerId: string;
  displayName: string;
  status: "compatible" | "compatible_with_workarounds" | "incompatible";
  score0to100: number;
  notes: string[];
}

export function evaluateDnaProviderCompatibility(
  dna: SixteenLayerVideoDna,
  providers: ProviderCapabilities[] = BUILTIN_PROVIDER_CAPABILITIES,
): ProviderCompatibilitySummary[] {
  return providers.map((cap) => {
    const notes: string[] = [];
    let score = 92;

    if (!cap.supportedAspectRatios.includes(dna.visual.params.aspectRatio)) {
      score -= 50;
      notes.push(`Aspect ratio ${dna.visual.params.aspectRatio} is not supported natively.`);
    }
    if (dna.timeline.params.medianShotDurationSec > cap.maxClipDurationSeconds) {
      score -= 22;
      notes.push(
        `Median shot (${dna.timeline.params.medianShotDurationSec}s) exceeds max clip duration (${cap.maxClipDurationSeconds}s); must split beats.`,
      );
    }
    if (dna.typography.params.captionPolicy === "kinetic_hero_typography" && cap.providerId === "muse2api") {
      score -= 26;
      notes.push("Hero kinetic typography should be rendered by code-motion/Satori rather than diffusion pixels.");
    }
    if (dna.character.params.maxCharactersPerShot > 1 && !cap.supportsMultiReferenceImages) {
      score -= 8;
      notes.push("Requires Sharp multi-character composite Keyframe-First workaround (1 First Frame limit).");
    }
    if (dna.generation.params.workflowMode === "comfyui_flf2v" && !cap.supportsLastFrame) {
      score -= 35;
      notes.push("Workflow requests strict First+Last frame lock, which this provider does not expose.");
    }
    if (
      cap.providerId === "code-motion" &&
      ["natural_optical_grain", "stylized_3d_cel"].includes(dna.visual.params.textureRealismMode) &&
      dna.visual.params.visualFamilySlug !== "kinetic-typography" &&
      dna.visual.params.visualFamilySlug !== "motion-graphics" &&
      dna.visual.params.visualFamilySlug !== "stickman"
    ) {
      score -= 45;
      notes.push("Local deterministic code engine is tailored for Stickman Mode B & Motion Graphics, not photoreal cinema.");
    }

    const clamped = Math.max(10, Math.min(100, score));
    const status: ProviderCompatibilitySummary["status"] =
      clamped >= 85 ? "compatible" : clamped >= 60 ? "compatible_with_workarounds" : "incompatible";
    if (notes.length === 0) {
      notes.push("Direct native capability fit.");
    }
    return {
      providerId: cap.providerId,
      displayName: cap.displayName,
      status,
      score0to100: clamped,
      notes,
    };
  });
}
