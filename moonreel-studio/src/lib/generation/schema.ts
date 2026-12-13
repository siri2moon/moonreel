import { z } from "zod";

/**
 * MUSE PROMPT INTELLIGENCE & GENERATION PROVIDERS
 * Pure Zod contracts & TypeScript types (zero Node-only imports; safe for client & server bundles).
 */

export const CAPABILITY_EPISTEMIC_STATES = [
  "VERIFIED",
  "DOCUMENTED",
  "UNVERIFIED",
  "UNSUPPORTED",
] as const;
export type CapabilityEpistemicState = (typeof CAPABILITY_EPISTEMIC_STATES)[number];

export const GENERATION_PACKET_KINDS = ["KEYFRAME", "VIDEO"] as const;
export type GenerationPacketKind = (typeof GENERATION_PACKET_KINDS)[number];

export const GENERATION_PACKET_STATUSES = [
  "COMPILED",
  "EDITED_DRAFT",
  "APPROVED",
  "SUPERSEDED",
] as const;
export type GenerationPacketStatus = (typeof GENERATION_PACKET_STATUSES)[number];

export const GENERATION_JOB_STATUSES = [
  "QUEUED",
  "SUBMITTING",
  "POLLING",
  "COMPLETED",
  "PAUSED_QUOTA",
  "PAUSED_USER",
  "CANCELLED",
  "FAILED_RETRYABLE",
  "FAILED_TERMINAL",
] as const;
export type GenerationJobStatus = (typeof GENERATION_JOB_STATUSES)[number];

export const PROVIDER_ERROR_CATEGORIES = [
  "REFUSAL_TEXT_ONLY",
  "REGION_BLOCKED_403",
  "QUOTA_EXHAUSTED",
  "RATE_LIMIT_429",
  "TIMEOUT",
  "UPSTREAM_5XX",
  "INVALID_PROMPT_400",
  "UNAPPROVED_COMFY_NODE",
  "MISSING_MODEL_OR_NODE",
  "ARTIFACT_VALIDATION_FAILED",
  "GPU_OOM",
  "NETWORK_UNREACHABLE",
  "CANCELLED_BY_USER",
] as const;
export type ProviderErrorCategory = (typeof PROVIDER_ERROR_CATEGORIES)[number];

export const capabilityFlagSchema = z.object({
  supported: z.boolean(),
  status: z.enum(CAPABILITY_EPISTEMIC_STATES),
  notes: z.string().default(""),
  evidenceSource: z.string().default(""),
});
export type CapabilityFlag = z.infer<typeof capabilityFlagSchema>;

export const providerErrorDescriptorSchema = z.object({
  category: z.enum(PROVIDER_ERROR_CATEGORIES),
  retryable: z.boolean(),
  pausesOnQuota: z.boolean().default(false),
  detectionPattern: z.string(),
  recommendedAction: z.string(),
});

/**
 * 1. Verified 21-Dimension Provider & Model Capability Record
 */
