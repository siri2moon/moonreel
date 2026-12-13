import crypto from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { directorConsistencyAssets, directorSessions } from "@/db/schema-director";
import { generationPackets } from "@/db/schema-generation";
import { getBuiltinProviderProfile } from "./capability-registry";
import {
  assertZeroCreatorPromptRedistribution,
  selectApplicableGrammars,
} from "./muse-prompt-intelligence";
import {
  composeSingleSlotReferenceSheet,
  resolveCapabilitiesMuseFirst,
} from "./muse-strategy";
import {
  compiledGenerationPacketSchema,
  type CompiledGenerationPacket,
  type GenerationPacketVersionRecord,
  type VerifiedProviderModelCapabilities,
} from "./schema";

/**
 * DETERMINISTIC 19-SECTION PROMPT COMPILER
 *
 * Pipeline:
 * Video DNA + Storyboard + Asset Bible + Shot Contract + Provider Capabilities + Project Overrides
 *   -> Separate KEYFRAME & VIDEO Compiled Generation Packets.
 */

export interface CompilerVideoDnaInput {
  dnaVersionId?: string | null;
  genreSlug: string;
  mediumDescriptor: string;
  fixedCanvasHex?: string | null;
  paletteRules?: string[];
  lightingDirection?: string;
  contrastProfile?: string;
  colorTemperature?: string;
  captionSafeBottomRatio?: number;
  targetIntegratedLufs?: number;
  tempoLockBpm?: number | null;
  bannedVisualTells?: string[];
  realismMode?: "STYLISED_2D" | "CAUSAL_CINEMATIC" | "HANDHELD_PHONE_NATURAL";
}

export interface CompilerAssetBibleInput {
  characters: {
    assetTag: string;
    canonicalDescription: string;
    referenceImageKey?: string | null;
    forbiddenDrift?: string[];
  }[];
  environments: {
    assetTag: string;
    canonicalDescription: string;
    referenceImageKey?: string | null;
    spatialAnchors?: string[];
  }[];
  props: {
    assetTag: string;
    canonicalDescription: string;
    referenceImageKey?: string | null;
    scaleRule?: string;
  }[];
}

export interface CompilerShotContractInput {
  shotId: string;
  clipId: string;
  shotObjective: string;
  visualSummary: string;
  styleEngine: string;
  aspectRatio: "9:16" | "16:9" | "1:1";
  durationSec: number;
  shotSize?: string;
  subjectPlacement?: string;
  cameraFraming?: string;
  lensEquivalent?: string;
  cameraMovement?: string;
  horizonAndAxisLock?: string;
  timedBeats?: {
    startSec: number;
    endSec: number;
    visibleAction: string;
    beatSyncMarker?: string | null;
  }[];
  primaryMotion?: string;
  secondaryEnvironmentMotion?: string;
  maxOpticalFlowBudget?: number;
  i2vStaticSubtraction?: boolean;
  dialoguePolicy?:
    | "STRICT_SILENT_FOR_POST_VO"
    | "SINGLE_LINE_NATIVE_DIALOGUE"
    | "AMBIENT_NON_SPEECH_ONLY";
  spokenLine?: string | null;
  speakerTag?: string | null;
  ambienceDescriptor?: string;
  foleyCues?: string[];
  previousShotId?: string | null;
  nextShotId?: string | null;
  incomingAnchor?: string;
  outgoingAnchor?: string;
  screenDirection?: "LEFT_TO_RIGHT" | "RIGHT_TO_LEFT" | "CENTER_FRONTAL";
  chainedFromPreviousLastFrame?: boolean;
  existingKeyframeAssetKey?: string | null;
  requiresLastFrameLock?: boolean;
  requiresDeterministicSeed?: boolean;
  requiresMotionReference?: boolean;
}

export interface CompilerProjectOverridesInput {
  directorSessionId?: string | null;
  projectId?: string | null;
  strictAspectRatioLock?: boolean;
  extraNegativeRules?: string[];
  overrideCameraMovement?: string | null;
  overrideDurationSec?: number | null;
  materializeCompositeSheetOnDisk?: boolean;
}

export interface CompileShotPacketsParams {
  videoDna: CompilerVideoDnaInput;
  assetBible: CompilerAssetBibleInput;
  shotContract: CompilerShotContractInput;
  providerCapabilities?: VerifiedProviderModelCapabilities;
  projectOverrides?: CompilerProjectOverridesInput;
}

function dimensionsForAspect(aspectRatio: "9:16" | "16:9" | "1:1"): { width: number; height: number } {
  if (aspectRatio === "9:16") return { width: 720, height: 1280 };
  if (aspectRatio === "1:1") return { width: 1024, height: 1024 };
  return { width: 1280, height: 720 };
}

function buildTimedActionChunks(
  durationSec: number,
  provided?: CompilerShotContractInput["timedBeats"],
  fallbackAction?: string,
  tempoBpm?: number | null,
) {
  if (provided && provided.length > 0) {
    return provided.map((b) => ({
      windowLabel: `${b.startSec.toFixed(1)}s-${b.endSec.toFixed(1)}s`,
      startSec: b.startSec,
      endSec: b.endSec,
      visibleAction: b.visibleAction,
      beatSyncMarker: b.beatSyncMarker ?? (tempoBpm ? `${tempoBpm} BPM grid` : null),
    }));
  }
  const mid1 = Number((durationSec * 0.35).toFixed(1));
  const mid2 = Number((durationSec * 0.75).toFixed(1));
  const baseAction = fallbackAction || "Subject executes primary visible physical gesture smoothly";
  return [
    {
      windowLabel: `0.0s-${mid1}s`,
      startSec: 0,
      endSec: Math.max(0.5, mid1),
      visibleAction: `Anchor establishment: ${baseAction} begins from incoming pose`,
      beatSyncMarker: tempoBpm ? `${tempoBpm} BPM downbeat 1` : null,
    },
    {
      windowLabel: `${mid1}s-${mid2}s`,
      startSec: mid1,
      endSec: Math.max(mid1 + 0.5, mid2),
      visibleAction: `Core beat progression: ${baseAction} with clear physical follow-through`,
      beatSyncMarker: tempoBpm ? `${tempoBpm} BPM phrase accent` : null,
    },
    {
      windowLabel: `${mid2}s-${durationSec.toFixed(1)}s`,
      startSec: mid2,
      endSec: Math.max(mid2 + 0.4, durationSec),
      visibleAction: "0.4s micro-hold settle into outgoing match-cut posture",
      beatSyncMarker: tempoBpm ? `${tempoBpm} BPM cut point` : null,
    },
  ];
}

