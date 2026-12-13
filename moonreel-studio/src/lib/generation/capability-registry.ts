import { eq } from "drizzle-orm";
import { db } from "@/db";
import { generationProviderProfiles } from "@/db/schema-generation";
import {
  verifiedProviderModelCapabilitiesSchema,
  type VerifiedProviderModelCapabilities,
} from "./schema";

/**
 * 21-DIMENSION VERIFIED PROVIDER & MODEL CAPABILITY REGISTRY
 *
 * Explicitly distinguishes:
 * - VERIFIED: Confirmed directly in MoonReel runtime / audited local repository source code & tests.
 * - DOCUMENTED: Stated in upstream API/README documentation, not executed live in this offline sandbox.
 * - UNVERIFIED: Behaviour reported inconsistently or dependent on volatile web-session tier.
 * - UNSUPPORTED: Confirmed absent on the provider/model interface.
 *
 * CRITICAL RULE: Never assume Muse Web / Hatch Sandbox CLI capabilities equal muse2api capabilities.
 */

export const MUSE2API_V15_SPARK_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    schemaVersion: "5.0",
    profileId: "muse2api:muse-spark-v1.5",
    providerId: "muse2api",
    modelId: "muse-spark-v1.5",
    displayName: "Muse (muse2api v1.5.4 Default Self-Hosted Bridge)",
    isDefault: true,
    isCallable: true,
    isPaidExternalApi: false,
    executionBoundary: "external_http_bridge",
    requiresGpu: false,
    lastVerifiedAt: "2026-12-09T07:45:00.000Z",
    textToImage: {
      supported: true,
      status: "VERIFIED",
      notes: "POST /v1/images/tasks + GET /v1/images/tasks/{id}.",
      evidenceSource: "moonreel-studio/src/lib/providers/muse2api.ts & bynne2602/muse2api@14c2ab9",
    },
    imageToImage: {
      supported: true,
      status: "VERIFIED",
      notes: "Accepts single reference_image in POST /v1/images/tasks or /v1/images/edits.",
      evidenceSource: "bynne2602/muse2api/app.py:1026-1148",
    },
    textToVideo: {
      supported: true,
      status: "VERIFIED",
      notes: "POST /v1/videos without reference_image.",
      evidenceSource: "moonreel-studio/src/lib/providers/muse2api.ts:90-98",
    },
    imageToVideo: {
      supported: true,
      status: "VERIFIED",
      notes: "POST /v1/videos with single reference_image (firstFrame).",
      evidenceSource: "moonreel-studio/src/lib/providers/muse2api.ts:90-98",
    },
    firstFrameSupport: {
      supported: true,
      status: "VERIFIED",
      notes: "Single firstFrame passed via reference_image field.",
      evidenceSource: "bynne2602/muse2api/app.py:1158-1185",
    },
    lastFrameSupport: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Unlike Hatch CLI (--last-frame-image), muse2api exposes no last-frame endpoint.",
      evidenceSource: "bynne2602/muse2api/app.py VideoRequest (lines 425-438)",
    },
    multipleReferenceImages: {
      supported: false,
      maxCount: 1,
      mutuallyExclusiveWithFirstFrame: true,
      status: "UNSUPPORTED",
      notes: "Baseline muse2api v1.5.4 accepts only 1 reference_image string; use sharp composite sheet.",
      evidenceSource: "bynne2602/muse2api/app.py:1029,1162",
    },
    characterReferences: {
      supported: true,
      status: "VERIFIED",
      notes: "Supported via single character portrait or sharp composite turnaround sheet + verbatim Preserve lock.",
      evidenceSource: "moonreel-studio/src/lib/pipeline/jobs.ts & universal-video-skills/references/muse.md",
    },
    motionReferences: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "No motion-transfer / video-controlnet input on muse2api.",
      evidenceSource: "bynne2602/muse2api/app.py",
    },
    nativeAudio: {
      supported: true,
      status: "DOCUMENTED",
      notes: "Muse video clips may carry ambient/music audio tracks, but stream presence varies; verify via ffprobe.",
      evidenceSource: "Muse-animated-short-film/references/05-video-generation.md",
    },
    nativeDialogue: {
      supported: false,
      status: "UNVERIFIED",
      notes: "Lip-sync and multi-line dialogue timing are unreliable; plan voiceover in post-production.",
      evidenceSource: "universal-video-skills/skills/model-adapters/references/muse.md",
    },
    supportedAspectRatios: [
      { ratio: "16:9", mediaTypes: ["image", "video"], status: "VERIFIED" },
      { ratio: "9:16", mediaTypes: ["image", "video"], status: "VERIFIED" },
      { ratio: "1:1", mediaTypes: ["image"], status: "VERIFIED" },
      { ratio: "4:3", mediaTypes: ["video"], status: "UNVERIFIED" },
      { ratio: "3:4", mediaTypes: ["video"], status: "UNVERIFIED" },
    ],
    resolution: {
      tiers: ["720p (1280x720 / 720x1280)"],
      maxWidth: 1280,
      maxHeight: 1280,
      status: "VERIFIED",
      notes: "720p is the verified API delivery resolution for 16:9 and 9:16.",
    },
    maxClipDuration: {
      minSeconds: 4,
      maxSeconds: 10,
      sweetSpotSeconds: 6,
      status: "VERIFIED",
      notes: "muse2api defaults to 6s and caps reliable clips around 10s; split >10s sequences across multi-clip timeline.",
    },
    seeds: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "muse2api browser-driven bridge exposes no deterministic RNG seed parameter.",
      evidenceSource: "bynne2602/muse2api/app.py",
    },
    negativePrompts: {
      nativeFieldSupported: false,
      inlineAvoidClauseSupported: true,
      status: "VERIFIED",
      notes: "No separate negative_prompt JSON parameter; compile negatives into an inline 'Avoid:' block.",
    },
    batchRequests: {
      supported: false,
      maxBatchSize: 1,
      status: "UNSUPPORTED",
      notes: "1 clip/image per task request, serialized by GEN_LOCK semaphore.",
    },
    cancellation: {
      hardServerCancelSupported: false,
      safeClientQueueCancelSupported: true,
      mechanism: "Client AbortSignal + MoonReel job ledger CANCELLED gate (no DELETE /v1/videos/{id} in muse2api).",
      status: "VERIFIED",
    },
    statusPolling: {
      supported: true,
      mechanism: "http_polling",
      defaultPollIntervalMs: 5000,
      maxDeadlineMs: 1200000,
      status: "VERIFIED",
    },
    errorTypes: [
      {
        category: "REFUSAL_TEXT_ONLY",
        retryable: false,
        pausesOnQuota: false,
        detectionPattern: "仅返回文本 | Muse declined to generate media",
        recommendedAction: "Do not blind-retry identical prompt; edit/sanitize prompt before approval.",
      },
      {
        category: "REGION_BLOCKED_403",
        retryable: false,
        pausesOnQuota: true,
        detectionPattern: "403 | 地区限制 | not available in your country",
        recommendedAction: "Pause video jobs and alert operator of account region block.",
      },
      {
        category: "QUOTA_EXHAUSTED",
        retryable: false,
        pausesOnQuota: true,
        detectionPattern: "402 | insufficient_quota | 100% used | 额度已用完",
        recommendedAction: "Transition job to PAUSED_QUOTA and retain production state.",
      },
      {
        category: "RATE_LIMIT_429",
        retryable: true,
        pausesOnQuota: false,
        detectionPattern: "429 | rate_limit_error | busy",
        recommendedAction: "Exponential backoff retry.",
      },
      {
        category: "TIMEOUT",
        retryable: true,
        pausesOnQuota: false,
        detectionPattern: "Timed out waiting for | TimeoutError",
        recommendedAction: "Resume polling existing providerTaskId before submitting any new task.",
      },
    ],
    rateAndQuotaLimitations: {
      defaultConcurrency: 1,
      maxConcurrency: 4,
      maxPromptChars: 4000,
      maxReferenceImageBytes: 25 * 1024 * 1024,
      quotaModel: "self_hosted_session_weekly_pct",
      autoFailoverToPaidForbidden: true,
      status: "VERIFIED",
      notes: "Bounded by MUSE_CONCURRENCY (1..4) and account weekly % quota.",
    },
  });

