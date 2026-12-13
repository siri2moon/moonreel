/**
 * MoonReel Universal AI Video Production Studio — Unified Architectural Contracts (v1.0)
 * (Task 3 & Task 4): Non-destructive TypeScript & JSON-Schema-backed contracts.
 *
 * Defines:
 *  1. Production Methods & Engine Routing (Capabilities A, G, H, I, J, K)
 *  2. Provider Capability Registry (Rule 3 & Capabilities F, J, K)
 *  3. Hierarchical Video Genre Intelligence (Capability B)
 *  4. Versioned Video DNA Schema & IP Sanitization Firewall (Capabilities A, C, O)
 *  5. Project & Scene Lifecycle State Machines
 *  6. Shared Asset Registry (@char_*, @loc_*, @prop_*) with STRICT ASPECT RATIO LOCK (Capability E)
 *  7. Cross-Language IPC Contract for Python `video-analyzer` Sidecar (Task 3)
 *  8. Feature Flags for Lightweight CPU-Only Hosting + Optional External GPU Workers (Task 4)
 *  9. Observability Telemetry & Automated QA / Style Fidelity Scorecard (Capability N)
 */

import { z } from "zod";
import type { AspectRatio } from "@/db/schema";
import type { GenerationProvider } from "@/lib/providers/types";

/* -------------------------------------------------------------------------- */
/*  1. Production Methods & Engine Routing                                    */
/* -------------------------------------------------------------------------- */

export const PRODUCTION_METHODS = [
  "live_action",
  "ai_video",
  "avatar",
  "cg_3d",
  "code_render",
  "screen_capture",
  "still_motion",
  "static_hold",
  "anim_2d",
  "stop_motion",
  "film_footage",
  "mixed",
] as const;

export type ProductionMethod = (typeof PRODUCTION_METHODS)[number];

export const PRODUCTION_ENGINES = [
  "muse_cinematic",        // Default: Muse keyframe-first + I2V / match-cut short film (Cap H)
  "stickman_model_a",      // Muse / I2V model-driven stickman & hand-drawn chibi (Cap G - Mode A)
  "stickman_code_b",       // Zero-credit CPU-only deterministic layered rig / stroke code engine (Cap G - Mode B)
  "code_motion_graphics",  // Deterministic CPU-only HTML/Canvas/SVG seek(t) -> MP4 engine (Cap I)
  "comfyui_workflow",      // Optional external GPU ComfyUI HTTP/WS workflow adapter (Cap J)
  "stock_media_hybrid",    // Optional CPU-only license-verified Pexels/Pixabay/local B-roll engine (Cap K)
] as const;

export type ProductionEngine = (typeof PRODUCTION_ENGINES)[number];

/* -------------------------------------------------------------------------- */
/*  2. Provider Capability Registry                                           */
/* -------------------------------------------------------------------------- */

export const providerCapabilitiesSchema = z.object({
  providerId: z.string().min(1),
  displayName: z.string().min(1),
  isDefault: z.boolean().default(false),
  isOptional: z.boolean().default(true),
  executionBoundary: z.enum(["docker_http_bridge", "external_gpu_api", "cloud_http_api", "local_cpu_worker"]),
  requiresGpu: z.boolean().default(false),
  supportsChat: z.boolean(),
  supportsImageGeneration: z.boolean(),
  supportsVideoGeneration: z.boolean(),
  supportsFirstFrame: z.boolean(),
  /**
   * Explicitly false for `muse2api` HTTP bridge (`bynne2602` v1.5.4 / `czg86389-hub` v1.6.4),
   * even though internal Muse Web CLI (`/opt/hatch/bin/media-generation`) supports `--last-frame-image`.
   */
  supportsLastFrame: z.boolean(),
  supportsMultiReferenceImages: z.boolean(),
  maxReferenceImages: z.number().int().min(0),
  supportsNativeAudio: z.boolean(),
  supportsAutonomousWebLinks: z.boolean(),
  supportedAspectRatios: z.array(z.enum(["9:16", "16:9", "1:1", "4:3", "3:4"])).min(1),
  minClipDurationSeconds: z.number().positive(),
  maxClipDurationSeconds: z.number().positive(),
  maxPromptChars: z.number().int().positive(),
  nativeVerticalResolution: z.object({ w: z.number().int().positive(), h: z.number().int().positive() }),
  nativeHorizontalResolution: z.object({ w: z.number().int().positive(), h: z.number().int().positive() }),
  requiresAsciiSafePrompt: z.boolean().default(false),
  strictContentFilter: z.boolean().default(true),
});

