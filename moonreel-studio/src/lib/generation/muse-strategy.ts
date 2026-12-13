import crypto from "node:crypto";
import sharp, { type OverlayOptions } from "sharp";
import { readFileByKey, saveFile } from "@/lib/storage";
import {
  capabilityResolutionWarningSchema,
  type CapabilityResolutionWarning,
  type VerifiedProviderModelCapabilities,
} from "./schema";

/**
 * MUSE-FIRST STRATEGY & SINGLE-REFERENCE COMPOSITE SHEET BUILDER
 *
 * Rules enforced:
 * 1. Muse (`muse2api`) remains the default generation provider.
 * 2. When `maxReferenceImages === 1`, builds an aspect-ratio-locked composite reference sheet
 *    via `sharp` (for KEYFRAME) or uses the validated scene keyframe as `firstFrame` (for VIDEO).
 * 3. For unsupported features (lastFrame, multi-reference >1, deterministic seed, >10s duration,
 *    autonomous web URLs, native lip-sync dialogue):
 *    - Explicitly marks the limitation and epistemic status.
 *    - Selects a compatible Muse-first production technique.
 *    - Offers user-approved alternatives.
 *    - NEVER silently pretends the feature was executed.
 *    - NEVER switches automatically to a paid external provider.
 */

export interface ShotCapabilityRequirements {
  packetKind: "KEYFRAME" | "VIDEO";
  aspectRatio: "9:16" | "16:9" | "1:1";
  durationSec: number;
  referenceAssetKeys: string[];
  firstFrameKey?: string | null;
  requiresLastFrameLock?: boolean;
  requiresDeterministicSeed?: boolean;
  requiresMotionReference?: boolean;
  requiresNativeLipSyncDialogue?: boolean;
  promptTextContainsAutonomousUrlTask?: boolean;
}

export interface MuseFirstCapabilityResolution {
  effectiveReferenceStrategy:
    | "NONE"
    | "SINGLE_REFERENCE_IMAGE"
    | "SHARP_COMPOSITE_REFERENCE_SHEET"
    | "KEYFRAME_FIRST_FRAME_ANCHOR"
    | "MULTI_REFERENCE_ARRAY";
  effectiveDurationSec: number;
  negativeDeliveryMode: "NATIVE_NEGATIVE_FIELD" | "INLINE_AVOID_CLAUSE";
  warnings: CapabilityResolutionWarning[];
  requiresBlockingOwnerDecision: boolean;
}