export const verifiedProviderModelCapabilitiesSchema = z.object({
  schemaVersion: z.literal("5.0").default("5.0"),
  profileId: z.string().min(1), // e.g. "muse2api:muse-spark-v1.5"
  providerId: z.string().min(1), // e.g. "muse2api", "comfyui-external", "mock-deterministic"
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  isDefault: z.boolean().default(false),
  isCallable: z.boolean().default(true),
  isPaidExternalApi: z.boolean().default(false),
  executionBoundary: z.enum([
    "external_http_bridge",
    "external_gpu_service",
    "in_process_mock",
    "reference_documentation_only",
  ]),
  requiresGpu: z.boolean().default(false),
  lastVerifiedAt: z.string(),
  // 21 Required Capability Dimensions:
  textToImage: capabilityFlagSchema,
  imageToImage: capabilityFlagSchema,
  textToVideo: capabilityFlagSchema,
  imageToVideo: capabilityFlagSchema,
  firstFrameSupport: capabilityFlagSchema,
  lastFrameSupport: capabilityFlagSchema,
  multipleReferenceImages: z.object({
    supported: z.boolean(),
    maxCount: z.number().int().min(0),
    mutuallyExclusiveWithFirstFrame: z.boolean().default(false),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    notes: z.string().default(""),
    evidenceSource: z.string().default(""),
  }),
  characterReferences: capabilityFlagSchema,
  motionReferences: capabilityFlagSchema,
  nativeAudio: capabilityFlagSchema,
  nativeDialogue: capabilityFlagSchema,
  supportedAspectRatios: z.array(
    z.object({
      ratio: z.enum(["9:16", "16:9", "1:1", "4:3", "3:4"]),
      mediaTypes: z.array(z.enum(["image", "video"])),
      status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    }),
  ),
  resolution: z.object({
    tiers: z.array(z.string()),
    maxWidth: z.number().int().positive(),
    maxHeight: z.number().int().positive(),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    notes: z.string().default(""),
  }),
  maxClipDuration: z.object({
    minSeconds: z.number().min(0),
    maxSeconds: z.number().min(0),
    sweetSpotSeconds: z.number().min(0),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    notes: z.string().default(""),
  }),
  seeds: capabilityFlagSchema,
  negativePrompts: z.object({
    nativeFieldSupported: z.boolean(),
    inlineAvoidClauseSupported: z.boolean(),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    notes: z.string().default(""),
  }),
  batchRequests: z.object({
    supported: z.boolean(),
    maxBatchSize: z.number().int().min(1).default(1),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    notes: z.string().default(""),
  }),
  cancellation: z.object({
    hardServerCancelSupported: z.boolean(),
    safeClientQueueCancelSupported: z.boolean(),
    mechanism: z.string(),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
  }),
  statusPolling: z.object({
    supported: z.boolean(),
    mechanism: z.enum(["http_polling", "http_polling_and_websocket", "synchronous", "none"]),
    defaultPollIntervalMs: z.number().int().min(0),
    maxDeadlineMs: z.number().int().min(0),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
  }),
  errorTypes: z.array(providerErrorDescriptorSchema),
  rateAndQuotaLimitations: z.object({
    defaultConcurrency: z.number().int().min(1),
    maxConcurrency: z.number().int().min(1),
    maxPromptChars: z.number().int().positive(),
    maxReferenceImageBytes: z.number().int().min(0),
    quotaModel: z.enum([
      "self_hosted_session_weekly_pct",
      "local_gpu_vram_bound",
      "paid_per_second_credit",
      "unlimited_mock",
      "not_applicable",
    ]),
    autoFailoverToPaidForbidden: z.literal(true).default(true),
    status: z.enum(CAPABILITY_EPISTEMIC_STATES),
    notes: z.string().default(""),
  }),
});
export type VerifiedProviderModelCapabilities = z.infer<
  typeof verifiedProviderModelCapabilitiesSchema
>;

/**
 * 2. Muse Prompt Intelligence Grammar Contract (Original reusable grammars + strict provenance)
 */
export const PROMPT_GRAMMAR_CATEGORIES = [
  "REFERENCE_SHEET_COMPOSITE",
  "MASTER_CHARACTER_LOCK",
  "MULTI_CLIP_CONTINUITY",
  "TIMED_ACTION_BLOCKS",
  "CAMERA_INSTRUCTION",
  "MOTION_SEQUENCING_I2V_SUBTRACTION",
  "AUDIO_AND_DIALOGUE_POLICY",
  "FORMAT_AND_ASPECT_LOCK",
  "CATEGORIZED_NEGATIVE_CONSTRAINTS",
  "BEAT_BASED_TEMPO_EDITING",
  "CAUSAL_AND_OPTICAL_REALISM",
  "GENRE_SPECIFIC_TECHNIQUE",
] as const;
export type PromptGrammarCategory = (typeof PROMPT_GRAMMAR_CATEGORIES)[number];

export const musePromptGrammarRuleSchema = z.object({
  grammarId: z.string().min(1),
  category: z.enum(PROMPT_GRAMMAR_CATEGORIES),
  titleEn: z.string().min(1),
  titleVi: z.string().min(1),
  applicablePacketKinds: z.array(z.enum(GENERATION_PACKET_KINDS)).min(1),
  compatibleGenres: z.array(z.string()).default(["*"]),
  structuralSyntaxTemplate: z.string().min(1),
  invariantRules: z.array(z.string()).min(1),
  antiPatterns: z.array(z.string()).min(1),
  muse2ApiCompatibilityNote: z.string().min(1),
  provenance: z.object({
    classification: z.enum(["ADAPTED", "INDEPENDENTLY_IMPLEMENTED"]),
    sourceRepositories: z.array(
      z.object({
        repoUrl: z.string().url(),
        commitSha: z.string().min(7),
        license: z.string().min(1),
        attributionNote: z.string().min(1),
      }),
    ),
    containsVerbatimThirdPartyCreatorPrompts: z.literal(false),
  }),
});
export type MusePromptGrammarRule = z.infer<typeof musePromptGrammarRuleSchema>;