export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;

/** Verified capability profile for MoonReel's default `bynne2602/muse2api` bridge. */
export const MUSE2API_V15_CAPABILITIES: ProviderCapabilities = {
  providerId: "muse2api",
  displayName: "Meta Muse (via self-hosted muse2api)",
  isDefault: true,
  isOptional: false,
  executionBoundary: "docker_http_bridge",
  requiresGpu: false,
  supportsChat: true,
  supportsImageGeneration: true,
  supportsVideoGeneration: true,
  supportsFirstFrame: true,
  supportsLastFrame: false,
  supportsMultiReferenceImages: false,
  maxReferenceImages: 1,
  supportsNativeAudio: true,
  supportsAutonomousWebLinks: false,
  supportedAspectRatios: ["9:16", "16:9"],
  minClipDurationSeconds: 4,
  maxClipDurationSeconds: 10,
  maxPromptChars: 4000,
  nativeVerticalResolution: { w: 720, h: 1280 },
  nativeHorizontalResolution: { w: 1280, h: 720 },
  requiresAsciiSafePrompt: false,
  strictContentFilter: true,
};

/** Optional external GPL-3.0 ComfyUI HTTP/WebSocket boundary profile (GPU isolated outside MoonReel). */
export const COMFYUI_EXTERNAL_CAPABILITIES: ProviderCapabilities = {
  providerId: "comfyui-external",
  displayName: "External ComfyUI Workflow Server (HTTP/WS)",
  isDefault: false,
  isOptional: true,
  executionBoundary: "external_gpu_api",
  requiresGpu: true,
  supportsChat: false,
  supportsImageGeneration: true,
  supportsVideoGeneration: true,
  supportsFirstFrame: true,
  supportsLastFrame: true,
  supportsMultiReferenceImages: true,
  maxReferenceImages: 4,
  supportsNativeAudio: false,
  supportsAutonomousWebLinks: false,
  supportedAspectRatios: ["9:16", "16:9", "1:1"],
  minClipDurationSeconds: 2,
  maxClipDurationSeconds: 16,
  maxPromptChars: 8000,
  nativeVerticalResolution: { w: 720, h: 1280 },
  nativeHorizontalResolution: { w: 1280, h: 720 },
  requiresAsciiSafePrompt: false,
  strictContentFilter: false,
};

export interface CapabilityAwareGenerationProvider extends GenerationProvider {
  getCapabilities(): Promise<ProviderCapabilities>;
  probeHealth(): Promise<{ healthy: boolean; availableSlots: number; detail?: string }>;
}

/** In-memory Provider Capability Registry with Muse-first default fallback. */
export class ProviderCapabilityRegistry {
  private readonly entries = new Map<string, ProviderCapabilities>();

  constructor(initial: ProviderCapabilities[] = [MUSE2API_V15_CAPABILITIES]) {
    for (const cap of initial) this.register(cap);
  }

  register(capabilities: ProviderCapabilities): void {
    const parsed = providerCapabilitiesSchema.parse(capabilities);
    this.entries.set(parsed.providerId, parsed);
  }

  get(providerId: string): ProviderCapabilities | undefined {
    return this.entries.get(providerId);
  }

  getDefault(): ProviderCapabilities {
    for (const cap of this.entries.values()) {
      if (cap.isDefault) return cap;
    }
    throw new Error("No default provider registered in ProviderCapabilityRegistry");
  }

  listAll(): ProviderCapabilities[] {
    return [...this.entries.values()];
  }
}

/* -------------------------------------------------------------------------- */
/*  3. Hierarchical Video Genre Intelligence                                  */
/* -------------------------------------------------------------------------- */

export const genreHierarchyNodeSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  domain: z.string().min(1),
  formatFamily: z.string().min(1),
  subgenre: z.string().min(1),
  labelVi: z.string().min(1),
  labelEn: z.string().min(1),
  recommendedEngine: z.enum(PRODUCTION_ENGINES),
  fallbackEngine: z.enum(PRODUCTION_ENGINES).default("muse_cinematic"),
  defaultAspectRatio: z.enum(["9:16", "16:9"]),
});