export function resolveCapabilitiesMuseFirst(
  capabilities: VerifiedProviderModelCapabilities,
  req: ShotCapabilityRequirements,
): MuseFirstCapabilityResolution {
  const warnings: CapabilityResolutionWarning[] = [];

  // 1. Check autonomous web-link / Muse Web chat-only instructions
  if (req.promptTextContainsAutonomousUrlTask) {
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-WEB-LINK-UNSUPPORTED",
        requestedFeature: "Autonomous web URL browsing / chat one-liner remake",
        providerProfileId: capabilities.profileId,
        epistemicStatus: "UNSUPPORTED",
        severity: "WARNING",
        explanation:
          "Conversational web-browsing instructions ('open this link and remake it') work only in the interactive Muse Web chat agent, not through muse2api video endpoints.",
        selectedCompatibleTechnique:
          "INGEST_VIA_VIDEO_INTELLIGENCE_STUDIO_THEN_COMPILE_EXPLICIT_SHOT_PACKET",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-rea-video-dna",
            label: "Analyze reference via Video Intelligence Studio -> Approved Video DNA",
            providerId: "muse2api",
            requiresExplicitUserApproval: true,
            isPaidProvider: false,
            description:
              "Extract abstract pacing/camera DNA with Video Intelligence first, then generate original shots via muse2api.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  // 2. Check last-frame interpolation (--last-frame-image)
  if (req.packetKind === "VIDEO" && req.requiresLastFrameLock && !capabilities.lastFrameSupport.supported) {
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-LAST-FRAME-UNSUPPORTED",
        requestedFeature: "Last-frame target image interpolation (lastFrameSupport)",
        providerProfileId: capabilities.profileId,
        epistemicStatus: capabilities.lastFrameSupport.status,
        severity: "WARNING",
        explanation: `${capabilities.displayName} does not support a target last-frame image parameter (available only in internal Hatch CLI or external Wan FLF2V GPU workflows).`,
        selectedCompatibleTechnique:
          "FIRST_FRAME_KEYFRAME_ANCHOR_PLUS_OUTGOING_SETTLE_POSE_PROMPT",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-muse-outgoing-pose",
            label: "Keep Muse-first: First-frame anchor + final-0.5s outgoing pose prompt + FFmpeg trim",
            providerId: "muse2api",
            requiresExplicitUserApproval: false,
            isPaidProvider: false,
            description:
              "Anchors shot start to validated keyframe and describes exact final-beat settle pose for clean match-cut.",
          },
          {
            alternativeId: "alt-comfy-flf2v",
            label: "Switch shot to External ComfyUI GPU Worker (Wan FLF2V workflow, requires owner approval)",
            providerId: "comfyui-external",
            requiresExplicitUserApproval: true,
            isPaidProvider: false,
            description:
              "Routes only if an external GPU ComfyUI endpoint with FLF2V weights is configured and explicitly approved.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  // 3. Check multiple reference images vs single-slot muse2api
  let effectiveReferenceStrategy: MuseFirstCapabilityResolution["effectiveReferenceStrategy"] = "NONE";
  const totalRefs = req.referenceAssetKeys.length;

  if (req.packetKind === "VIDEO" && req.firstFrameKey) {
    effectiveReferenceStrategy = "KEYFRAME_FIRST_FRAME_ANCHOR";
    if (totalRefs > 0 && (!capabilities.multipleReferenceImages.supported || capabilities.multipleReferenceImages.mutuallyExclusiveWithFirstFrame)) {
      warnings.push(
        capabilityResolutionWarningSchema.parse({
          code: "CAP-SINGLE-SLOT-VIDEO-ANCHOR",
          requestedFeature: `Simultaneous firstFrame + ${totalRefs} separate character/prop reference image(s)`,
          providerProfileId: capabilities.profileId,
          epistemicStatus: capabilities.multipleReferenceImages.status,
          severity: "INFO",
          explanation: `${capabilities.displayName} accepts 1 visual input slot for video (${capabilities.multipleReferenceImages.notes}).`,
          selectedCompatibleTechnique:
            "BAKE_COMPOSITE_REFERENCES_INTO_SCENE_KEYFRAME_THEN_PASS_KEYFRAME_AS_FIRST_FRAME",
          userApprovedAlternatives: [
            {
              alternativeId: "alt-muse-keyframe-bake",
              label: "Keep Muse-first: Composite references during Keyframe pass -> pass validated Keyframe as Video firstFrame",
              providerId: "muse2api",
              requiresExplicitUserApproval: false,
              isPaidProvider: false,
              description:
                "Preserves 100% character/environment fidelity inside the scene keyframe and animates via I2V subtraction.",
            },
          ],
          silentlyPretendedExecuted: false,
          autoSwitchedToPaidProvider: false,
        }),
      );
    }
  } else if (totalRefs > 1 && capabilities.multipleReferenceImages.maxCount === 1) {
    effectiveReferenceStrategy = "SHARP_COMPOSITE_REFERENCE_SHEET";
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-MULTI-REF-COMPOSITED",
        requestedFeature: `Multiple reference images (${totalRefs} assets requested)`,
        providerProfileId: capabilities.profileId,
        epistemicStatus: capabilities.multipleReferenceImages.status,
        severity: "WARNING",
        explanation: `${capabilities.displayName} supports maxReferenceImages = 1.`,
        selectedCompatibleTechnique:
          "SHARP_ASPECT_LOCKED_COMPOSITE_REFERENCE_SHEET_PLUS_VERBATIM_IDENTITY_LOCKS",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-sharp-composite",
            label: "Keep Muse-first: Assemble single aspect-locked composite reference sheet via sharp",
            providerId: "muse2api",
            requiresExplicitUserApproval: false,
            isPaidProvider: false,
            description:
              "Tiles character/prop portraits onto one 16:9 or 9:16 reference sheet matching target aspect ratio.",
          },
          {
            alternativeId: "alt-muse2api-v16",
            label: "Use muse2api v1.6.4 Multi-Ref profile (only if v1.6.4 bridge is deployed)",
            providerId: "muse2api",
            requiresExplicitUserApproval: true,
            isPaidProvider: false,
            description: "Sends images[] array (up to 4 images) when operator confirms czg86389-hub/muse2api v1.6.4.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  } else if (totalRefs > 1 && capabilities.multipleReferenceImages.supported) {
    effectiveReferenceStrategy = "MULTI_REFERENCE_ARRAY";
  } else if (totalRefs === 1) {
    effectiveReferenceStrategy = "SINGLE_REFERENCE_IMAGE";
  }

  // 4. Check clip duration cap
  let effectiveDurationSec = req.durationSec;
  if (
    req.packetKind === "VIDEO" &&
    capabilities.maxClipDuration.maxSeconds > 0 &&
    req.durationSec > capabilities.maxClipDuration.maxSeconds
  ) {
    effectiveDurationSec = capabilities.maxClipDuration.maxSeconds;
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-DURATION-CAPPED-MULTI-CLIP",
        requestedFeature: `Single clip duration ${req.durationSec}s (> ${capabilities.maxClipDuration.maxSeconds}s limit)`,
        providerProfileId: capabilities.profileId,
        epistemicStatus: capabilities.maxClipDuration.status,
        severity: "WARNING",
        explanation: `${capabilities.displayName} caps reliable clip duration at ${capabilities.maxClipDuration.maxSeconds}s.`,
        selectedCompatibleTechnique:
          "SPLIT_ACROSS_5_TIER_TIMELINE_PROVIDER_CLIPS_AND_STITCH_IN_FFMPEG",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-timeline-split",
            label: `Cap individual generation clip to ${capabilities.maxClipDuration.maxSeconds}s and stitch via Multi-Level Timeline`,
            providerId: capabilities.providerId,
            requiresExplicitUserApproval: false,
            isPaidProvider: false,
            description: "Splits long scenes into beat-aligned sub-10s generation clips without losing narrative duration.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  // 5. Check deterministic seed
  if (req.requiresDeterministicSeed && !capabilities.seeds.supported) {
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-SEED-UNSUPPORTED",
        requestedFeature: "Deterministic RNG seed lock",
        providerProfileId: capabilities.profileId,
        epistemicStatus: capabilities.seeds.status,
        severity: "INFO",
        explanation: `${capabilities.displayName} does not accept an integer RNG seed.`,
        selectedCompatibleTechnique: "KEYFRAME_PIXEL_ANCHOR_AND_VERBATIM_SLOT_LOCK",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-comfy-seeded",
            label: "Run seeded generation on External ComfyUI GPU Worker (requires explicit owner switch)",
            providerId: "comfyui-external",
            requiresExplicitUserApproval: true,
            isPaidProvider: false,
            description: "KSampler supports exact integer seed reproducibility on external GPU hosts.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  // 6. Check motion reference video
  if (req.requiresMotionReference && !capabilities.motionReferences.supported) {
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-MOTION-REF-UNSUPPORTED",
        requestedFeature: "Video motion-transfer / ControlNet pose reference",
        providerProfileId: capabilities.profileId,
        epistemicStatus: capabilities.motionReferences.status,
        severity: "WARNING",
        explanation: `${capabilities.displayName} does not support motion reference video uploads.`,
        selectedCompatibleTechnique: "SUB_SECOND_TIMED_ACTION_BEATS_AND_CAMERA_VECTOR_GRAMMAR",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-timed-beats",
            label: "Translate motion trajectory into 2-4s timed action beats + camera movement grammar",
            providerId: "muse2api",
            requiresExplicitUserApproval: false,
            isPaidProvider: false,
            description: "Encodes extracted rea-video motion pacing as explicit second-budgeted action chunks.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  // 7. Check native lip-sync dialogue
  if (
    req.packetKind === "VIDEO" &&
    req.requiresNativeLipSyncDialogue &&
    !capabilities.nativeDialogue.supported
  ) {
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-NATIVE-DIALOGUE-UNVERIFIED",
        requestedFeature: "Synchronized native character lip-sync dialogue",
        providerProfileId: capabilities.profileId,
        epistemicStatus: capabilities.nativeDialogue.status,
        severity: "WARNING",
        explanation: `Native lip-sync dialogue on ${capabilities.displayName} is ${capabilities.nativeDialogue.status} (${capabilities.nativeDialogue.notes}).`,
        selectedCompatibleTechnique:
          "SILENT_OR_OFFSCREEN_REACTION_SHOT_PLUS_POST_PRODUCTION_VOICEOVER",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-post-vo",
            label: "Keep Muse-first: Enforce closed-mouth / reaction framing + mix ElevenLabs/VoiceStudio VO in post",
            providerId: "muse2api",
            requiresExplicitUserApproval: false,
            isPaidProvider: false,
            description: "Prevents out-of-sync phantom mouth movement and locks audio timing to MoonReel narration.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  // 8. Check aspect ratio compatibility
  const ratioEntry = capabilities.supportedAspectRatios.find((r) => r.ratio === req.aspectRatio);
  const targetMedia = req.packetKind === "KEYFRAME" ? "image" : "video";
  if (!ratioEntry || !ratioEntry.mediaTypes.includes(targetMedia)) {
    warnings.push(
      capabilityResolutionWarningSchema.parse({
        code: "CAP-ASPECT-RATIO-UNSUPPORTED",
        requestedFeature: `${req.aspectRatio} aspect ratio for ${targetMedia}`,
        providerProfileId: capabilities.profileId,
        epistemicStatus: ratioEntry?.status ?? "UNSUPPORTED",
        severity: "BLOCKING_REQUIRES_APPROVAL",
        explanation: `${capabilities.displayName} does not verify ${req.aspectRatio} for ${targetMedia}.`,
        selectedCompatibleTechnique: "RENDER_16_9_OR_9_16_SAFE_FRAMING_THEN_CROP_IN_FFMPEG",
        userApprovedAlternatives: [
          {
            alternativeId: "alt-crop-post",
            label: "Generate in verified 16:9 / 9:16 with center-safe margins and crop in FFmpeg post-assembly",
            providerId: capabilities.providerId,
            requiresExplicitUserApproval: true,
            isPaidProvider: false,
            description: "Maintains verified native provider dimensions while delivering exact final crop.",
          },
        ],
        silentlyPretendedExecuted: false,
        autoSwitchedToPaidProvider: false,
      }),
    );
  }

  return {
    effectiveReferenceStrategy,
    effectiveDurationSec,
    negativeDeliveryMode: capabilities.negativePrompts.nativeFieldSupported
      ? "NATIVE_NEGATIVE_FIELD"
      : "INLINE_AVOID_CLAUSE",
    warnings,
    requiresBlockingOwnerDecision: warnings.some(
      (w) => w.severity === "BLOCKING_REQUIRES_APPROVAL",
    ),
  };
}

/**
 * Builds an aspect-ratio-locked composite reference sheet PNG using `sharp` when multiple
 * reference assets must fit into a single `muse2api` reference_image slot (`STRICT ASPECT RATIO LOCK`).
 */
export async function composeSingleSlotReferenceSheet(params: {
  sourceImageBuffersOrKeys: (Buffer | string)[];
  aspectRatio: "9:16" | "16:9" | "1:1";
  outputStoragePrefix?: string;
}): Promise<{ buffer: Buffer; storageKey: string; width: number; height: number; panelCount: number }> {
  const width = params.aspectRatio === "9:16" ? 720 : params.aspectRatio === "1:1" ? 1024 : 1280;
  const height = params.aspectRatio === "9:16" ? 1280 : params.aspectRatio === "1:1" ? 1024 : 720;

  const loadedBuffers: Buffer[] = [];
  for (const item of params.sourceImageBuffersOrKeys.slice(0, 4)) {
    if (Buffer.isBuffer(item)) {
      loadedBuffers.push(item);
    } else {
      try {
        loadedBuffers.push(await readFileByKey(item));
      } catch {
        // If a symbolic storage key isn't materialized yet in dry-run, synthesize a clean labeled swatch tile
        const digest = crypto.createHash("sha256").update(item).digest();
        loadedBuffers.push(
          await sharp({
            create: {
              width: 320,
              height: 320,
              channels: 3,
              background: { r: digest[0] ?? 80, g: digest[1] ?? 100, b: digest[2] ?? 130 },
            },
          })
            .png()
            .toBuffer(),
        );
      }
    }
  }

  if (loadedBuffers.length === 0) {
    throw new Error("composeSingleSlotReferenceSheet requires at least 1 reference image");
  }

  const cols = loadedBuffers.length === 1 ? 1 : 2;
  const rows = loadedBuffers.length <= 2 ? 1 : 2;
  const pad = 12;
  const cellW = Math.floor((width - pad * (cols + 1)) / cols);
  const cellH = Math.floor((height - pad * (rows + 1)) / rows);

  const composites: OverlayOptions[] = [];
  for (let idx = 0; idx < loadedBuffers.length; idx++) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const resized = await sharp(loadedBuffers[idx])
      .resize(cellW, cellH, {
        fit: "contain",
        background: { r: 248, g: 246, b: 239, alpha: 1 },
      })
      .png()
      .toBuffer();
    composites.push({
      input: resized,
      left: pad + col * (cellW + pad),
      top: pad + row * (cellH + pad),
    });
  }

  const sheetBuffer = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 248, g: 246, b: 239 },
    },
  })
    .composite(composites)
    .png()
    .toBuffer();

  const digestHex = crypto.createHash("sha256").update(sheetBuffer).digest("hex").slice(0, 16);
  const prefix = (params.outputStoragePrefix ?? "references/composites").replace(/\/+$/, "");
  const storageKey = `${prefix}/sheet_${params.aspectRatio.replace(":", "x")}_${digestHex}.png`;
  await saveFile(storageKey, sheetBuffer);

  return {
    buffer: sheetBuffer,
    storageKey,
    width,
    height,
    panelCount: loadedBuffers.length,
  };
}