function buildCategorizedNegatives(
  styleEngine: string,
  dnaBanned: string[],
  assetForbidden: string[],
  extraOverrides: string[],
) {
  const is2D = styleEngine === "STICKMAN_ENGINE" || styleEngine === "HAND_DRAWN_ENGINE";
  const anatomy = [
    "extra fingers",
    "extra limbs",
    "missing limbs",
    "morphing face",
    "asymmetrical eyes",
    ...(is2D ? ["scissor-leg detachment", "3D uncanny skin"] : ["distorted hands", "melting facial features"]),
  ];
  const physicsAndMotion = [
    "warping background",
    "sliding feet",
    "flickering objects",
    "impossible object pass-through",
    "strobing",
  ];
  const textAndWatermarks = [
    "watermark",
    "platform logo",
    "subtitles burned in",
    "gibberish background text",
  ];
  const cameraDrift = ["unrequested dutch-angle drift", "sudden erratic zoom"];
  const lookAndPlasticity = is2D
    ? ["photorealistic 3D render", "dark muddy vignette", ...dnaBanned]
    : ["oversaturated plastic skin", "airbrushed wax texture", ...dnaBanned];
  const continuityDrift = [
    "changing outfit mid-shot",
    "changing hairstyle",
    "uninvited extra background people",
    ...assetForbidden,
    ...extraOverrides,
  ];

  const dedup = (arr: string[]) => [...new Set(arr.map((s) => s.trim()).filter(Boolean))];
  const cat = {
    anatomy: dedup(anatomy),
    physicsAndMotion: dedup(physicsAndMotion),
    textAndWatermarks: dedup(textAndWatermarks),
    cameraDrift: dedup(cameraDrift),
    lookAndPlasticity: dedup(lookAndPlasticity),
    continuityDrift: dedup(continuityDrift),
  };
  const all = [
    ...cat.anatomy,
    ...cat.physicsAndMotion,
    ...cat.textAndWatermarks,
    ...cat.cameraDrift,
    ...cat.lookAndPlasticity,
    ...cat.continuityDrift,
  ];
  return { categorized: cat, compiledNegativeString: all.join(", ") };
}

function clampPromptBudget(text: string, maxChars: number): string {
  const normalizedWhitespace = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (normalizedWhitespace.length <= maxChars) return normalizedWhitespace;
  // Preserve leading FORMAT LOCK and trailing Avoid: clause if present
  const avoidIdx = normalizedWhitespace.lastIndexOf("Avoid:");
  if (avoidIdx > 0) {
    const avoidClause = normalizedWhitespace.slice(avoidIdx);
    const budgetForHead = Math.max(200, maxChars - avoidClause.length - 8);
    return `${normalizedWhitespace.slice(0, budgetForHead).trimEnd()}...\n${avoidClause}`.slice(
      0,
      maxChars,
    );
  }
  return normalizedWhitespace.slice(0, maxChars);
}

/**
 * Compiles BOTH the `KEYFRAME` creation packet and the `VIDEO` creation packet for a shot,
 * guaranteeing all 19 mandatory Generation Packet fields and full Muse-first capability checks.
 */