export type GenreHierarchyNode = z.infer<typeof genreHierarchyNodeSchema>;

/* -------------------------------------------------------------------------- */
/*  4. Director Dials & Versioned Video DNA Schema                            */
/* -------------------------------------------------------------------------- */

export const directorDialsSchema = z.object({
  clock: z.enum(["voice", "music_grid", "reads"]),
  continuity: z.enum(["cut_on_beat", "match_cut_chain", "locked_camera_loop", "morph_chain", "chaptered"]),
  register: z.enum(["cinematic_narrative", "clean_premium", "handmade_playful", "editorial_documentary", "kinetic"]),
  textPolicy: z.enum(["subtitles_only", "type_as_hero", "in_world_keywords", "no_text"]),
});

export type DirectorDials = z.infer<typeof directorDialsSchema>;

export const VIDEO_DNA_SCHEMA_VERSION = "1.0" as const;

export const videoDnaSchema = z.object({
  schemaVersion: z.literal(VIDEO_DNA_SCHEMA_VERSION),
  sourceReferenceHash: z.string().regex(/^[a-f0-9]{64}$/),
  genreSlug: z.string().regex(/^[a-z0-9-]+$/),
  productionMethodMix: z.partialRecord(z.enum(PRODUCTION_METHODS), z.number().min(0).max(1)),
  dials: directorDialsSchema,
  temporalPacing: z.object({
    referenceDurationSeconds: z.number().positive(),
    cutsPerMinute: z.number().min(0),
    meanShotSeconds: z.number().positive(),
    minShotSeconds: z.number().positive(),
    maxShotSeconds: z.number().positive(),
    hookWindowSeconds: z.number().min(0.5).max(15),
    heroPayoffRatio: z.number().min(0.4).max(0.98),
    hasAccelerationRun: z.boolean(),
    hasBreathHoldBeforePayoff: z.boolean(),
  }),
  cinematography: z.object({
    aspectRatio: z.enum(["9:16", "16:9"]),
    openingFraming: z.enum(["wide_establishing", "medium_portrait", "macro_detail", "pov_first_person", "graphic_canvas"]),
    shotSizeDistribution: z.object({
      wide: z.number().min(0).max(1),
      medium: z.number().min(0).max(1),
      closeUp: z.number().min(0).max(1),
    }),
    allowedCameraMoves: z.array(z.string().min(1)).min(1),
    bannedVisualTells: z.array(z.string().min(1)).default([]),
    subtitleBottomSafeZoneRatio: z.number().min(0).max(0.4).default(0.15),
  }),
  visualSystem: z.object({
    mediumDescriptor: z.string().min(1),
    fixedCanvasHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullable().default(null),
    paletteRoles: z.object({
      backgroundTone: z.string().min(1),
      primarySurface: z.string().min(1),
      singleAccentMeaning: z.string().min(1),
    }),
    lightingProfile: z.string().min(1),
    contrastProfile: z.enum(["high_key", "low_key", "balanced_natural", "flat_graphic"]),
  }),
  audioProfile: z.object({
    speechDutyCycle: z.number().min(0).max(1),
    targetWordsPerMinute: z.number().min(0).max(260),
    bgmBpmRange: z.tuple([z.number().min(0), z.number().min(0)]).nullable(),
    targetIntegratedLufs: z.number().min(-24).max(-9).default(-14),
    maxTruePeakDbtp: z.number().max(0).default(-1),
    bgmDuckUnderVoiceLinear: z.number().min(0).max(1).default(0.25),
  }),
  narrativeTopology: z.array(
    z.object({
      beatOrder: z.number().int().min(1),
      abstractRole: z.enum([
        "golden_hook",
        "context_setup",
        "assumption_disruption",
        "escalation_beat",
        "insider_mechanism",
        "turn_silence",
        "hero_payoff",
        "open_question_or_cta",
      ]),
      durationShare: z.number().gt(0).lte(1),
      framingRole: z.string().min(1),
      pacingNote: z.string().min(1),
    }),
  ).min(1),
  ipSanitizationAttestation: z.object({
    strippedCharacterNames: z.literal(true),
    strippedVerbatimDialogue: z.literal(true),
    strippedBrandIdentifiers: z.literal(true),
    noSourceMediaFramesRetainedInTemplate: z.literal(true),
  }),
});