export const MUSE2API_V16_MULTIREF_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    ...MUSE2API_V15_SPARK_PROFILE,
    profileId: "muse2api:muse-spark-v1.6-multiref",
    modelId: "muse-spark-v1.6-multiref",
    displayName: "Muse (czg86389-hub/muse2api v1.6.4 Multi-Ref Bridge — Opt-In)",
    isDefault: false,
    multipleReferenceImages: {
      supported: true,
      maxCount: 4,
      mutuallyExclusiveWithFirstFrame: true,
      status: "DOCUMENTED",
      notes: "czg86389-hub/muse2api v1.6.4 accepts images[] array (cannot combine legacy image + images[]). Requires operator confirmation of v1.6.4 deployment.",
      evidenceSource: "czg86389-hub/muse2api@ba547d0 tests/test_reference_limits.py",
    },
  });

export const MUSE_WEB_REFERENCE_ONLY_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    ...MUSE2API_V15_SPARK_PROFILE,
    profileId: "muse-web-reference-only:browser-hatch",
    providerId: "muse-web-reference-only",
    modelId: "muse-web-agent-and-hatch-cli",
    displayName: "Muse Web App / Hatch CLI (Reference Documentation Only — NOT muse2api)",
    isDefault: false,
    isCallable: false,
    executionBoundary: "reference_documentation_only",
    lastFrameSupport: {
      supported: true,
      status: "DOCUMENTED",
      notes: "Available ONLY in internal Hatch CLI (--last-frame-image), NOT on muse2api.",
      evidenceSource: "Muse-animated-short-film/references/05-video-generation.md",
    },
    multipleReferenceImages: {
      supported: true,
      maxCount: 4,
      mutuallyExclusiveWithFirstFrame: false,
      status: "DOCUMENTED",
      notes: "Available in Muse Web UI / Hatch CLI multi --image-file, NOT on baseline muse2api v1.5.4.",
      evidenceSource: "Muse-animated-short-film/references/05-video-generation.md",
    },
    rateAndQuotaLimitations: {
      ...MUSE2API_V15_SPARK_PROFILE.rateAndQuotaLimitations,
      quotaModel: "not_applicable",
      notes: "Documentation boundary ensuring web-only one-liners ('open this X link') are never dispatched raw to muse2api.",
    },
  });