/**
 * 3. Capability Warning & Muse-First Compatible Alternative Resolution
 */
export const capabilityResolutionWarningSchema = z.object({
  code: z.string().min(1),
  requestedFeature: z.string().min(1),
  providerProfileId: z.string().min(1),
  epistemicStatus: z.enum(CAPABILITY_EPISTEMIC_STATES),
  severity: z.enum(["INFO", "WARNING", "BLOCKING_REQUIRES_APPROVAL"]),
  explanation: z.string().min(1),
  selectedCompatibleTechnique: z.string().min(1),
  userApprovedAlternatives: z.array(
    z.object({
      alternativeId: z.string().min(1),
      label: z.string().min(1),
      providerId: z.string().min(1),
      requiresExplicitUserApproval: z.boolean().default(true),
      isPaidProvider: z.boolean().default(false),
      description: z.string().min(1),
    }),
  ),
  silentlyPretendedExecuted: z.literal(false).default(false),
  autoSwitchedToPaidProvider: z.literal(false).default(false),
});
export type CapabilityResolutionWarning = z.infer<typeof capabilityResolutionWarningSchema>;

/**
 * 4. Compiled Generation Packet (All 19 Mandatory Sections + Raw vs. Normalized Inspection)
 */
export const compiledGenerationPacketSchema = z.object({
  schemaVersion: z.literal("5.0").default("5.0"),
  packetId: z.string().uuid(),
  directorSessionId: z.string().uuid().nullable().default(null),
  projectId: z.string().uuid().nullable().default(null),
  dnaVersionId: z.string().uuid().nullable().default(null),
  shotId: z.string().min(1),
  clipId: z.string().min(1),
  packetKind: z.enum(GENERATION_PACKET_KINDS),
  status: z.enum(GENERATION_PACKET_STATUSES).default("COMPILED"),
  versionNumber: z.number().int().min(1).default(1),
  providerProfileId: z.string().min(1),
  providerId: z.string().min(1),
  modelId: z.string().min(1),

  // === ALL 19 MANDATORY GENERATION PACKET FIELDS ===
  shotObjective: z.string().min(1),
  visualDescription: z.string().min(1),
  characterIdentityLocks: z.array(
    z.object({
      assetTag: z.string().min(1),
      canonicalDescription: z.string().min(1),
      forbiddenDrift: z.array(z.string()).default([]),
    }),
  ),
  environmentLocks: z.array(
    z.object({
      assetTag: z.string().min(1),
      canonicalDescription: z.string().min(1),
      spatialAnchors: z.array(z.string()).default([]),
    }),
  ),
  propLocks: z.array(
    z.object({
      assetTag: z.string().min(1),
      canonicalDescription: z.string().min(1),
      scaleRule: z.string().default(""),
    }),
  ),
  artDirection: z.object({
    styleEngine: z.string().min(1),
    mediumDescriptor: z.string().min(1),
    fixedCanvasHex: z.string().nullable().default(null),
    paletteRules: z.array(z.string()).default([]),
    realismMode: z.enum(["STYLISED_2D", "CAUSAL_CINEMATIC", "HANDHELD_PHONE_NATURAL"]),
  }),
  composition: z.object({
    shotSize: z.string().min(1),
    subjectPlacement: z.string().min(1),
    captionSafeBottomRatio: z.number().min(0).max(0.4),
    negativeSpacePolicy: z.string().min(1),
  }),
  camera: z.object({
    framing: z.string().min(1),
    lensEquivalent: z.string().min(1),
    movement: z.string().min(1),
    horizonAndAxisLock: z.string().min(1),
  }),
  lighting: z.object({
    keyDirection: z.string().min(1),
    contrastRatio: z.string().min(1),
    colorTemperature: z.string().min(1),
    continuityAnchor: z.string().min(1),
  }),
  timedAction: z.array(
    z.object({
      windowLabel: z.string().min(1), // e.g. "0.0s-2.5s"
      startSec: z.number().min(0),
      endSec: z.number().positive(),
      visibleAction: z.string().min(1),
      beatSyncMarker: z.string().nullable().default(null),
    }),
  ),
  motion: z.object({
    mode: z.enum(["STATIC_KEYFRAME_HOLD", "T2V_FULL_SYNTHESIS", "I2V_SUBTRACTED_MOTION"]),
    primarySubjectMotion: z.string().min(1),
    secondaryEnvironmentMotion: z.string().default("subtle ambient stillness"),
    maxOpticalFlowBudget: z.number().min(0).max(25),
    i2vStaticTokensSubtracted: z.boolean(),
  }),
  dialogueOrSilencePolicy: z.object({
    policy: z.enum([
      "STRICT_SILENT_FOR_POST_VO",
      "SINGLE_LINE_NATIVE_DIALOGUE",
      "AMBIENT_NON_SPEECH_ONLY",
    ]),
    spokenLine: z.string().nullable().default(null),
    speakerTag: z.string().nullable().default(null),
    mouthConstraintInstruction: z.string().min(1),
  }),
  audioRequirements: z.object({
    nativeAudioAction: z.enum(["STRIP_IN_POST", "DUCK_UNDER_VO", "KEEP_PRIMARY", "NOT_APPLICABLE_IMAGE"]),
    ambienceDescriptor: z.string().default(""),
    foleyCues: z.array(z.string()).default([]),
    tempoLockBpm: z.number().positive().nullable().default(null),
    targetIntegratedLufs: z.number().default(-14),
  }),
  format: z.object({
    mediaType: z.enum(["image", "video"]),
    aspectRatio: z.enum(["9:16", "16:9", "1:1"]),
    targetWidth: z.number().int().positive(),
    targetHeight: z.number().int().positive(),
    durationSec: z.number().min(0),
    strictAspectRatioLock: z.boolean().default(true),
  }),
  negativeConstraints: z.object({
    deliveryMode: z.enum(["NATIVE_NEGATIVE_FIELD", "INLINE_AVOID_CLAUSE"]),
    categorized: z.object({
      anatomy: z.array(z.string()).default([]),
      physicsAndMotion: z.array(z.string()).default([]),
      textAndWatermarks: z.array(z.string()).default([]),
      cameraDrift: z.array(z.string()).default([]),
      lookAndPlasticity: z.array(z.string()).default([]),
      continuityDrift: z.array(z.string()).default([]),
    }),
    compiledNegativeString: z.string().min(1),
  }),
  referenceAssets: z.object({
    strategy: z.enum([
      "NONE",
      "SINGLE_REFERENCE_IMAGE",
      "SHARP_COMPOSITE_REFERENCE_SHEET",
      "KEYFRAME_FIRST_FRAME_ANCHOR",
      "MULTI_REFERENCE_ARRAY",
    ]),
    attachedKeys: z.array(z.string()),
    compositeSheetKey: z.string().nullable().default(null),
    aspectRatioVerified: z.boolean().default(true),
  }),
  continuityState: z.object({
    previousShotId: z.string().nullable().default(null),
    nextShotId: z.string().nullable().default(null),
    incomingAnchor: z.string().min(1),
    outgoingAnchor: z.string().min(1),
    screenDirection: z.enum(["LEFT_TO_RIGHT", "RIGHT_TO_LEFT", "CENTER_FRONTAL"]),
    chainedFromPreviousLastFrame: z.boolean().default(false),
  }),
  expectedOutput: z.object({
    expectedExtension: z.enum([".png", ".webp", ".mp4"]),
    expectedMimeType: z.enum(["image/png", "image/webp", "video/mp4"]),
    expectedWidth: z.number().int().positive(),
    expectedHeight: z.number().int().positive(),
    expectedDurationSec: z.number().min(0),
  }),
  validationRequirements: z.object({
    verifyMagicBytes: z.boolean().default(true),
    verifyExactAspectRatio: z.boolean().default(true),
    durationToleranceSec: z.number().min(0).default(1.5),
    maxCastPeopleCount: z.number().int().min(0).nullable().default(null),
    requireAntiCloneCheck: z.boolean().default(true),
  }),

  // === PROMPT INSPECTION, COMPARISON & COST ESTIMATION ===
  rawPrompt: z.string().min(1),
  normalizedPrompt: z.string().min(1),
  appliedGrammarIds: z.array(z.string()),
  capabilityWarnings: z.array(capabilityResolutionWarningSchema),
  estimatedRequirements: z.object({
    promptCharCount: z.number().int().nonnegative(),
    maxPromptCharBudget: z.number().int().positive(),
    referenceSlotCountUsed: z.number().int().nonnegative(),
    maxReferenceSlotsAvailable: z.number().int().nonnegative(),
    estimatedWallTimeSeconds: z.number().positive(),
    quotaCostClass: z.enum(["SELF_HOSTED_MUSE_SESSION", "LOCAL_EXTERNAL_GPU", "MOCK_ZERO_COST", "PAID_BLOCKED"]),
  }),
  editedByUser: z.boolean().default(false),
  approvedBy: z.string().nullable().default(null),
  approvedAt: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CompiledGenerationPacket = z.infer<typeof compiledGenerationPacketSchema>;

export const generationPacketVersionRecordSchema = z.object({
  versionNumber: z.number().int().min(1),
  rawPrompt: z.string().min(1),
  normalizedPrompt: z.string().min(1),
  compiledNegativeString: z.string(),
  editedBy: z.string(),
  editReason: z.string(),
  createdAt: z.string(),
});
export type GenerationPacketVersionRecord = z.infer<typeof generationPacketVersionRecordSchema>;

/**
 * 5. External ComfyUI Workflow & Model License Governance Schemas
 */
export const comfyModelLicenseEntrySchema = z.object({
  modelFilenamePattern: z.string().min(1),
  family: z.string().min(1),
  modality: z.enum(["text-to-image", "image-to-video", "text-to-video", "vae-clip"]),
  spdxOrLicenseName: z.string().min(1),
  commercialUseAllowed: z.boolean(),
  attributionRequired: z.boolean(),
  licenseUrl: z.string().url(),
  notes: z.string(),
});
export type ComfyModelLicenseEntry = z.infer<typeof comfyModelLicenseEntrySchema>;

export const comfyWorkflowTemplateSchema = z.object({
  schemaVersion: z.literal("5.0").default("5.0"),
  templateSlug: z.string().min(1),
  name: z.string().min(1),
  packetKind: z.enum(GENERATION_PACKET_KINDS),
  description: z.string().min(1),
  requiredNodes: z.array(z.string()).min(1),
  requiredModels: z.array(z.string()),
  supportedPlaceholders: z.array(z.string()),
  allowlistValidated: z.boolean(),
  workflowApiJson: z.record(
    z.string(),
    z.object({
      class_type: z.string().min(1),
      inputs: z.record(z.string(), z.unknown()),
      _meta: z.object({ title: z.string().optional() }).optional(),
    }),
  ),
});
export type ComfyWorkflowTemplate = z.infer<typeof comfyWorkflowTemplateSchema>;

/**
 * 6. Generation Reliability Job & Routing Policy Schemas
 */
export const quotaRoutingPolicySchema = z.object({
  pauseOnQuotaExhaustion: z.boolean().default(true),
  allowAuthorizedFallback: z.boolean().default(false),
  authorizedFallbackProfileId: z.string().nullable().default(null),
  allowPaidProviderFallback: z.literal(false).default(false),
  maxConcurrentPerProvider: z.number().int().min(1).max(8).default(1),
});
export type QuotaRoutingPolicy = z.infer<typeof quotaRoutingPolicySchema>;

export const generationJobRecordSchema = z.object({
  schemaVersion: z.literal("5.0").default("5.0"),
  jobId: z.string().uuid(),
  idempotencyKey: z.string().length(64),
  packetId: z.string().uuid(),
  packetVersion: z.number().int().min(1),
  directorSessionId: z.string().uuid().nullable().default(null),
  shotId: z.string().min(1),
  packetKind: z.enum(GENERATION_PACKET_KINDS),
  providerProfileId: z.string().min(1),
  providerId: z.string().min(1),
  regenerationSeq: z.number().int().min(0).default(0),
  parentJobId: z.string().uuid().nullable().default(null),
  status: z.enum(GENERATION_JOB_STATUSES),
  providerTaskId: z.string().nullable().default(null),
  checkpointStage: z.enum([
    "CREATED",
    "SUBMITTED_TASK_ID",
    "POLLING_IN_PROGRESS",
    "DOWNLOADED_RAW",
    "VALIDATED_ARTIFACT",
  ]),
  attemptCount: z.number().int().min(0).default(0),
  maxAttempts: z.number().int().min(1).max(6).default(3),
  nextRetryAt: z.string().nullable().default(null),
  outputArtifactKey: z.string().nullable().default(null),
  artifactValidation: z
    .object({
      passed: z.boolean(),
      byteLength: z.number().int().nonnegative(),
      detectedMime: z.string(),
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      durationSec: z.number().nullable(),
      issues: z.array(z.string()),
    })
    .nullable()
    .default(null),
  lastErrorCategory: z.enum(PROVIDER_ERROR_CATEGORIES).nullable().default(null),
  lastErrorMessage: z.string().nullable().default(null),
  routedFromProviderId: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GenerationJobRecord = z.infer<typeof generationJobRecordSchema>;