export type VideoDna = z.infer<typeof videoDnaSchema>;

const FORBIDDEN_SOURCE_LEAK_PATTERNS = [
  /@[a-zA-Z0-9_]{3,}/,
  /\b(tiktok\.com|douyin\.com|youtube\.com\/watch|instagram\.com\/reel)\b/i,
  /data:image\/[a-z]+;base64,/i,
];

export function validateSanitizedVideoDna(candidate: unknown): VideoDna {
  const parsed = videoDnaSchema.parse(candidate);
  const serialized = JSON.stringify({
    visualSystem: parsed.visualSystem,
    cinematography: parsed.cinematography,
    narrativeTopology: parsed.narrativeTopology,
  });
  for (const pattern of FORBIDDEN_SOURCE_LEAK_PATTERNS) {
    if (pattern.test(serialized)) {
      throw new Error(`IP Sanitization Firewall rejected Video DNA matching forbidden pattern: ${pattern}`);
    }
  }
  return parsed;
}

/* -------------------------------------------------------------------------- */
/*  5. Project & Scene Lifecycle Contracts (Preserving Existing MoonReel)     */
/* -------------------------------------------------------------------------- */

export const LEGACY_PROJECT_STATUSES = [
  "scripting",
  "script_ready",
  "producing",
  "rendering",
  "done",
  "failed",
] as const;

export const UNIVERSAL_WORKFLOW_STAGES = [
  "reference_ingested",
  "analyzing_reference",
  "dna_extracted",
  "template_approved",
  ...LEGACY_PROJECT_STATUSES,
  "qa_validating",
] as const;

export type UniversalWorkflowStage = (typeof UNIVERSAL_WORKFLOW_STAGES)[number];

export const SCENE_LIFECYCLE_STATUSES = [
  "pending",
  "keyframe",
  "video",
  "done",
  "failed",
] as const;

export type SceneLifecycleStatus = (typeof SCENE_LIFECYCLE_STATUSES)[number];

/* -------------------------------------------------------------------------- */
/*  6. Shared Asset Registry (@char_*, @loc_*, @prop_*)                       */
/* -------------------------------------------------------------------------- */

export const consistencyAssetSchema = z.object({
  tag: z.string().regex(/^@(char|loc|prop)_[a-z0-9_]+$/),
  kind: z.enum(["character", "environment", "prop"]),
  name: z.string().min(1),
  verbatimDescriptor: z.string().min(10),
  negativeConstraints: z.array(z.string().min(1)).default([]),
  lockedAspectRatio: z.enum(["9:16", "16:9"]),
  referenceSheetKeys: z.array(z.string().min(1)).default([]),
  spatialOrScaleAnchor: z.string().optional(),
  voiceProfile: z.string().optional(),
});

export type ConsistencyAsset = z.infer<typeof consistencyAssetSchema>;

/* -------------------------------------------------------------------------- */
/*  7. Approved Production Template                                           */
/* -------------------------------------------------------------------------- */

export const approvedTemplateSchema = z.object({
  id: z.string().uuid(),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  nameVi: z.string().min(1),
  nameEn: z.string().min(1),
  status: z.enum(["draft", "pending_review", "approved", "archived"]),
  engine: z.enum(PRODUCTION_ENGINES),
  dna: videoDnaSchema,
  slotContract: z.object({
    requiresRecurringLead: z.boolean(),
    maxCharactersPerShot: z.number().int().min(0).max(3).default(3),
    environmentSlots: z.array(z.string()).default([]),
    propSlots: z.array(z.string()).default([]),
    supportedLanguages: z.array(z.string().min(2)).min(1),
  }),
  strictAspectRatioLock: z.boolean().default(true),
  approvedByOwnerAt: z.string().datetime().nullable(),
});

export type ApprovedProductionTemplate = z.infer<typeof approvedTemplateSchema>;