export const COMFYUI_FLUX_KEYFRAME_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    schemaVersion: "5.0",
    profileId: "comfyui-external:sdxl-flux-keyframe",
    providerId: "comfyui-external",
    modelId: "sdxl-or-flux-schnell",
    displayName: "ComfyUI External GPU Service — Keyframe T2I / I2I",
    isDefault: false,
    isCallable: true,
    isPaidExternalApi: false,
    executionBoundary: "external_gpu_service",
    requiresGpu: true,
    lastVerifiedAt: "2026-12-09T07:45:00.000Z",
    textToImage: {
      supported: true,
      status: "VERIFIED",
      notes: "POST /prompt with CheckpointLoaderSimple / UNETLoader + KSampler + SaveImage.",
      evidenceSource: "Comfy-Org/ComfyUI@cd68b4f server.py:1166",
    },
    imageToImage: {
      supported: true,
      status: "VERIFIED",
      notes: "POST /upload/image + LoadImage + VAEEncode + KSampler denoise < 1.0.",
      evidenceSource: "Comfy-Org/ComfyUI@cd68b4f server.py:538",
    },
    textToVideo: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Use comfyui-external:wan21-i2v profile for video generation.",
      evidenceSource: "Architecture profile split",
    },
    imageToVideo: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Use comfyui-external:wan21-i2v profile for video generation.",
      evidenceSource: "Architecture profile split",
    },
    firstFrameSupport: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Image model profile.",
      evidenceSource: "N/A",
    },
    lastFrameSupport: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Image model profile.",
      evidenceSource: "N/A",
    },
    multipleReferenceImages: {
      supported: true,
      maxCount: 4,
      mutuallyExclusiveWithFirstFrame: false,
      status: "DOCUMENTED",
      notes: "Multiple LoadImage nodes supported in custom allowlisted workflows.",
      evidenceSource: "ComfyUI server.py",
    },
    characterReferences: {
      supported: true,
      status: "DOCUMENTED",
      notes: "Requires compatible IPAdapter/Flux Kontext weights installed on external GPU host.",
      evidenceSource: "ComfyUI node catalog",
    },
    motionReferences: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Keyframe profile.",
      evidenceSource: "N/A",
    },
    nativeAudio: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Still image output.",
      evidenceSource: "N/A",
    },
    nativeDialogue: {
      supported: false,
      status: "UNSUPPORTED",
      notes: "Still image output.",
      evidenceSource: "N/A",
    },
    supportedAspectRatios: [
      { ratio: "16:9", mediaTypes: ["image"], status: "VERIFIED" },
      { ratio: "9:16", mediaTypes: ["image"], status: "VERIFIED" },
      { ratio: "1:1", mediaTypes: ["image"], status: "VERIFIED" },
      { ratio: "4:3", mediaTypes: ["image"], status: "VERIFIED" },
      { ratio: "3:4", mediaTypes: ["image"], status: "VERIFIED" },
    ],
    resolution: {
      tiers: ["720p", "1024x1024", "1080p"],
      maxWidth: 1920,
      maxHeight: 1920,
      status: "VERIFIED",
      notes: "Bounded by external GPU VRAM.",
    },
    maxClipDuration: {
      minSeconds: 0,
      maxSeconds: 0,
      sweetSpotSeconds: 0,
      status: "VERIFIED",
      notes: "Still image.",
    },
    seeds: {
      supported: true,
      status: "VERIFIED",
      notes: "KSampler deterministic integer seed.",
      evidenceSource: "ComfyUI KSampler node",
    },
    negativePrompts: {
      nativeFieldSupported: true,
      inlineAvoidClauseSupported: true,
      status: "VERIFIED",
      notes: "Dedicated negative CLIPTextEncode conditioning branch.",
    },
    batchRequests: {
      supported: true,
      maxBatchSize: 4,
      status: "VERIFIED",
      notes: "EmptyLatentImage batch_size parameter.",
    },
    cancellation: {
      hardServerCancelSupported: true,
      safeClientQueueCancelSupported: true,
      mechanism: "POST /api/jobs/{job_id}/cancel + POST /interrupt + POST /queue delete",
      status: "VERIFIED",
    },
    statusPolling: {
      supported: true,
      mechanism: "http_polling_and_websocket",
      defaultPollIntervalMs: 2000,
      maxDeadlineMs: 600000,
      status: "VERIFIED",
    },
    errorTypes: [
      {
        category: "UNAPPROVED_COMFY_NODE",
        retryable: false,
        pausesOnQuota: false,
        detectionPattern: "rejected by security allowlist",
        recommendedAction: "Use allowlisted core nodes or request owner security review.",
      },
      {
        category: "MISSING_MODEL_OR_NODE",
        retryable: false,
        pausesOnQuota: false,
        detectionPattern: "missingNodes | missingModels | not in list",
        recommendedAction: "Provision licensed weights manually on external ComfyUI host.",
      },
      {
        category: "GPU_OOM",
        retryable: false,
        pausesOnQuota: true,
        detectionPattern: "CUDA error: out of memory",
        recommendedAction: "Lower resolution/batch size or free ComfyUI VRAM via POST /free.",
      },
      {
        category: "NETWORK_UNREACHABLE",
        retryable: true,
        pausesOnQuota: false,
        detectionPattern: "ComfyUI external service unreachable",
        recommendedAction: "Verify COMFYUI_BASE_URL and run Connection Test.",
      },
    ],
    rateAndQuotaLimitations: {
      defaultConcurrency: 1,
      maxConcurrency: 2,
      maxPromptChars: 10000,
      maxReferenceImageBytes: 50 * 1024 * 1024,
      quotaModel: "local_gpu_vram_bound",
      autoFailoverToPaidForbidden: true,
      status: "VERIFIED",
      notes: "Self-hosted external GPU worker; zero third-party per-second API billing.",
    },
  });