export async function compileShotGenerationPackets(
  params: CompileShotPacketsParams,
): Promise<{
  keyframePacket: CompiledGenerationPacket;
  videoPacket: CompiledGenerationPacket;
}> {
  const capabilities =
    params.providerCapabilities ?? getBuiltinProviderProfile("muse2api:muse-spark-v1.5");
  const overrides = params.projectOverrides ?? {};
  const { videoDna, assetBible, shotContract } = params;

  const requestedDuration = overrides.overrideDurationSec ?? shotContract.durationSec;
  const aspectRatio = shotContract.aspectRatio;
  const { width, height } = dimensionsForAspect(aspectRatio);
  const strictLock = overrides.strictAspectRatioLock ?? true;
  const cameraMovement =
    overrides.overrideCameraMovement ??
    shotContract.cameraMovement ??
    "locked-off static tripod, zero camera drift";

  // Check IP / creator prompt redistribution firewall on incoming text
  assertZeroCreatorPromptRedistribution(shotContract.visualSummary);
  assertZeroCreatorPromptRedistribution(shotContract.shotObjective);

  const allReferenceKeys = [
    ...assetBible.characters.map((c) => c.referenceImageKey).filter((k): k is string => Boolean(k)),
    ...assetBible.environments.map((e) => e.referenceImageKey).filter((k): k is string => Boolean(k)),
    ...assetBible.props.map((p) => p.referenceImageKey).filter((k): k is string => Boolean(k)),
  ];

  const containsAutonomousUrlTask =
    /https?:\/\/(x\.com|twitter\.com|tiktok\.com|douyin\.com)/i.test(shotContract.visualSummary) ||
    /\b(open this link|turn this post into a video)\b/i.test(shotContract.visualSummary);

  // Resolve Muse-first capabilities separately for KEYFRAME and VIDEO
  const kfResolution = resolveCapabilitiesMuseFirst(capabilities, {
    packetKind: "KEYFRAME",
    aspectRatio,
    durationSec: 0,
    referenceAssetKeys: allReferenceKeys,
    requiresDeterministicSeed: shotContract.requiresDeterministicSeed,
    promptTextContainsAutonomousUrlTask: containsAutonomousUrlTask,
  });

  let compositeSheetKey: string | null = null;
  if (
    kfResolution.effectiveReferenceStrategy === "SHARP_COMPOSITE_REFERENCE_SHEET" &&
    (overrides.materializeCompositeSheetOnDisk ?? true) &&
    allReferenceKeys.length > 1
  ) {
    const sheet = await composeSingleSlotReferenceSheet({
      sourceImageBuffersOrKeys: allReferenceKeys,
      aspectRatio,
      outputStoragePrefix: `references/composites/${shotContract.shotId}`,
    });
    compositeSheetKey = sheet.storageKey;
  }

  const keyframeAnchorKey =
    shotContract.existingKeyframeAssetKey ??
    `keyframes/${shotContract.shotId}_anchor_${aspectRatio.replace(":", "x")}.png`;

  const vidResolution = resolveCapabilitiesMuseFirst(capabilities, {
    packetKind: "VIDEO",
    aspectRatio,
    durationSec: requestedDuration,
    referenceAssetKeys: allReferenceKeys,
    firstFrameKey: keyframeAnchorKey,
    requiresLastFrameLock: shotContract.requiresLastFrameLock,
    requiresDeterministicSeed: shotContract.requiresDeterministicSeed,
    requiresMotionReference: shotContract.requiresMotionReference,
    requiresNativeLipSyncDialogue: shotContract.dialoguePolicy === "SINGLE_LINE_NATIVE_DIALOGUE",
    promptTextContainsAutonomousUrlTask: containsAutonomousUrlTask,
  });

  const allForbiddenAssetDrift = assetBible.characters.flatMap((c) => c.forbiddenDrift ?? []);
  const negatives = buildCategorizedNegatives(
    shotContract.styleEngine,
    videoDna.bannedVisualTells ?? [],
    allForbiddenAssetDrift,
    overrides.extraNegativeRules ?? [],
  );

  const realismMode =
    videoDna.realismMode ??
    (shotContract.styleEngine === "STICKMAN_ENGINE" || shotContract.styleEngine === "HAND_DRAWN_ENGINE"
      ? "STYLISED_2D"
      : "CAUSAL_CINEMATIC");

  const characterIdentityLocks = assetBible.characters.map((c) => ({
    assetTag: c.assetTag,
    canonicalDescription: c.canonicalDescription,
    forbiddenDrift: c.forbiddenDrift ?? [],
  }));
  const environmentLocks = assetBible.environments.map((e) => ({
    assetTag: e.assetTag,
    canonicalDescription: e.canonicalDescription,
    spatialAnchors: e.spatialAnchors ?? [],
  }));
  const propLocks = assetBible.props.map((p) => ({
    assetTag: p.assetTag,
    canonicalDescription: p.canonicalDescription,
    scaleRule: p.scaleRule ?? "Maintain canonical hand-to-prop scale ratio across cuts",
  }));

  const dialoguePolicy = shotContract.dialoguePolicy ?? "STRICT_SILENT_FOR_POST_VO";
  const effectiveDialoguePolicy =
    dialoguePolicy === "SINGLE_LINE_NATIVE_DIALOGUE" && !capabilities.nativeDialogue.supported
      ? "STRICT_SILENT_FOR_POST_VO"
      : dialoguePolicy;

  const mouthConstraintInstruction =
    effectiveDialoguePolicy === "SINGLE_LINE_NATIVE_DIALOGUE" && shotContract.spokenLine
      ? `${shotContract.speakerTag || "SUBJECT"} speaks single line naturally: "${shotContract.spokenLine}"`
      : "Lips remain closed or in natural non-speaking expression; zero phantom lip-flapping (narration mixed in post).";

  const timedAction = buildTimedActionChunks(
    vidResolution.effectiveDurationSec,
    shotContract.timedBeats,
    shotContract.primaryMotion ?? shotContract.visualSummary,
    videoDna.tempoLockBpm ?? null,
  );

  const commonArtDirection = {
    styleEngine: shotContract.styleEngine,
    mediumDescriptor: videoDna.mediumDescriptor,
    fixedCanvasHex: videoDna.fixedCanvasHex ?? null,
    paletteRules: videoDna.paletteRules ?? [],
    realismMode,
  } as const;

  const commonComposition = {
    shotSize: shotContract.shotSize ?? "medium",
    subjectPlacement: shotContract.subjectPlacement ?? "rule-of-thirds balanced subject framing",
    captionSafeBottomRatio: videoDna.captionSafeBottomRatio ?? 0.15,
    negativeSpacePolicy: `Keep bottom ${Math.round((videoDna.captionSafeBottomRatio ?? 0.15) * 100)}% clear of critical props/hands for subtitle legibility`,
  };

  const commonLighting = {
    keyDirection: videoDna.lightingDirection ?? "Motivated directional key light from 45-degree screen-left",
    contrastRatio: videoDna.contrastProfile ?? "balanced medium contrast",
    colorTemperature: videoDna.colorTemperature ?? "warm-neutral 4800K",
    continuityAnchor: "Hold identical shadow falloff and exposure across adjacent scene cuts",
  };

  const commonContinuity = {
    previousShotId: shotContract.previousShotId ?? null,
    nextShotId: shotContract.nextShotId ?? null,
    incomingAnchor: shotContract.incomingAnchor ?? "Neutral balanced opening posture matching scene establisher",
    outgoingAnchor: shotContract.outgoingAnchor ?? "Clean 0.4s terminal pose hold ready for match-cut",
    screenDirection: shotContract.screenDirection ?? "LEFT_TO_RIGHT",
    chainedFromPreviousLastFrame: shotContract.chainedFromPreviousLastFrame ?? false,
  } as const;

  const maxPeopleCount =
    characterIdentityLocks.length > 0 ? characterIdentityLocks.length : null;
  const nowIso = new Date().toISOString();

  // =========================================================================
  // 1. COMPILE KEYFRAME PACKET (Full Static Visual Synthesis)
  // =========================================================================
  const kfGrammars = selectApplicableGrammars({
    packetKind: "KEYFRAME",
    styleEngine: shotContract.styleEngine,
    hasReferenceAnchor: allReferenceKeys.length > 0,
    hasTempoLock: false,
  });

  const kfIdentityLines = [
    ...characterIdentityLocks.map(
      (c) => `CHARACTER LOCK (${c.assetTag}): ${c.canonicalDescription}.`,
    ),
    ...environmentLocks.map(
      (e) =>
        `ENVIRONMENT LOCK (${e.assetTag}): ${e.canonicalDescription}${e.spatialAnchors.length ? ` [Anchors: ${e.spatialAnchors.join("; ")}]` : ""}.`,
    ),
    ...propLocks.map(
      (p) => `PROP LOCK (${p.assetTag}): ${p.canonicalDescription} (${p.scaleRule}).`,
    ),
  ].join("\n");

  const kfFormatHeader = strictLock
    ? `FORMAT LOCK: ${aspectRatio} (${width}x${height}) still keyframe. STRICT ASPECT RATIO LOCK: output MUST be exact ${aspectRatio} with zero letterbox bars.`
    : `FORMAT: ${aspectRatio} (${width}x${height}) still keyframe.`;

  const kfRawPrompt = [
    kfFormatHeader,
    `STYLE & MEDIUM: ${videoDna.mediumDescriptor}${videoDna.fixedCanvasHex ? `, fixed background canvas ${videoDna.fixedCanvasHex}` : ""}.`,
    `OBJECTIVE & SCENE: ${shotContract.visualSummary} (Incoming pose: ${commonContinuity.incomingAnchor}).`,
    kfIdentityLines,
    `COMPOSITION: ${commonComposition.shotSize}, ${commonComposition.subjectPlacement}. ${commonComposition.negativeSpacePolicy}.`,
    `CAMERA & LENS: ${shotContract.cameraFraming ?? commonComposition.shotSize}, ${shotContract.lensEquivalent ?? "35mm equivalent"}, still anchor frame, ${shotContract.horizonAndAxisLock ?? "level horizon, 180-degree axis locked"}.`,
    `LIGHTING: ${commonLighting.keyDirection}, ${commonLighting.contrastRatio}, ${commonLighting.colorTemperature}.`,
    `EXPRESSION POLICY: ${mouthConstraintInstruction}`,
    maxPeopleCount !== null
      ? `PRESERVE: Exactly ${maxPeopleCount} character(s) in frame; keep every trait identical to attached reference sheet.`
      : "PRESERVE: Clean focal geometry and uncluttered composition.",
  ]
    .filter(Boolean)
    .join("\n");

  const kfWithNegatives =
    kfResolution.negativeDeliveryMode === "INLINE_AVOID_CLAUSE"
      ? `${kfRawPrompt}\nAvoid: ${negatives.compiledNegativeString}.`
      : kfRawPrompt;

  const kfNormalizedPrompt = clampPromptBudget(
    kfWithNegatives,
    capabilities.rateAndQuotaLimitations.maxPromptChars,
  );

  const kfAttachedKeys =
    kfResolution.effectiveReferenceStrategy === "SHARP_COMPOSITE_REFERENCE_SHEET" && compositeSheetKey
      ? [compositeSheetKey]
      : kfResolution.effectiveReferenceStrategy === "SINGLE_REFERENCE_IMAGE"
        ? allReferenceKeys.slice(0, 1)
        : kfResolution.effectiveReferenceStrategy === "MULTI_REFERENCE_ARRAY"
          ? allReferenceKeys.slice(0, capabilities.multipleReferenceImages.maxCount)
          : [];

  const keyframePacket = compiledGenerationPacketSchema.parse({
    schemaVersion: "5.0",
    packetId: crypto.randomUUID(),
    directorSessionId: overrides.directorSessionId ?? null,
    projectId: overrides.projectId ?? null,
    dnaVersionId: videoDna.dnaVersionId ?? null,
    shotId: shotContract.shotId,
    clipId: shotContract.clipId,
    packetKind: "KEYFRAME",
    status: "COMPILED",
    versionNumber: 1,
    providerProfileId: capabilities.profileId,
    providerId: capabilities.providerId,
    modelId: capabilities.modelId,
    shotObjective: shotContract.shotObjective,
    visualDescription: shotContract.visualSummary,
    characterIdentityLocks,
    environmentLocks,
    propLocks,
    artDirection: commonArtDirection,
    composition: commonComposition,
    camera: {
      framing: shotContract.cameraFraming ?? commonComposition.shotSize,
      lensEquivalent: shotContract.lensEquivalent ?? "35mm equivalent",
      movement: "static_keyframe_anchor",
      horizonAndAxisLock: shotContract.horizonAndAxisLock ?? "Level horizon, 180-degree axis locked",
    },
    lighting: commonLighting,
    timedAction: [
      {
        windowLabel: "0.0s-0.0s",
        startSec: 0,
        endSec: 0.1,
        visibleAction: `Still opening keyframe anchor: ${commonContinuity.incomingAnchor}`,
        beatSyncMarker: null,
      },
    ],
    motion: {
      mode: "STATIC_KEYFRAME_HOLD",
      primarySubjectMotion: "Frozen crisp opening keyframe pose",
      secondaryEnvironmentMotion: "Zero motion blur",
      maxOpticalFlowBudget: 0,
      i2vStaticTokensSubtracted: false,
    },
    dialogueOrSilencePolicy: {
      policy: effectiveDialoguePolicy,
      spokenLine: effectiveDialoguePolicy === "SINGLE_LINE_NATIVE_DIALOGUE" ? (shotContract.spokenLine ?? null) : null,
      speakerTag: shotContract.speakerTag ?? null,
      mouthConstraintInstruction,
    },
    audioRequirements: {
      nativeAudioAction: "NOT_APPLICABLE_IMAGE",
      ambienceDescriptor: "",
      foleyCues: [],
      tempoLockBpm: null,
      targetIntegratedLufs: videoDna.targetIntegratedLufs ?? -14,
    },
    format: {
      mediaType: "image",
      aspectRatio,
      targetWidth: width,
      targetHeight: height,
      durationSec: 0,
      strictAspectRatioLock: strictLock,
    },
    negativeConstraints: {
      deliveryMode: kfResolution.negativeDeliveryMode,
      categorized: negatives.categorized,
      compiledNegativeString: negatives.compiledNegativeString,
    },
    referenceAssets: {
      strategy: kfResolution.effectiveReferenceStrategy,
      attachedKeys: kfAttachedKeys,
      compositeSheetKey,
      aspectRatioVerified: true,
    },
    continuityState: commonContinuity,
    expectedOutput: {
      expectedExtension: ".png",
      expectedMimeType: "image/png",
      expectedWidth: width,
      expectedHeight: height,
      expectedDurationSec: 0,
    },
    validationRequirements: {
      verifyMagicBytes: true,
      verifyExactAspectRatio: strictLock,
      durationToleranceSec: 0,
      maxCastPeopleCount: maxPeopleCount,
      requireAntiCloneCheck: true,
    },
    rawPrompt: kfRawPrompt,
    normalizedPrompt: kfNormalizedPrompt,
    appliedGrammarIds: kfGrammars.map((g) => g.grammarId),
    capabilityWarnings: kfResolution.warnings,
    estimatedRequirements: {
      promptCharCount: kfNormalizedPrompt.length,
      maxPromptCharBudget: capabilities.rateAndQuotaLimitations.maxPromptChars,
      referenceSlotCountUsed: kfAttachedKeys.length,
      maxReferenceSlotsAvailable: Math.max(1, capabilities.multipleReferenceImages.maxCount),
      estimatedWallTimeSeconds: capabilities.providerId === "mock-deterministic" ? 1 : 35,
      quotaCostClass:
        capabilities.providerId === "mock-deterministic"
          ? "MOCK_ZERO_COST"
          : capabilities.providerId === "comfyui-external"
            ? "LOCAL_EXTERNAL_GPU"
            : capabilities.isPaidExternalApi
              ? "PAID_BLOCKED"
              : "SELF_HOSTED_MUSE_SESSION",
    },
    editedByUser: false,
    approvedBy: null,
    approvedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  // =========================================================================
  // 2. COMPILE VIDEO PACKET (Timed Motion + I2V Subtraction Principle)
  // =========================================================================
  const useI2vSubtraction =
    (shotContract.i2vStaticSubtraction ?? true) &&
    vidResolution.effectiveReferenceStrategy === "KEYFRAME_FIRST_FRAME_ANCHOR";

  const vidGrammars = selectApplicableGrammars({
    packetKind: "VIDEO",
    styleEngine: shotContract.styleEngine,
    hasReferenceAnchor: useI2vSubtraction,
    hasTempoLock: Boolean(videoDna.tempoLockBpm),
  });

  const vidFormatHeader = strictLock
    ? `FORMAT LOCK: ${vidResolution.effectiveDurationSec}s, ${aspectRatio} (${width}x${height}). STRICT ASPECT RATIO LOCK: match ${aspectRatio} anchor frame with zero cropping or letterbox bars.`
    : `FORMAT: ${vidResolution.effectiveDurationSec}s, ${aspectRatio} (${width}x${height}).`;

  const timedBeatsLine = `TIMED BEATS: ${timedAction
    .map((b) => `${b.windowLabel}: ${b.visibleAction}`)
    .join("; ")}.`;

  const tempoLine = videoDna.tempoLockBpm
    ? `TEMPO LOCK: ${videoDna.tempoLockBpm} BPM (${(60 / videoDna.tempoLockBpm).toFixed(2)}s/beat), sync action accents to downbeats.`
    : "";

  const audioLine = `AUDIO & DIALOGUE: ${mouthConstraintInstruction}${
    shotContract.foleyCues?.length ? ` Foley: ${shotContract.foleyCues.join(", ")}.` : ""
  }${shotContract.ambienceDescriptor ? ` Ambience: ${shotContract.ambienceDescriptor}.` : ""}`;

  const preserveTargets = [
    ...characterIdentityLocks.map((c) => `${c.assetTag} face, hairstyle, and attire exactly as in anchor frame`),
    ...propLocks.map((p) => `${p.assetTag} geometry and scale`),
    ...(maxPeopleCount !== null ? [`exactly ${maxPeopleCount} character(s) on screen`] : []),
    `screen direction ${commonContinuity.screenDirection}`,
    `outgoing settle: ${commonContinuity.outgoingAnchor}`,
  ];

  // Raw model-agnostic T2V/full brief BEFORE I2V static subtraction & provider inline Avoid adaptation
  const vidRawPrompt = [
    vidFormatHeader,
    `STYLE: ${videoDna.mediumDescriptor}.`,
    `SCENE & SUBJECT: ${shotContract.visualSummary}.`,
    kfIdentityLines,
    `CAMERA: ${shotContract.cameraFraming ?? commonComposition.shotSize}, ${shotContract.lensEquivalent ?? "35mm equivalent"}, ${cameraMovement}, ${shotContract.horizonAndAxisLock ?? "locked horizon and 180-degree axis"}.`,
    timedBeatsLine,
    tempoLine,
    audioLine,
    `PRESERVE: ${preserveTargets.join("; ")}.`,
  ]
    .filter(Boolean)
    .join("\n");

  // Provider-adapted Normalized Prompt: applies I2V Subtraction when anchored to firstFrame keyframe!
  const vidSubtractedBody = useI2vSubtraction
    ? [
        vidFormatHeader,
        `From this still anchor frame, motion begins: ${shotContract.primaryMotion ?? shotContract.visualSummary}.`,
        `CAMERA MOVEMENT: ${cameraMovement}, ${shotContract.horizonAndAxisLock ?? "locked horizon and 180-degree axis"}.`,
        timedBeatsLine,
        tempoLine,
        `SECONDARY ENVIRONMENT MOTION: ${shotContract.secondaryEnvironmentMotion ?? "subtle ambient stillness"}.`,
        audioLine,
        `PRESERVE: ${preserveTargets.join("; ")}.`,
      ]
        .filter(Boolean)
        .join("\n")
    : vidRawPrompt;

  const vidWithNegatives =
    vidResolution.negativeDeliveryMode === "INLINE_AVOID_CLAUSE"
      ? `${vidSubtractedBody}\nAvoid: ${negatives.compiledNegativeString}.`
      : vidSubtractedBody;

  const vidNormalizedPrompt = clampPromptBudget(
    vidWithNegatives,
    capabilities.rateAndQuotaLimitations.maxPromptChars,
  );

  const videoAspectRatio = aspectRatio === "1:1" ? "16:9" : aspectRatio;
  const videoDims = dimensionsForAspect(videoAspectRatio);

  const videoPacket = compiledGenerationPacketSchema.parse({
    schemaVersion: "5.0",
    packetId: crypto.randomUUID(),
    directorSessionId: overrides.directorSessionId ?? null,
    projectId: overrides.projectId ?? null,
    dnaVersionId: videoDna.dnaVersionId ?? null,
    shotId: shotContract.shotId,
    clipId: shotContract.clipId,
    packetKind: "VIDEO",
    status: "COMPILED",
    versionNumber: 1,
    providerProfileId: capabilities.profileId,
    providerId: capabilities.providerId,
    modelId: capabilities.modelId,
    shotObjective: shotContract.shotObjective,
    visualDescription: shotContract.visualSummary,
    characterIdentityLocks,
    environmentLocks,
    propLocks,
    artDirection: commonArtDirection,
    composition: commonComposition,
    camera: {
      framing: useI2vSubtraction
        ? "locked_by_first_frame_anchor"
        : (shotContract.cameraFraming ?? commonComposition.shotSize),
      lensEquivalent: shotContract.lensEquivalent ?? "35mm equivalent",
      movement: cameraMovement,
      horizonAndAxisLock: shotContract.horizonAndAxisLock ?? "Level horizon, 180-degree axis locked",
    },
    lighting: commonLighting,
    timedAction,
    motion: {
      mode: useI2vSubtraction ? "I2V_SUBTRACTED_MOTION" : "T2V_FULL_SYNTHESIS",
      primarySubjectMotion: shotContract.primaryMotion ?? shotContract.visualSummary,
      secondaryEnvironmentMotion:
        shotContract.secondaryEnvironmentMotion ?? "subtle ambient stillness",
      maxOpticalFlowBudget: shotContract.maxOpticalFlowBudget ?? 7.5,
      i2vStaticTokensSubtracted: useI2vSubtraction,
    },
    dialogueOrSilencePolicy: {
      policy: effectiveDialoguePolicy,
      spokenLine:
        effectiveDialoguePolicy === "SINGLE_LINE_NATIVE_DIALOGUE"
          ? (shotContract.spokenLine ?? null)
          : null,
      speakerTag: shotContract.speakerTag ?? null,
      mouthConstraintInstruction,
    },
    audioRequirements: {
      nativeAudioAction:
        effectiveDialoguePolicy === "STRICT_SILENT_FOR_POST_VO" ? "DUCK_UNDER_VO" : "KEEP_PRIMARY",
      ambienceDescriptor: shotContract.ambienceDescriptor ?? "subtle room tone",
      foleyCues: shotContract.foleyCues ?? [],
      tempoLockBpm: videoDna.tempoLockBpm ?? null,
      targetIntegratedLufs: videoDna.targetIntegratedLufs ?? -14,
    },
    format: {
      mediaType: "video",
      aspectRatio,
      targetWidth: aspectRatio === "1:1" ? width : videoDims.width,
      targetHeight: aspectRatio === "1:1" ? height : videoDims.height,
      durationSec: vidResolution.effectiveDurationSec,
      strictAspectRatioLock: strictLock,
    },
    negativeConstraints: {
      deliveryMode: vidResolution.negativeDeliveryMode,
      categorized: negatives.categorized,
      compiledNegativeString: negatives.compiledNegativeString,
    },
    referenceAssets: {
      strategy: vidResolution.effectiveReferenceStrategy,
      attachedKeys:
        vidResolution.effectiveReferenceStrategy === "KEYFRAME_FIRST_FRAME_ANCHOR"
          ? [keyframeAnchorKey]
          : kfAttachedKeys,
      compositeSheetKey,
      aspectRatioVerified: true,
    },
    continuityState: commonContinuity,
    expectedOutput: {
      expectedExtension: capabilities.providerId === "comfyui-external" ? ".webp" : ".mp4",
      expectedMimeType: capabilities.providerId === "comfyui-external" ? "image/webp" : "video/mp4",
      expectedWidth: aspectRatio === "1:1" ? width : videoDims.width,
      expectedHeight: aspectRatio === "1:1" ? height : videoDims.height,
      expectedDurationSec: vidResolution.effectiveDurationSec,
    },
    validationRequirements: {
      verifyMagicBytes: true,
      verifyExactAspectRatio: strictLock,
      durationToleranceSec: 1.5,
      maxCastPeopleCount: maxPeopleCount,
      requireAntiCloneCheck: true,
    },
    rawPrompt: vidRawPrompt,
    normalizedPrompt: vidNormalizedPrompt,
    appliedGrammarIds: vidGrammars.map((g) => g.grammarId),
    capabilityWarnings: vidResolution.warnings,
    estimatedRequirements: {
      promptCharCount: vidNormalizedPrompt.length,
      maxPromptCharBudget: capabilities.rateAndQuotaLimitations.maxPromptChars,
      referenceSlotCountUsed: 1,
      maxReferenceSlotsAvailable: Math.max(1, capabilities.multipleReferenceImages.maxCount),
      estimatedWallTimeSeconds: capabilities.providerId === "mock-deterministic" ? 1 : 95,
      quotaCostClass:
        capabilities.providerId === "mock-deterministic"
          ? "MOCK_ZERO_COST"
          : capabilities.providerId === "comfyui-external"
            ? "LOCAL_EXTERNAL_GPU"
            : capabilities.isPaidExternalApi
              ? "PAID_BLOCKED"
              : "SELF_HOSTED_MUSE_SESSION",
    },
    editedByUser: false,
    approvedBy: null,
    approvedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  return { keyframePacket, videoPacket };
}

export async function saveCompiledPacketToDb(
  packet: CompiledGenerationPacket,
): Promise<CompiledGenerationPacket> {
  const initialVersion: GenerationPacketVersionRecord = {
    versionNumber: packet.versionNumber,
    rawPrompt: packet.rawPrompt,
    normalizedPrompt: packet.normalizedPrompt,
    compiledNegativeString: packet.negativeConstraints.compiledNegativeString,
    editedBy: "system:prompt-compiler-v5",
    editReason: "Initial deterministic 19-section compilation",
    createdAt: packet.createdAt,
  };

  await db
    .insert(generationPackets)
    .values({
      id: packet.packetId,
      directorSessionId: packet.directorSessionId,
      projectId: packet.projectId,
      dnaVersionId: packet.dnaVersionId,
      shotId: packet.shotId,
      clipId: packet.clipId,
      packetKind: packet.packetKind,
      status: packet.status,
      versionNumber: packet.versionNumber,
      providerProfileId: packet.providerProfileId,
      providerId: packet.providerId,
      modelId: packet.modelId,
      rawPrompt: packet.rawPrompt,
      normalizedPrompt: packet.normalizedPrompt,
      compiledNegative: packet.negativeConstraints.compiledNegativeString,
      packetPayload: packet,
      capabilityWarnings: packet.capabilityWarnings,
      versionHistory: [initialVersion],
      editedByUser: packet.editedByUser,
    })
    .onConflictDoNothing();

  return packet;
}

/**
 * Supports individual prompt editing before approval (Section 7), preserving full version history.
 */
export async function editCompiledPacketBeforeApproval(params: {
  packetId: string;
  editedNormalizedPrompt: string;
  editedNegativeConstraints?: string;
  editedBy?: string;
  editReason?: string;
}): Promise<{
  packet: CompiledGenerationPacket;
  versionHistory: GenerationPacketVersionRecord[];
}> {
  assertZeroCreatorPromptRedistribution(params.editedNormalizedPrompt);
  const [row] = await db
    .select()
    .from(generationPackets)
    .where(eq(generationPackets.id, params.packetId))
    .limit(1);
  if (!row) {
    throw new Error(`Generation packet ${params.packetId} not found`);
  }

  const nextVersion = row.versionNumber + 1;
  const nowIso = new Date().toISOString();
  const updatedNeg =
    params.editedNegativeConstraints?.trim() ??
    row.packetPayload.negativeConstraints.compiledNegativeString;

  const updatedPacket: CompiledGenerationPacket = compiledGenerationPacketSchema.parse({
    ...row.packetPayload,
    versionNumber: nextVersion,
    status: "EDITED_DRAFT",
    normalizedPrompt: params.editedNormalizedPrompt.trim(),
    negativeConstraints: {
      ...row.packetPayload.negativeConstraints,
      compiledNegativeString: updatedNeg,
    },
    estimatedRequirements: {
      ...row.packetPayload.estimatedRequirements,
      promptCharCount: params.editedNormalizedPrompt.trim().length,
    },
    editedByUser: true,
    approvedBy: null,
    approvedAt: null,
    updatedAt: nowIso,
  });

  const newVersionEntry: GenerationPacketVersionRecord = {
    versionNumber: nextVersion,
    rawPrompt: updatedPacket.rawPrompt,
    normalizedPrompt: updatedPacket.normalizedPrompt,
    compiledNegativeString: updatedNeg,
    editedBy: params.editedBy ?? "owner",
    editReason: params.editReason ?? "Manual prompt inspection edit prior to approval",
    createdAt: nowIso,
  };

  const nextHistory = [...row.versionHistory, newVersionEntry];

  await db
    .update(generationPackets)
    .set({
      status: "EDITED_DRAFT",
      versionNumber: nextVersion,
      normalizedPrompt: updatedPacket.normalizedPrompt,
      compiledNegative: updatedNeg,
      packetPayload: updatedPacket,
      versionHistory: nextHistory,
      editedByUser: true,
      approvedBy: null,
      approvedAt: null,
      updatedAt: new Date(nowIso),
    })
    .where(eq(generationPackets.id, params.packetId));

  return { packet: updatedPacket, versionHistory: nextHistory };
}

export async function approveGenerationPacket(params: {
  packetId: string;
  approvedBy?: string;
}): Promise<CompiledGenerationPacket> {
  const [row] = await db
    .select()
    .from(generationPackets)
    .where(eq(generationPackets.id, params.packetId))
    .limit(1);
  if (!row) {
    throw new Error(`Generation packet ${params.packetId} not found`);
  }

  const now = new Date();
  const approvedBy = params.approvedBy ?? "owner";
  const approvedPayload: CompiledGenerationPacket = compiledGenerationPacketSchema.parse({
    ...row.packetPayload,
    status: "APPROVED",
    approvedBy,
    approvedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });

  await db
    .update(generationPackets)
    .set({
      status: "APPROVED",
      packetPayload: approvedPayload,
      approvedBy,
      approvedAt: now,
      updatedAt: now,
    })
    .where(eq(generationPackets.id, params.packetId));

  return approvedPayload;
}

/**
 * End-to-end bridge: compiles and persists KEYFRAME + VIDEO packets for every shot
 * in an existing `director_sessions` record!
 */
export async function compilePacketsForDirectorSession(params: {
  directorSessionId: string;
  providerProfileId?: string;
}): Promise<CompiledGenerationPacket[]> {
  const [sessionRow] = await db
    .select()
    .from(directorSessions)
    .where(eq(directorSessions.id, params.directorSessionId))
    .limit(1);
  if (!sessionRow) {
    throw new Error(`Director session ${params.directorSessionId} not found`);
  }

  const session = sessionRow.sessionPayload;
  const capabilities = getBuiltinProviderProfile(
    params.providerProfileId ?? session.providerId ?? "muse2api:muse-spark-v1.5",
  );

  const assetRows = await db.select().from(directorConsistencyAssets);
  const linkedAssets = assetRows.filter((a) => session.assetIds.includes(a.id));

  const assetBible: CompilerAssetBibleInput = {
    characters: linkedAssets
      .filter((a) => a.assetType === "CHARACTER")
      .map((a) => ({
        assetTag: a.canonicalTag,
        canonicalDescription: a.canonicalDescription,
        referenceImageKey: a.payload.referenceAssets?.[0]?.storageKey ?? null,
        forbiddenDrift: a.payload.forbiddenVariationRules ?? [],
      })),
    environments: linkedAssets
      .filter((a) => a.assetType === "ENVIRONMENT")
      .map((a) => ({
        assetTag: a.canonicalTag,
        canonicalDescription: a.canonicalDescription,
        referenceImageKey: a.payload.referenceAssets?.[0]?.storageKey ?? null,
        spatialAnchors: a.payload.approvedVisualAttributes ?? [],
      })),
    props: linkedAssets
      .filter((a) => a.assetType === "PROP")
      .map((a) => ({
        assetTag: a.canonicalTag,
        canonicalDescription: a.canonicalDescription,
        referenceImageKey: a.payload.referenceAssets?.[0]?.storageKey ?? null,
      })),
  };

  const mediumDescriptor =
    session.styleEngine === "HAND_DRAWN_ENGINE"
      ? "Minimalist 2D hand-drawn wax-crayon & thick imperfect ink illustration on #F8F6EF paper"
      : session.styleEngine === "STICKMAN_ENGINE"
        ? `2D Stickman Animation (${session.selectedStickmanStyleId ?? "B1"}) with clean cel outlines`
        : "Cinematic 35mm narrative film with motivated directional lighting and rich natural depth";

  const createdPackets: CompiledGenerationPacket[] = [];
  const shots = session.timeline.shots;

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i]!;
    const clip =
      session.timeline.providerGenerationClips.find((c) => c.coveredShotIds.includes(shot.id)) ??
      session.timeline.providerGenerationClips[0];
    const prevShot = i > 0 ? shots[i - 1] : null;
    const nextShot = i < shots.length - 1 ? shots[i + 1] : null;

    const { keyframePacket, videoPacket } = await compileShotGenerationPackets({
      videoDna: {
        dnaVersionId: session.pinnedDnaVersionId,
        genreSlug: session.genreSlug,
        mediumDescriptor,
        fixedCanvasHex: session.styleEngine === "HAND_DRAWN_ENGINE" ? "#F8F6EF" : null,
        targetIntegratedLufs: session.audioSettings.targetIntegratedLufs,
      },
      assetBible,
      shotContract: {
        shotId: shot.id,
        clipId: clip?.id ?? `clip_${i + 1}`,
        shotObjective: shot.actionSummary,
        visualSummary: shot.actionSummary,
        styleEngine: session.styleEngine,
        aspectRatio: session.cameraSettings.aspectRatio,
        durationSec: shot.plannedDurationSec,
        shotSize: shot.framing,
        cameraFraming: shot.framing,
        cameraMovement: shot.cameraMove,
        primaryMotion: shot.actionSummary,
        maxOpticalFlowBudget: session.motionSettings.maxOpticalFlow,
        i2vStaticSubtraction: session.motionSettings.i2vStaticPromptSubtraction,
        previousShotId: prevShot?.id ?? null,
        nextShotId: nextShot?.id ?? null,
      },
      providerCapabilities: capabilities,
      projectOverrides: {
        directorSessionId: session.id,
        projectId: session.projectId,
        strictAspectRatioLock: session.cameraSettings.strictAspectRatioLock,
        materializeCompositeSheetOnDisk: false,
      },
    });

    await saveCompiledPacketToDb(keyframePacket);
    await saveCompiledPacketToDb(videoPacket);
    createdPackets.push(keyframePacket, videoPacket);
  }

  return createdPackets;
}

export async function listGenerationPacketsFromDb(limit = 40): Promise<
  {
    packet: CompiledGenerationPacket;
    versionHistory: GenerationPacketVersionRecord[];
  }[]
> {
  try {
    const rows = await db
      .select()
      .from(generationPackets)
      .orderBy(desc(generationPackets.updatedAt))
      .limit(limit);
    return rows.map((r) => ({
      packet: r.packetPayload,
      versionHistory: r.versionHistory,
    }));
  } catch {
    return [];
  }
}