export function assertTemplateApprovedForProduction(tpl: ApprovedProductionTemplate): void {
  if (tpl.status !== "approved" || !tpl.approvedByOwnerAt) {
    throw new Error(
      `Template "${tpl.slug}" is in status "${tpl.status}" and lacks owner approval. Production blocked by Section 5 gate.`,
    );
  }
}

export function projectTemplateToLegacyNicheDefaults(
  tpl: ApprovedProductionTemplate,
  targetDurationSeconds = 60,
  language = "Vietnamese",
): {
  defaultAspectRatio: AspectRatio;
  sceneSeconds: number;
  sceneCount: number;
  visualStyle: string;
  language: string;
} {
  assertTemplateApprovedForProduction(tpl);
  const sceneSeconds = Math.min(10, Math.max(4, Math.round(tpl.dna.temporalPacing.meanShotSeconds)));
  const sceneCount = Math.max(1, Math.ceil(targetDurationSeconds / sceneSeconds));
  const canvasClause = tpl.dna.visualSystem.fixedCanvasHex
    ? `, fixed solid background ${tpl.dna.visualSystem.fixedCanvasHex} with zero flicker`
    : "";
  return {
    defaultAspectRatio: tpl.dna.cinematography.aspectRatio,
    sceneSeconds,
    sceneCount,
    visualStyle: `${tpl.dna.visualSystem.mediumDescriptor}, ${tpl.dna.visualSystem.lightingProfile}, ${tpl.dna.visualSystem.paletteRoles.backgroundTone}${canvasClause}`,
    language,
  };
}

/* -------------------------------------------------------------------------- */
/*  8. Python `video-analyzer` Sidecar IPC Contract (Task 3)                  */
/* -------------------------------------------------------------------------- */

export const videoAnalyzerRequestSchema = z.object({
  requestId: z.string().uuid(),
  inputVideoKey: z.string().min(1),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  outputPackageKeyPrefix: z.string().min(1),
  enableOptionalStemModels: z.boolean().default(false),
  enableVisionRefinement: z.boolean().default(false),
  reportLanguage: z.enum(["vi", "en"]).default("vi"),
});

export const videoAnalyzerResponseSchema = z.object({
  requestId: z.string().uuid(),
  status: z.enum(["completed", "failed"]),
  videoMdKey: z.string().nullable(),
  breakdownJsonKey: z.string().nullable(),
  shotCount: z.number().int().min(0),
  durationSeconds: z.number().nonnegative(),
  aspectRatio: z.enum(["9:16", "16:9"]),
  productionMethodMix: z.partialRecord(z.enum(PRODUCTION_METHODS), z.number().min(0).max(1)),
  candidateDna: videoDnaSchema.nullable(),
  error: z.string().nullable(),
});

export type VideoAnalyzerRequest = z.infer<typeof videoAnalyzerRequestSchema>;
export type VideoAnalyzerResponse = z.infer<typeof videoAnalyzerResponseSchema>;

/* -------------------------------------------------------------------------- */
/*  9. Feature Flags & Observability Contracts (Task 4)                       */
/* -------------------------------------------------------------------------- */

export const featureFlagsSchema = z.object({
  enableReferenceAnalyzer: z.boolean().default(true),
  /** Disabled by default so CPU-only deployments never auto-download 400MB ONNX/CC-BY-SA stem weights. */
  enableReaStemModels: z.boolean().default(false),
  enableStickmanEngine: z.boolean().default(true),
  enableCodeMotionEngine: z.boolean().default(true),
  /** Disabled unless external GPU ComfyUI URL is configured. */
  enableComfyUiProvider: z.boolean().default(false),
  /** Disabled unless Pexels/Pixabay API key or local B-roll library is configured. */
  enableStockMediaProvider: z.boolean().default(false),
  enableEdgeTtsProvider: z.boolean().default(false),
  enableBurnedSatoriSubtitles: z.boolean().default(true),
  /** Disabled by default on lightweight CPU hosts because PyTorch/open_clip weighs ~350MB+. */
  enableClipIdentityTriage: z.boolean().default(false),
});

export type UniversalFeatureFlags = z.infer<typeof featureFlagsSchema>;