export const COMFYUI_WAN21_VIDEO_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    ...COMFYUI_FLUX_KEYFRAME_PROFILE,
    profileId: "comfyui-external:wan21-i2v",
    modelId: "wan2.1-i2v-14b-720p",
    displayName: "ComfyUI External GPU Service — Wan 2.1 Video (T2V / I2V)",
    textToVideo: {
      supported: true,
      status: "DOCUMENTED",
      notes: "Supported when Wan 2.1 T2V weights are installed on external GPU worker.",
      evidenceSource: "ComfyUI core Wan nodes",
    },
    imageToVideo: {
      supported: true,
      status: "VERIFIED",
      notes: "WanImageToVideo core node workflow template validated.",
      evidenceSource: "comfy-wan21-i2v-clip-v1",
    },
    firstFrameSupport: {
      supported: true,
      status: "VERIFIED",
      notes: "start_image input on WanImageToVideo.",
      evidenceSource: "comfy-wan21-i2v-clip-v1",
    },
    lastFrameSupport: {
      supported: true,
      status: "DOCUMENTED",
      notes: "Supported only when Wan First-Last-Frame (FLF2V) weights/nodes are present on GPU worker.",
      evidenceSource: "ComfyUI Wan FLF2V documentation",
    },
    supportedAspectRatios: [
      { ratio: "16:9", mediaTypes: ["image", "video"], status: "VERIFIED" },
      { ratio: "9:16", mediaTypes: ["image", "video"], status: "VERIFIED" },
      { ratio: "1:1", mediaTypes: ["image", "video"], status: "VERIFIED" },
    ],
    maxClipDuration: {
      minSeconds: 2,
      maxSeconds: 8,
      sweetSpotSeconds: 5,
      status: "DOCUMENTED",
      notes: "81 frames @ 16fps (~5s) is standard 720p VRAM budget on 24GB GPUs.",
    },
  });