export const observabilityEventSchema = z.object({
  timestamp: z.string().datetime(),
  traceId: z.string().min(8),
  projectId: z.string().uuid().nullable(),
  sceneId: z.string().uuid().nullable(),
  queue: z.string().min(1),
  providerId: z.string().nullable(),
  stage: z.string().min(1),
  outcome: z.enum(["started", "succeeded", "retried", "refused", "paused", "failed"]),
  durationMs: z.number().nonnegative().optional(),
  detail: z.record(z.string(), z.unknown()).default({}),
});

export type ObservabilityEvent = z.infer<typeof observabilityEventSchema>;

/* -------------------------------------------------------------------------- */
/*  10. Automated QA & Style Fidelity Scorecard (Capability N & Section 5)    */
/* -------------------------------------------------------------------------- */

export const FAILURE_CODES = [
  "F-ID-DRIFT",
  "F-DUP-SUBJECT",
  "F-ASPECT-MISMATCH",
  "F-AXIS-SPATIAL",
  "F-CAMERA-DRIFT",
  "F-HOOK-ILLEGIBLE",
  "F-FRAME0-BLACK",
  "F-FLASH-OR-FREEZE",
  "F-LOUDNESS-OUT",
  "F-TEXT-ARTIFACT",
  "F-STYLE-DRIFT",
  "F-IP-OVERLAP",
] as const;

export type FailureCode = (typeof FAILURE_CODES)[number];

export const styleFidelityScorecardSchema = z.object({
  projectId: z.string().uuid(),
  templateId: z.string().uuid(),
  evaluatedAt: z.string().datetime(),
  dimensions: z.object({
    pacingAndCutRhythm: z.number().min(0).max(100),
    cameraAndFramingGrammar: z.number().min(0).max(100),
    visualPaletteAndContrast: z.number().min(0).max(100),
    audioDynamicsAndDutyCycle: z.number().min(0).max(100),
    hookAndCaptionReadability: z.number().min(0).max(100),
    crossShotConsistency: z.number().min(0).max(100),
  }),
  antiCloneOriginalityPassed: z.boolean(),
  weightedOverallScore: z.number().min(0).max(100),
  thresholdToPass: z.number().min(60).max(100).default(82),
  failures: z.array(
    z.object({
      code: z.enum(FAILURE_CODES),
      sceneIndex: z.number().int().min(0).nullable(),
      measuredValue: z.string(),
      expectedTarget: z.string(),
      remediation: z.string(),
    }),
  ),
  passed: z.boolean(),
});

export type StyleFidelityScorecard = z.infer<typeof styleFidelityScorecardSchema>;

export function computeStyleFidelityVerdict(input: {
  projectId: string;
  templateId: string;
  dimensions: StyleFidelityScorecard["dimensions"];
  antiCloneOriginalityPassed: boolean;
  failures?: StyleFidelityScorecard["failures"];
  thresholdToPass?: number;
}): StyleFidelityScorecard {
  const threshold = input.thresholdToPass ?? 82;
  const d = input.dimensions;
  const weighted =
    d.pacingAndCutRhythm * 0.22 +
    d.cameraAndFramingGrammar * 0.18 +
    d.visualPaletteAndContrast * 0.16 +
    d.audioDynamicsAndDutyCycle * 0.14 +
    d.hookAndCaptionReadability * 0.12 +
    d.crossShotConsistency * 0.18;
  const weightedOverallScore = Math.round(weighted * 100) / 100;
  const failures = [...(input.failures ?? [])];
  if (!input.antiCloneOriginalityPassed && !failures.some((f) => f.code === "F-IP-OVERLAP")) {
    failures.push({
      code: "F-IP-OVERLAP",
      sceneIndex: null,
      measuredValue: "antiCloneOriginalityPassed=false",
      expectedTarget: "Zero protected expression overlap with reference video",
      remediation: "Replace subject, dialogue, characters, and audio with original project assets.",
    });
  }
  const hasBlockingFailure = failures.length > 0;
  return styleFidelityScorecardSchema.parse({
    projectId: input.projectId,
    templateId: input.templateId,
    evaluatedAt: new Date().toISOString(),
    dimensions: d,
    antiCloneOriginalityPassed: input.antiCloneOriginalityPassed,
    weightedOverallScore,
    thresholdToPass: threshold,
    failures,
    passed: input.antiCloneOriginalityPassed && !hasBlockingFailure && weightedOverallScore >= threshold,
  });
}