export const APIMODELS_PAID_DOCUMENTED_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    ...MUSE2API_V15_SPARK_PROFILE,
    profileId: "apimodels-paid-documented:muse-video",
    providerId: "apimodels-paid-documented",
    modelId: "muse-video",
    displayName: "apimodels.app Commercial Gateway ($0.037/s — Disabled / Never Auto-Switched)",
    isDefault: false,
    isCallable: false,
    isPaidExternalApi: true,
    executionBoundary: "reference_documentation_only",
    multipleReferenceImages: {
      supported: true,
      maxCount: 4,
      mutuallyExclusiveWithFirstFrame: true,
      status: "DOCUMENTED",
      notes: "Either image_url (first frame) OR images[1..4] reference images, never both.",
      evidenceSource: "apimodels/muse-video-prompts README.md lines 242-270",
    },
    maxClipDuration: {
      minSeconds: 4,
      maxSeconds: 20,
      sweetSpotSeconds: 10,
      status: "DOCUMENTED",
      notes: "4-20s documented at $0.037/sec; blocked from automatic failover by MoonReel policy.",
    },
    rateAndQuotaLimitations: {
      ...MUSE2API_V15_SPARK_PROFILE.rateAndQuotaLimitations,
      quotaModel: "paid_per_second_credit",
      autoFailoverToPaidForbidden: true,
      status: "DOCUMENTED",
      notes: "Paid external API ($0.37 per 10s). Disabled by default; never switched to automatically.",
    },
  });

export const MOCK_DETERMINISTIC_PROFILE: VerifiedProviderModelCapabilities =
  verifiedProviderModelCapabilitiesSchema.parse({
    ...MUSE2API_V15_SPARK_PROFILE,
    profileId: "mock-deterministic:studio-v5",
    providerId: "mock-deterministic",
    modelId: "studio-v5-offline-deterministic",
    displayName: "Deterministic Studio Mock Provider (Zero-Quota Dry-Run & CI)",
    isDefault: false,
    isCallable: true,
    isPaidExternalApi: false,
    executionBoundary: "in_process_mock",
    seeds: {
      supported: true,
      status: "VERIFIED",
      notes: "SHA-256 prompt-seeded deterministic sharp PNG & ffmpeg lavfi MP4.",
      evidenceSource: "moonreel-studio/src/lib/providers/mock-provider.ts",
    },
    cancellation: {
      hardServerCancelSupported: true,
      safeClientQueueCancelSupported: true,
      mechanism: "In-memory deterministic task cancellation",
      status: "VERIFIED",
    },
    rateAndQuotaLimitations: {
      defaultConcurrency: 4,
      maxConcurrency: 8,
      maxPromptChars: 8000,
      maxReferenceImageBytes: 25 * 1024 * 1024,
      quotaModel: "unlimited_mock",
      autoFailoverToPaidForbidden: true,
      status: "VERIFIED",
      notes: "Offline deterministic test double.",
    },
  });

export const BUILTIN_PROVIDER_MODEL_PROFILES: VerifiedProviderModelCapabilities[] = [
  MUSE2API_V15_SPARK_PROFILE,
  MUSE2API_V16_MULTIREF_PROFILE,
  COMFYUI_FLUX_KEYFRAME_PROFILE,
  COMFYUI_WAN21_VIDEO_PROFILE,
  MOCK_DETERMINISTIC_PROFILE,
  MUSE_WEB_REFERENCE_ONLY_PROFILE,
  APIMODELS_PAID_DOCUMENTED_PROFILE,
];

export function getBuiltinProviderProfile(
  profileOrProviderId?: string | null,
): VerifiedProviderModelCapabilities {
  if (!profileOrProviderId || profileOrProviderId === "muse2api") {
    return MUSE2API_V15_SPARK_PROFILE;
  }
  const exact = BUILTIN_PROVIDER_MODEL_PROFILES.find((p) => p.profileId === profileOrProviderId);
  if (exact) return exact;
  const byProvider = BUILTIN_PROVIDER_MODEL_PROFILES.find(
    (p) => p.providerId === profileOrProviderId && p.isCallable,
  );
  return byProvider ?? MUSE2API_V15_SPARK_PROFILE;
}

export async function seedProviderProfilesToDb(): Promise<VerifiedProviderModelCapabilities[]> {
  for (const profile of BUILTIN_PROVIDER_MODEL_PROFILES) {
    await db
      .insert(generationProviderProfiles)
      .values({
        profileId: profile.profileId,
        providerId: profile.providerId,
        modelId: profile.modelId,
        displayName: profile.displayName,
        isDefault: profile.isDefault,
        isEnabled: profile.isCallable && !profile.isPaidExternalApi,
        isCallable: profile.isCallable,
        isPaidExternalApi: profile.isPaidExternalApi,
        capabilities: profile,
      })
      .onConflictDoUpdate({
        target: generationProviderProfiles.profileId,
        set: {
          displayName: profile.displayName,
          isDefault: profile.isDefault,
          isCallable: profile.isCallable,
          isPaidExternalApi: profile.isPaidExternalApi,
          capabilities: profile,
          updatedAt: new Date(),
        },
      });
  }
  return BUILTIN_PROVIDER_MODEL_PROFILES;
}

export async function listProviderProfilesFromDb(): Promise<VerifiedProviderModelCapabilities[]> {
  try {
    const rows = await db.select().from(generationProviderProfiles);
    if (rows.length === 0) {
      return await seedProviderProfilesToDb();
    }
    return rows.map((r) => r.capabilities);
  } catch {
    return BUILTIN_PROVIDER_MODEL_PROFILES;
  }
}

export async function getProviderProfileFromDb(
  profileOrProviderId?: string | null,
): Promise<{ profile: VerifiedProviderModelCapabilities; endpointOverride: string | null }> {
  const fallback = getBuiltinProviderProfile(profileOrProviderId);
  try {
    const [row] = await db
      .select()
      .from(generationProviderProfiles)
      .where(eq(generationProviderProfiles.profileId, fallback.profileId))
      .limit(1);
    if (row) {
      return { profile: row.capabilities, endpointOverride: row.endpointOverride ?? null };
    }
  } catch {
    // Offline build fallback
  }
  return { profile: fallback, endpointOverride: null };
}
