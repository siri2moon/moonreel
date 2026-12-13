import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { promisify } from "node:util";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { niches, projectCharacters, projects, scenes } from "@/db/schema";
import { generationJobs, generationPackets } from "@/db/schema-generation";
import {
  canonicalProductionLifecycles,
  type CanonicalLifecycleCheckpointPayload,
  type ProductionSegmentCheckpoint,
} from "@/db/schema-orchestration";
import {
  extractAndRegisterAssetsFromScript,
  listConsistencyAssets,
} from "@/lib/director/asset-consistency";
import {
  detectConsistentScriptLanguage,
  type ScriptLlmAdapter,
} from "@/lib/director/narrative-script-engine";
import { createDirectorProductionSession } from "@/lib/director/workflow-orchestrator";
import { getBuiltinProviderProfile } from "@/lib/generation/capability-registry";
import type { CompilerAssetBibleInput } from "@/lib/generation/prompt-compiler";
import {
  cancelGenerationJobSafely,
  executeOrResumeGenerationJob,
  submitIdempotentGenerationJob,
} from "@/lib/generation/reliability-engine";
import {
  createAudioFirstProductionPlan,
  verifyAndProtectLockedNarration,
  verifyLockedNarrationInRenderedOutput,
} from "@/lib/postproduction/audio-engine";
import { executeUnifiedRenderJob } from "@/lib/postproduction/unified-renderer";
import type {
  PostProductionAssetEntry,
  UnifiedAudioTrackItem,
  UnifiedVisualTimelineItem,
} from "@/lib/postproduction/schema";
import type { ExtendedGenerationProvider } from "@/lib/providers";
import {
  inspectMockArtifactProvenance,
  stampMp4FileWithMockMetadata,
} from "@/lib/providers/mock-provider";
import { evaluateCompletedVideoGenreFidelity } from "@/lib/qa/genre-fidelity";
import { validateCompletedOutputMp4Independently } from "@/lib/qa/independent-output-validator";
import { evaluateProductionReleaseReadinessGate } from "@/lib/qa/release-readiness-gate";
import { inspectProjectQuality } from "@/lib/qa/project-qa";
import { inspectShotQuality } from "@/lib/qa/shot-qa";
import { assessVisualSemanticQuality } from "@/lib/qa/visual-semantic-qa";
import {
  enqueueCanonicalLifecycle,
  enqueueCanonicalLifecycleMany,
  enqueueGenerationExecuteMany,
} from "@/lib/queue";
import { resolveKey, saveFile } from "@/lib/storage";
import {
  createDnaTemplate,
  createDnaTemplateFromAnalysis,
  getDnaTemplate,
  listDnaVersionsForTemplate,
  pinProjectToApprovedDnaVersion,
  transitionDnaVersionLifecycle,
} from "@/lib/video-dna/crud";
import { compileShotPacketsFromApprovedDnaWithTrace } from "@/lib/video-dna/dna-execution-binder";
import { generateStoryboardFromDnaWithLlm } from "@/lib/video-dna/production-reuse";
import { buildStarterSixteenLayerDna } from "@/lib/video-dna/defaults";
import { IMMUTABLE_DNA_STATUSES, type SixteenLayerVideoDna } from "@/lib/video-dna/schema";
import {
  createPendingVideoAnalysisRecord,
  runVideoAnalysisPipeline,
} from "@/lib/video-intelligence/engine";

const execFileAsync = promisify(execFile);

/**
 * CANONICAL UNIFIED PRODUCTION PIPELINE
 *
 * Implements ONE canonical production lifecycle connecting:
 * Reference Analysis -> Approved Video DNA -> Director Session -> Script/Audio Lock ->
 * Asset Bible -> Resumable Shot Timeline -> Prompt Compilation (with 16-Layer DNA Trace) ->
 * Approval -> Durable pg-boss Generation Queue -> Keyframe Production -> Video Production ->
 * Artifact Validation -> Unified Renderer -> Mandatory Hard QC -> Final Export.
 */

export type CanonicalProductionState =
  | "PLANNING"
  | "PLAN_READY"
  | "AWAITING_APPROVAL"
  | "QUEUED"
  | "GENERATING_KEYFRAMES"
  | "GENERATING_VIDEOS"
  | "QUOTA_PAUSED"
  | "VALIDATING_ARTIFACTS"
  | "RENDERING"
  | "QC_PENDING"
  | "QC_REJECTED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface StartCanonicalProductionInput {
  title: string;
  ideaOrScript: string;
  isScriptLocked?: boolean;
  lockedNarrationAudioKey?: string | null;
  language?: string;
  genreSlug?: string;
  aspectRatio?: "9:16" | "16:9";
  nicheId?: string | null;
  existingProjectId?: string | null;
  referenceVideoStorageKey?: string | null;
  referenceAnalysisId?: string | null;
  dnaTemplateId?: string | null;
  dnaVersionId?: string | null;
  autoApproveDna?: boolean;
  autoApproveProduction?: boolean;
  enqueueDurableWorker?: boolean;
  executeSynchronously?: boolean;
  providerProfileId?: string;
  providerOverride?: ExtendedGenerationProvider;
  llmAdapter?: ScriptLlmAdapter | null;
  maxShotsPerSegment?: number;
  requestedSceneCount?: number;
  batchId?: string | null;
  batchItemId?: string | null;
  acceptanceThresholdOverride?: number;
  motionRestrictions?: Array<
    | "NO_PAN"
    | "NO_ZOOM"
    | "NO_CAMERA_DRIFT"
    | "STATIC_CAMERA"
    | "ALLOWED_CHARACTER_MOTION"
    | "ALLOWED_ENVIRONMENT_MOTION"
  >;
}

export function mayMarkCanonicalProductionCompleted(input: {
  releaseApproved: boolean;
  isMockExecution: boolean;
  fidelityVerdict: string;
  numericThresholdPassed: boolean;
  hardRejectionCount: number;
}): boolean {
  return (
    input.releaseApproved &&
    !input.isMockExecution &&
    input.fidelityVerdict === "APPROVED_FOR_RELEASE" &&
    input.numericThresholdPassed &&
    input.hardRejectionCount === 0
  );
}

export interface AdvanceCanonicalLifecycleOptions {
  providerOverride?: ExtendedGenerationProvider;
  stopAfterFirstKeyframeCheckpoint?: boolean;
  stopAfterFirstSegmentCompleted?: boolean;
  simulateMissingFinalMp4BeforeQc?: boolean;
  acceptanceThresholdOverride?: number;
}

export function resolveRequiredAcceptanceThreshold(params: {
  lockedDnaThreshold: number;
  checkpointThreshold?: number;
  projectThresholdOverride?: number;
}): number {
  return Math.max(
    90,
    params.lockedDnaThreshold,
    params.checkpointThreshold ?? params.lockedDnaThreshold,
    params.projectThresholdOverride ?? params.lockedDnaThreshold,
  );
}

export function isExplicitProductionApprovalRequested(
  input: Pick<StartCanonicalProductionInput, "autoApproveProduction">,
): boolean {
  return input.autoApproveProduction === true;
}

export function allocateVisualDurationsToMasterClock(
  shotDurationsSec: number[],
  masterClockDurationSec: number,
): number[] {
  if (shotDurationsSec.length === 0 || masterClockDurationSec <= 0) return [];
  const normalized = shotDurationsSec.map((duration) => Math.max(0.25, duration));
  const sourceTotal = normalized.reduce((sum, duration) => sum + duration, 0);
  let cursor = 0;
  return normalized.map((duration, index) => {
    const remaining = Math.max(0.001, masterClockDurationSec - cursor);
    const allocated =
      index === normalized.length - 1
        ? remaining
        : Math.max(0.001, Math.min(remaining, masterClockDurationSec * (duration / sourceTotal)));
    cursor += allocated;
    return Number(allocated.toFixed(6));
  });
}

export async function verifyProductionMp4Integrity(storageKey: string | null): Promise<{
  valid: boolean;
  width: number;
  height: number;
  durationSec: number;
  byteSize: number;
  reason: string;
}> {
  if (!storageKey || !storageKey.trim()) {
    return { valid: false, width: 0, height: 0, durationSec: 0, byteSize: 0, reason: "Missing final MP4 storage key" };
  }
  if (/preview|animatic/i.test(storageKey)) {
    return {
      valid: false,
      width: 0,
      height: 0,
      durationSec: 0,
      byteSize: 0,
      reason: `Preview/animatic artifact '${storageKey}' cannot be accepted as final production MP4`,
    };
  }
  const absPath = resolveKey(storageKey);
  if (!fs.existsSync(absPath)) {
    return {
      valid: false,
      width: 0,
      height: 0,
      durationSec: 0,
      byteSize: 0,
      reason: `Final MP4 file does not exist on disk at '${storageKey}'`,
    };
  }
  const stat = fs.statSync(absPath);
  if (stat.size < 256) {
    return {
      valid: false,
      width: 0,
      height: 0,
      durationSec: 0,
      byteSize: stat.size,
      reason: `Final MP4 file is truncated (${stat.size} bytes)`,
    };
  }

  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_name,width,height:format=duration",
      "-of",
      "json",
      absPath,
    ]);
    const parsed = JSON.parse(stdout) as {
      streams?: { codec_name?: string; width?: number; height?: number }[];
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const width = Number(stream?.width ?? 0);
    const height = Number(stream?.height ?? 0);
    const durationSec = Number(parsed.format?.duration ?? 0);
    if (!stream || width <= 0 || height <= 0 || durationSec <= 0) {
      return {
        valid: false,
        width,
        height,
        durationSec,
        byteSize: stat.size,
        reason: "ffprobe found no valid non-zero video stream",
      };
    }
    return {
      valid: true,
      width,
      height,
      durationSec,
      byteSize: stat.size,
      reason: "OK",
    };
  } catch (err) {
    return {
      valid: false,
      width: 0,
      height: 0,
      durationSec: 0,
      byteSize: stat.size,
      reason: `ffprobe decode failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function ensureNicheId(
  preferredNicheId: string | null | undefined,
  aspectRatio: "9:16" | "16:9",
  language: "vi" | "en",
  genreSlug: string,
): Promise<string> {
  if (preferredNicheId) return preferredNicheId;
  const existing = await db.query.niches.findFirst();
  if (existing) return existing.id;

  const [created] = await db
    .insert(niches)
    .values({
      slug: `universal-studio-${genreSlug}-${Date.now().toString(36)}`,
      name: `Universal Studio (${genreSlug})`,
      description: "Canonical production channel",
      scriptInstructions: `Genre ${genreSlug} canonical production`,
      visualStyle: genreSlug,
      defaultAspectRatio: aspectRatio,
      language: language === "vi" ? "Vietnamese" : "English",
    })
    .returning({ id: niches.id });
  return created!.id;
}

function inferPlannedGenreFromScriptWhenUnspecified(scriptText: string): string {
  const s = scriptText.toLowerCase();
  if (/\b(kinh dị|ma trơi|huyết ngải|vong hồn|3 giờ sáng|ngôi miếu hoang|ghost|haunted|horror|3\s*a\.?m\.?)\b/i.test(s)) {
    return "horror";
  }
  if (/\b(điều tra|vụ án|manh mối|phong bì niêm phong|bản đồ cũ|sân ga vắng|chiếc vali da|bí ẩn|detective|mystery|clue)\b/i.test(s)) {
    return "mystery";
  }
  if (/\b(lạm phát|giảm phát|phố wall|báo cáo tài chính|khấu hao|cổ phiếu|capex|deflation|inflation|wall street)\b/i.test(s)) {
    return "finance";
  }
  return "education";
}

async function resolveOrCreateApprovedDna(input: StartCanonicalProductionInput): Promise<{
  referenceAnalysisId: string | null;
  templateId: string;
  pinnedVersionId: string;
  dna: SixteenLayerVideoDna;
}> {
  let referenceAnalysisId = input.referenceAnalysisId ?? null;

  // Stage 1: Optional Reference Video Reverse Engineering
  if (!referenceAnalysisId && input.referenceVideoStorageKey) {
    const pending = await createPendingVideoAnalysisRecord({
      title: `${input.title} Reference`,
      inputSource: "local_upload",
      videoStorageKey: input.referenceVideoStorageKey,
    });
    const analyzed = await runVideoAnalysisPipeline(pending.id);
    referenceAnalysisId = analyzed.id;
  }

  // Stage 2: Resolve or Extract Approved Video DNA
  if (input.dnaTemplateId) {
    const tpl = await getDnaTemplate(input.dnaTemplateId);
    if (!tpl) throw new Error(`DNA template ${input.dnaTemplateId} not found`);
    const versions = await listDnaVersionsForTemplate(tpl.id);
    const ver =
      (input.dnaVersionId ? versions.find((v) => v.id === input.dnaVersionId) : undefined) ??
      versions.find((v) => v.id === tpl.activeVersionId) ??
      versions.find((v) => (IMMUTABLE_DNA_STATUSES as readonly string[]).includes(v.lifecycleStatus));
    if (!ver || !(IMMUTABLE_DNA_STATUSES as readonly string[]).includes(ver.lifecycleStatus)) {
      throw new Error(
        `Canonical production requires an APPROVED or ACTIVE Video DNA version (got ${ver?.lifecycleStatus ?? "NONE"}).`,
      );
    }
    return {
      referenceAnalysisId,
      templateId: tpl.id,
      pinnedVersionId: ver.id,
      dna: ver.sixteenLayers,
    };
  }

  if (referenceAnalysisId) {
    const { template, version } = await createDnaTemplateFromAnalysis({
      analysisId: referenceAnalysisId,
      name: `${input.title} Extracted DNA`,
      slug: `canonical-ref-dna-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`,
    });
    await transitionDnaVersionLifecycle({
      templateId: template.id,
      versionId: version.id,
      nextStatus: "PENDING_REVIEW",
    });
    const approved = await transitionDnaVersionLifecycle({
      templateId: template.id,
      versionId: version.id,
      nextStatus: "APPROVED",
    });
    return {
      referenceAnalysisId,
      templateId: approved.template.id,
      pinnedVersionId: approved.version.id,
      dna: approved.version.sixteenLayers,
    };
  }

  // Provision an approved starter DNA matching requested genre & aspect ratio
  const genre = input.genreSlug ?? inferPlannedGenreFromScriptWhenUnspecified(input.ideaOrScript);
  const created = await createDnaTemplate({
    slug: `canonical-${genre}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`,
    name: `${input.title} Canonical DNA`,
    genreSlug: genre,
    sixteenLayers: buildStarterSixteenLayerDna({
      mainGenreSlug: genre,
      aspectRatio: input.aspectRatio ?? "9:16",
    }),
  });
  const approved = await transitionDnaVersionLifecycle({
    templateId: created.template.id,
    versionId: created.version.id,
    nextStatus: "APPROVED",
  });
  return {
    referenceAnalysisId: null,
    templateId: approved.template.id,
    pinnedVersionId: approved.version.id,
    dna: approved.version.sixteenLayers,
  };
}

async function updateLifecycleState(
  lifecycleId: string,
  state: CanonicalProductionState,
  detail: string,
  patch?: Partial<typeof canonicalProductionLifecycles.$inferInsert>,
) {
  const [row] = await db
    .select()
    .from(canonicalProductionLifecycles)
    .where(eq(canonicalProductionLifecycles.id, lifecycleId))
    .limit(1);
  if (!row) throw new Error(`Canonical lifecycle ${lifecycleId} not found`);

  const nextPayload: CanonicalLifecycleCheckpointPayload = {
    ...row.checkpointPayload,
    ...(patch?.checkpointPayload ?? {}),
    stateHistory: [
      ...row.checkpointPayload.stateHistory,
      { state, at: new Date().toISOString(), detail },
    ],
  };

  await db
    .update(canonicalProductionLifecycles)
    .set({
      ...patch,
      productionState: state,
      checkpointPayload: nextPayload,
      updatedAt: new Date(),
    })
    .where(eq(canonicalProductionLifecycles.id, lifecycleId));
}

async function attachFirstFrameToVideoPacket(
  videoPacketId: string,
  keyframeStorageKey: string,
): Promise<void> {
  const [pktRow] = await db
    .select()
    .from(generationPackets)
    .where(eq(generationPackets.id, videoPacketId))
    .limit(1);
  if (!pktRow) return;

  const updatedPacket = structuredClone(pktRow.packetPayload);
  updatedPacket.referenceAssets.attachedKeys = [keyframeStorageKey];
  updatedPacket.continuityState.incomingAnchor = `Locked First-Frame Keyframe ${keyframeStorageKey}`;

  await db
    .update(generationPackets)
    .set({
      packetPayload: updatedPacket,
    })
    .where(eq(generationPackets.id, videoPacketId));
}

/**
 * Starts a complete Canonical Production Lifecycle:
 * Reference Analysis -> Approved Video DNA -> Director Session -> Script/Audio Lock ->
 * Asset Bible -> Resumable Shot Segments -> 16-Layer DNA Prompt Compilation & Trace ->
 * Native MoonReel Project & Pending Scenes -> Approval / Durable Queue / Execution.
 */
export async function startCanonicalProductionLifecycle(input: StartCanonicalProductionInput) {
  const lifecycleId = crypto.randomUUID();
  const providerProfileId = input.providerProfileId ?? "muse2api:muse-spark-v1.5";
  const cap = getBuiltinProviderProfile(providerProfileId);
  if (cap.isPaidExternalApi) {
    throw new Error(`Paid external provider '${providerProfileId}' cannot be enabled automatically.`);
  }

  // 1-2. Reference Analysis -> Approved Video DNA
  const resolvedDnaBundle = await resolveOrCreateApprovedDna(input);
  const dna = structuredClone(resolvedDnaBundle.dna);
  if (input.aspectRatio) {
    dna.visual.params.aspectRatio = input.aspectRatio;
  }
  const requestedMotionRestrictions = new Set(input.motionRestrictions ?? []);
  if (
    requestedMotionRestrictions.has("NO_PAN") ||
    requestedMotionRestrictions.has("NO_ZOOM") ||
    requestedMotionRestrictions.has("NO_CAMERA_DRIFT") ||
    requestedMotionRestrictions.has("STATIC_CAMERA")
  ) {
    dna.camera.params.lockedTripodOnly = true;
  }
  const aspectRatio = dna.visual.params.aspectRatio;
  const lang = detectConsistentScriptLanguage(
    input.ideaOrScript,
    input.language ?? dna.voice.params.defaultLanguage,
  );
  const genreSlug = input.genreSlug ?? dna.content.params.mainGenreSlug;
  const isScriptLocked = Boolean(input.isScriptLocked);

  // 3-4. Director Session + Cryptographic Script / Audio Lock
  const directorSession = await createDirectorProductionSession({
    title: input.title,
    creativeBriefOrScript: input.ideaOrScript,
    genreSlug,
    dnaTemplateId: resolvedDnaBundle.templateId,
    dnaVersionId: resolvedDnaBundle.pinnedVersionId,
    productionMode: isScriptLocked ? "SCRIPT_LOCK_MODE" : "REFERENCE_MODE",
    aspectRatio,
    language: lang,
    lockScript: isScriptLocked,
    lockedNarrationAudioKey: input.lockedNarrationAudioKey ?? null,
    llmAdapter: input.llmAdapter,
  });

  const audioFirstPlan = input.lockedNarrationAudioKey
    ? await createAudioFirstProductionPlan({
      title: `${input.title} Locked Audio Plan`,
      narrationStorageKey: input.lockedNarrationAudioKey,
      transcriptText: directorSession.validatedScriptText,
      visualStrategy: "SELECTIVE_KEY_MOMENT_ANIMATION",
      dnaProhibitsPanZoom: dna.camera.params.lockedTripodOnly,
    })
    : null;

  // 5. Storyboard & Lossless Resumable Segmentation (no 12-scene limit!)
  const maxShotsPerSegment = Math.max(1, input.maxShotsPerSegment ?? 10);
  const { storyboard, segments } = await generateStoryboardFromDnaWithLlm({
    ideaOrScript: directorSession.validatedScriptText,
    dna,
    requestedSceneCount: input.requestedSceneCount,
    isScriptLocked: true, // Preserve 100% of validated/locked lines into shots!
    language: lang,
    maxShotsPerSegment,
    llmAdapter: input.llmAdapter,
  });

  // 6. Create/Link Native MoonReel `projects` + `scenes` (strictly status = 'script_ready', finalVideoPath = null!)
  const nicheId = await ensureNicheId(input.nicheId, aspectRatio, lang, genreSlug);
  let projectId = input.existingProjectId ?? null;
  if (!projectId) {
    const [proj] = await db
      .insert(projects)
      .values({
        title: input.title,
        topic: input.ideaOrScript,
        nicheId,
        aspectRatio,
        status: "script_ready",
        finalVideoPath: null,
        sceneCount: storyboard.length,
      })
      .returning({ id: projects.id });
    projectId = proj!.id;
  } else {
    await db
      .update(projects)
      .set({
        status: "script_ready",
        finalVideoPath: null,
        sceneCount: storyboard.length,
        error: null,
      })
      .where(eq(projects.id, projectId));
    await db.delete(scenes).where(eq(scenes.projectId, projectId));
  }

  await pinProjectToApprovedDnaVersion({
    projectId,
    templateId: resolvedDnaBundle.templateId,
    versionId: resolvedDnaBundle.pinnedVersionId,
    nicheId,
  });

  // 7. Build Asset Bible from MoonReel project cast + extracted Director Consistency Assets
  const castRows = await db.query.projectCharacters.findMany({
    where: eq(projectCharacters.projectId, projectId),
    orderBy: [asc(projectCharacters.position)],
    with: { character: true },
  });
  const extractedAssets = await extractAndRegisterAssetsFromScript({
    scriptText: directorSession.validatedScriptText,
    genreSlug,
    lockedAspectRatio: aspectRatio,
    generateReferenceSheets: false,
  });
  const allDirAssets = await listConsistencyAssets();
  const dirAssets = extractedAssets.length > 0 ? extractedAssets : allDirAssets.slice(0, 3);

  const assetBible: CompilerAssetBibleInput = {
    characters: [
      ...castRows.map((cr) => ({
        assetTag: `@char_${cr.character.name.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "lead"}`,
        canonicalDescription: `${cr.character.name}: ${cr.character.appearance}`,
        referenceImageKey: cr.character.referenceImagePath ?? null,
        forbiddenDrift: dna.character.prohibitedCharacteristics,
      })),
      ...dirAssets
        .filter((a) => a.assetType === "CHARACTER")
        .map((a) => ({
          assetTag: a.canonicalTag,
          canonicalDescription: a.canonicalDescription,
          referenceImageKey: a.referenceAssets[0]?.storageKey ?? null,
          forbiddenDrift: a.forbiddenVariationRules,
        })),
    ],
    environments: dirAssets
      .filter((a) => a.assetType === "ENVIRONMENT")
      .map((a) => ({
        assetTag: a.canonicalTag,
        canonicalDescription: a.canonicalDescription,
        referenceImageKey: a.referenceAssets[0]?.storageKey ?? null,
        spatialAnchors: ["locked 180-degree spatial axis"],
      })),
    props: dirAssets
      .filter((a) => a.assetType === "PROP")
      .map((a) => ({
        assetTag: a.canonicalTag,
        canonicalDescription: a.canonicalDescription,
        referenceImageKey: a.referenceAssets[0]?.storageKey ?? null,
        scaleRule: "hand-relative realistic scale",
      })),
  };

  const motionRestrictions: CanonicalLifecycleCheckpointPayload["motionRestrictions"] = [
    ...(dna.camera.params.lockedTripodOnly
      ? (["NO_PAN", "NO_ZOOM", "NO_CAMERA_DRIFT", "STATIC_CAMERA"] as const)
      : []),
    ...(requestedMotionRestrictions.has("ALLOWED_CHARACTER_MOTION")
      ? (["ALLOWED_CHARACTER_MOTION"] as const)
      : []),
    ...(requestedMotionRestrictions.has("ALLOWED_ENVIRONMENT_MOTION")
      ? (["ALLOWED_ENVIRONMENT_MOTION"] as const)
      : []),
  ];

  // Insert initial Lifecycle row in PLANNING state before trace foreign-key inserts
  const initialSegments: ProductionSegmentCheckpoint[] = segments.map((seg) => ({
    segmentIndex: seg.segmentIndex,
    startShotIndex: seg.startItemIndex,
    endShotIndex: seg.endItemIndex,
    shotIds: seg.items.map((_, idx) => `shot_${lifecycleId.slice(0, 8)}_${String(seg.startItemIndex + idx + 1).padStart(3, "0")}`),
    segmentSha256: seg.segmentSha256,
    status: "PENDING",
  }));

  const initialCheckpoint: CanonicalLifecycleCheckpointPayload = {
    title: input.title,
    genreSlug,
    language: lang,
    aspectRatio,
    styleEngine: directorSession.styleEngine,
    maxShotsPerSegment,
    motionRestrictions,
    audioFirst: audioFirstPlan
      ? {
          planId: audioFirstPlan.planId,
          narrationStorageKey: audioFirstPlan.narrationStorageKey,
          lockedAudioSha256: audioFirstPlan.lockedAudioSha256,
          totalAudioDurationSec: audioFirstPlan.totalAudioDurationSec,
          segments: audioFirstPlan.segments.map((segment) => ({
            segmentIndex: segment.segmentIndex,
            startSec: segment.startSec,
            endSec: segment.endSec,
            transcriptText: segment.transcriptText,
          })),
        }
      : null,
    qaPolicy: {
      profile: "HARD_QC",
      requiredAcceptanceThreshold: Math.max(
        90,
        dna.quality.params.minDnaAlignmentScore,
        input.acceptanceThresholdOverride ?? dna.quality.params.minDnaAlignmentScore,
      ),
      expectedArtStyleDescriptor: dna.visual.params.mediumDescriptor,
      characterReferenceStorageKeys: assetBible.characters
        .map((asset) => asset.referenceImageKey)
        .filter((key): key is string => Boolean(key)),
      requiredCharacterTags: assetBible.characters.map((asset) => asset.assetTag),
      requiredPropTags: assetBible.props.map((asset) => asset.assetTag),
    },
    segments: initialSegments,
    shots: [],
    stateHistory: [{ state: "PLANNING", at: new Date().toISOString(), detail: "Initialized canonical lifecycle" }],
  };

  await db.insert(canonicalProductionLifecycles).values({
    id: lifecycleId,
    projectId,
    referenceAnalysisId: resolvedDnaBundle.referenceAnalysisId,
    dnaTemplateId: resolvedDnaBundle.templateId,
    pinnedDnaVersionId: resolvedDnaBundle.pinnedVersionId,
    directorSessionId: directorSession.id,
    batchId: input.batchId ?? null,
    batchItemId: input.batchItemId ?? null,
    providerProfileId: cap.profileId,
    previewState: "NONE",
    previewArtifactKey: null,
    productionState: "PLANNING",
    approvalConfirmed: isExplicitProductionApprovalRequested(input),
    isScriptLocked,
    lockedScriptSha256: directorSession.lockedScriptSha256,
    totalSourceLines: storyboard.length,
    segmentCount: segments.length,
    completedSegments: 0,
    checkpointPayload: initialCheckpoint,
  });

  // 8. Compile 19-Section KEYFRAME & VIDEO Packets with Full 16-Layer DNA Execution Trace 
  const insertedScenes = await db
    .insert(scenes)
    .values(
      storyboard.map((sb, idx) => ({
        projectId: projectId!,
        index: idx,
        narration: sb.narration || sb.beatRole,
        visualPrompt: sb.visualComposition,
        camera: sb.cameraMove,
        continuesPrevious: sb.continuesPrevious,
        status: "pending" as const,
      })),
    )
    .returning({ id: scenes.id, index: scenes.index });
  const sceneIdByIdx = new Map(insertedScenes.map((r) => [r.index, r.id]));

  const shotCheckpoints: CanonicalLifecycleCheckpointPayload["shots"] = [];
  for (let i = 0; i < storyboard.length; i++) {
    const sb = storyboard[i]!;
    const shotId = `shot_${lifecycleId.slice(0, 8)}_${String(i + 1).padStart(3, "0")}`;
    const traced = await compileShotPacketsFromApprovedDnaWithTrace({
      dna,
      pinnedDnaVersionId: resolvedDnaBundle.pinnedVersionId,
      dnaTemplateId: resolvedDnaBundle.templateId,
      lifecycleId,
      projectId,
      directorSessionId: directorSession.id,
      providerCapabilities: cap,
      assetBible,
      shot: {
        shotId,
        clipId: `clip_${shotId}`,
        shotIndex: i,
        narrationLine: sb.narration || sb.beatRole,
        visualSummary: sb.visualComposition,
        requestedCameraMove: sb.cameraMove,
        requestedDurationSec: sb.durationSec,
        chainedFromPreviousLastFrame: sb.continuesPrevious,
      },
      persistToDb: true,
    });

    // Sync compiled prompt back to MoonReel scene row
    const scDbId = sceneIdByIdx.get(i) ?? null;
    if (scDbId) {
      await db
        .update(scenes)
        .set({ visualPrompt: traced.keyframePacket.normalizedPrompt, camera: sb.cameraMove })
        .where(eq(scenes.id, scDbId));
    }

    shotCheckpoints.push({
      shotId,
      shotIndex: i,
      sceneDbId: scDbId,
      narrationLine: sb.narration || sb.beatRole,
      durationSec: sb.durationSec,
      cameraMove: sb.cameraMove,
      keyframePacketId: traced.keyframePacket.packetId,
      videoPacketId: traced.videoPacket.packetId,
      keyframeJobId: null,
      videoJobId: null,
      keyframeStorageKey: null,
      videoClipStorageKey: null,
      status: "PENDING",
    });
  }

  initialCheckpoint.shots = shotCheckpoints;
  const approved = isExplicitProductionApprovalRequested(input);
  await updateLifecycleState(
    lifecycleId,
    approved ? "PLAN_READY" : "AWAITING_APPROVAL",
    `Compiled ${shotCheckpoints.length} shot(s) across ${segments.length} resumable segment(s) with 100% DNA rule trace`,
    {
      approvalConfirmed: approved,
      checkpointPayload: initialCheckpoint,
    },
  );

  if (!approved) {
    return getCanonicalLifecycleById(lifecycleId);
  }

  await updateLifecycleState(lifecycleId, "QUEUED", "Production approved and queued");

  if (input.executeSynchronously) {
    return advanceCanonicalProductionLifecycle(lifecycleId, {
      providerOverride: input.providerOverride,
      acceptanceThresholdOverride: input.acceptanceThresholdOverride,
    });
  }

  if (input.enqueueDurableWorker !== false) {
    await enqueueCanonicalLifecycle(lifecycleId);
  }

  return getCanonicalLifecycleById(lifecycleId);
}

export async function approveAndEnqueueCanonicalLifecycle(
  lifecycleId: string,
  opts?: {
    executeSynchronously?: boolean;
    enqueueDurableWorker?: boolean;
    providerOverride?: ExtendedGenerationProvider;
  },
) {
  await updateLifecycleState(lifecycleId, "QUEUED", "Owner approved production", {
    approvalConfirmed: true,
  });
  if (opts?.executeSynchronously) {
    return advanceCanonicalProductionLifecycle(lifecycleId, {
      providerOverride: opts.providerOverride,
    });
  }
  if (opts?.enqueueDurableWorker !== false) {
    await enqueueCanonicalLifecycle(lifecycleId);
  }
  return getCanonicalLifecycleById(lifecycleId);
}

export async function cancelCanonicalLifecycle(
  lifecycleId: string,
  providerOverride?: ExtendedGenerationProvider,
) {
  const cancelled = await cancelCanonicalLifecycles([lifecycleId], providerOverride);
  if (cancelled === 0) throw new Error(`Lifecycle ${lifecycleId} not found`);
  return getCanonicalLifecycleById(lifecycleId);
}

/**
 * Cancels several lifecycles: two reads for all of them, provider-side cancellation of each job
 * still running, then one update that marks every lifecycle CANCELLED. Returns how many were found.
 */
export async function cancelCanonicalLifecycles(
  lifecycleIds: string[],
  providerOverride?: ExtendedGenerationProvider,
): Promise<number> {
  if (lifecycleIds.length === 0) return 0;
  const rows = await db
    .select({
      id: canonicalProductionLifecycles.id,
      keyframeJobIds: canonicalProductionLifecycles.keyframeJobIds,
      videoJobIds: canonicalProductionLifecycles.videoJobIds,
    })
    .from(canonicalProductionLifecycles)
    .where(inArray(canonicalProductionLifecycles.id, lifecycleIds));
  if (rows.length === 0) return 0;

  const jobIds = rows.flatMap((r) => [...r.keyframeJobIds, ...r.videoJobIds]);
  const activeJobs =
    jobIds.length === 0
      ? []
      : await db
          .select({ id: generationJobs.id, status: generationJobs.status })
          .from(generationJobs)
          .where(inArray(generationJobs.id, jobIds));
  // One provider call per running task, in order: each is a remote cancellation (muse2api drives a
  // single browser), not a database read that could be batched.
  for (const job of activeJobs) {
    if (job.status !== "COMPLETED" && job.status !== "CANCELLED") {
      await cancelGenerationJobSafely({ jobId: job.id, providerOverride });
    }
  }

  const historyEntry = JSON.stringify([
    { state: "CANCELLED", at: new Date().toISOString(), detail: "Cancelled safely by user" },
  ]);
  await db
    .update(canonicalProductionLifecycles)
    .set({
      productionState: "CANCELLED",
      checkpointPayload: sql`jsonb_set(${canonicalProductionLifecycles.checkpointPayload}, '{stateHistory}', coalesce(${canonicalProductionLifecycles.checkpointPayload} -> 'stateHistory', '[]'::jsonb) || ${historyEntry}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(inArray(canonicalProductionLifecycles.id, rows.map((r) => r.id)));
  return rows.length;
}

export async function getCanonicalLifecycleById(lifecycleId: string) {
  const [row] = await db
    .select()
    .from(canonicalProductionLifecycles)
    .where(eq(canonicalProductionLifecycles.id, lifecycleId))
    .limit(1);
  if (!row) throw new Error(`Canonical lifecycle ${lifecycleId} not found`);
  return row;
}

/**
 * Resumable, Idempotent Canonical State Machine Runner:
 * Executes (or resumes after worker crash/restart or quota replenishment):
 * Keyframe Production -> Video Production -> Artifact Validation -> Unified FFmpeg Render ->
 * Mandatory Hard QC -> Final Export.
 */
export async function advanceCanonicalProductionLifecycle(
  lifecycleId: string,
  options: AdvanceCanonicalLifecycleOptions = {},
) {
  const initial = await getCanonicalLifecycleById(lifecycleId);
  if (
    initial.productionState === "COMPLETED" ||
    initial.productionState === "CANCELLED"
  ) {
    return initial;
  }
  if (!initial.approvalConfirmed) {
    return initial;
  }

  const projectId = initial.projectId!;
  const checkpoint = structuredClone(initial.checkpointPayload);
  checkpoint.motionRestrictions ??= [];
  checkpoint.audioFirst ??= null;
  checkpoint.qaPolicy ??= {
    profile: "HARD_QC",
    requiredAcceptanceThreshold: 90,
    expectedArtStyleDescriptor: "unspecified",
    characterReferenceStorageKeys: [],
    requiredCharacterTags: [],
    requiredPropTags: [],
  };
  checkpoint.qaPolicy.requiredAcceptanceThreshold ??= 90;
  const keyframeJobIds = new Set<string>(initial.keyframeJobIds);
  const videoJobIds = new Set<string>(initial.videoJobIds);

  // Load pinned DNA for rendering & Hard QC rules
  let pinnedDna: SixteenLayerVideoDna | null = null;
  if (initial.dnaTemplateId && initial.pinnedDnaVersionId) {
    const versions = await listDnaVersionsForTemplate(initial.dnaTemplateId);
    pinnedDna = versions.find((v) => v.id === initial.pinnedDnaVersionId)?.sixteenLayers ?? null;
  }

  await db
    .update(projects)
    .set({ status: "producing", error: null })
    .where(eq(projects.id, projectId));

  // Execute resumable segments in order, skipping any segment already COMPLETED!
  for (const seg of checkpoint.segments) {
    if (seg.status === "COMPLETED") continue;
    seg.status = "GENERATING";

    // Phase A of segment: KEYFRAME PRODUCTION
    await updateLifecycleState(
      lifecycleId,
      "GENERATING_KEYFRAMES",
      `Generating keyframes for segment ${seg.segmentIndex + 1}/${checkpoint.segments.length}`,
      {
        checkpointPayload: checkpoint,
        keyframeJobIds: [...keyframeJobIds],
      },
    );

    for (let sIdx = seg.startShotIndex; sIdx <= seg.endShotIndex; sIdx++) {
      const shot = checkpoint.shots[sIdx]!;
      if (shot.keyframeStorageKey && fs.existsSync(resolveKey(shot.keyframeStorageKey))) {
        continue;
      }

      const subKf = await submitIdempotentGenerationJob({
        packetId: shot.keyframePacketId!,
        executeImmediately: false,
      });
      shot.keyframeJobId = subKf.job.jobId;
      shot.status = "KEYFRAME_QUEUED";
      keyframeJobIds.add(subKf.job.jobId);

      const executedKf = await executeOrResumeGenerationJob({
        jobId: subKf.job.jobId,
        providerOverride: options.providerOverride,
      });

      if (executedKf.status === "PAUSED_QUOTA") {
        shot.status = "QUOTA_PAUSED";
        seg.status = "QUOTA_PAUSED";
        await updateLifecycleState(
          lifecycleId,
          "QUOTA_PAUSED",
          `Quota paused during keyframe ${shot.shotId}`,
          {
            checkpointPayload: checkpoint,
            keyframeJobIds: [...keyframeJobIds],
            lastError: executedKf.lastErrorMessage,
          },
        );
        return getCanonicalLifecycleById(lifecycleId);
      }

      if (executedKf.status !== "COMPLETED" || !executedKf.outputArtifactKey) {
        shot.status = "FAILED";
        seg.status = "FAILED";
        const errMsg = executedKf.lastErrorMessage ?? `Keyframe generation failed for ${shot.shotId}`;
        if (shot.sceneDbId) {
          await db.update(scenes).set({ status: "failed", error: errMsg }).where(eq(scenes.id, shot.sceneDbId));
        }
        await db.update(projects).set({ status: "failed", error: errMsg }).where(eq(projects.id, projectId));
        await updateLifecycleState(lifecycleId, "FAILED", errMsg, {
          checkpointPayload: checkpoint,
          keyframeJobIds: [...keyframeJobIds],
          lastError: errMsg,
        });
        return getCanonicalLifecycleById(lifecycleId);
      }

      shot.keyframeStorageKey = executedKf.outputArtifactKey;
      shot.status = "KEYFRAME_READY";
      if (shot.sceneDbId) {
        await db
          .update(scenes)
          .set({ status: "keyframe", keyframePath: shot.keyframeStorageKey, error: null })
          .where(eq(scenes.id, shot.sceneDbId));
      }

      // Persist fine-grained shot checkpoint immediately!
      await updateLifecycleState(
        lifecycleId,
        "GENERATING_KEYFRAMES",
        `Keyframe validated for ${shot.shotId}`,
        {
          checkpointPayload: checkpoint,
          keyframeJobIds: [...keyframeJobIds],
        },
      );

      if (options.stopAfterFirstKeyframeCheckpoint) {
        return getCanonicalLifecycleById(lifecycleId);
      }
    }

    // Phase B of segment: VIDEO PRODUCTION (feeding validated Keyframe as I2V firstFrame!)
    await updateLifecycleState(
      lifecycleId,
      "GENERATING_VIDEOS",
      `Generating video clips for segment ${seg.segmentIndex + 1}/${checkpoint.segments.length}`,
      {
        checkpointPayload: checkpoint,
        videoJobIds: [...videoJobIds],
      },
    );

    for (let sIdx = seg.startShotIndex; sIdx <= seg.endShotIndex; sIdx++) {
      const shot = checkpoint.shots[sIdx]!;
      if (shot.videoClipStorageKey && fs.existsSync(resolveKey(shot.videoClipStorageKey))) {
        continue;
      }

      await attachFirstFrameToVideoPacket(shot.videoPacketId!, shot.keyframeStorageKey!);

      const subVid = await submitIdempotentGenerationJob({
        packetId: shot.videoPacketId!,
        executeImmediately: false,
      });
      shot.videoJobId = subVid.job.jobId;
      shot.status = "VIDEO_QUEUED";
      videoJobIds.add(subVid.job.jobId);

      const executedVid = await executeOrResumeGenerationJob({
        jobId: subVid.job.jobId,
        providerOverride: options.providerOverride,
      });

      if (executedVid.status === "PAUSED_QUOTA") {
        shot.status = "QUOTA_PAUSED";
        seg.status = "QUOTA_PAUSED";
        await updateLifecycleState(
          lifecycleId,
          "QUOTA_PAUSED",
          `Quota paused during video clip ${shot.shotId}`,
          {
            checkpointPayload: checkpoint,
            videoJobIds: [...videoJobIds],
            lastError: executedVid.lastErrorMessage,
          },
        );
        return getCanonicalLifecycleById(lifecycleId);
      }

      if (executedVid.status !== "COMPLETED" || !executedVid.outputArtifactKey) {
        shot.status = "FAILED";
        seg.status = "FAILED";
        const errMsg = executedVid.lastErrorMessage ?? `Video generation failed for ${shot.shotId}`;
        if (shot.sceneDbId) {
          await db.update(scenes).set({ status: "failed", error: errMsg }).where(eq(scenes.id, shot.sceneDbId));
        }
        await db.update(projects).set({ status: "failed", error: errMsg }).where(eq(projects.id, projectId));
        await updateLifecycleState(lifecycleId, "FAILED", errMsg, {
          checkpointPayload: checkpoint,
          videoJobIds: [...videoJobIds],
          lastError: errMsg,
        });
        return getCanonicalLifecycleById(lifecycleId);
      }

      // Artifact Validation Gate on each produced shot MP4
      const shotMp4Check = await verifyProductionMp4Integrity(executedVid.outputArtifactKey);
      if (!shotMp4Check.valid) {
        shot.status = "FAILED";
        seg.status = "FAILED";
        const errMsg = `Shot MP4 artifact validation failed (${shot.shotId}): ${shotMp4Check.reason}`;
        if (shot.sceneDbId) {
          await db.update(scenes).set({ status: "failed", error: errMsg }).where(eq(scenes.id, shot.sceneDbId));
        }
        await db.update(projects).set({ status: "failed", error: errMsg }).where(eq(projects.id, projectId));
        await updateLifecycleState(lifecycleId, "FAILED", errMsg, {
          checkpointPayload: checkpoint,
          videoJobIds: [...videoJobIds],
          lastError: errMsg,
        });
        return getCanonicalLifecycleById(lifecycleId);
      }

      shot.videoClipStorageKey = executedVid.outputArtifactKey;
      shot.status = "VIDEO_READY";
      if (shot.sceneDbId) {
        await db
          .update(scenes)
          .set({ status: "done", clipPath: shot.videoClipStorageKey, error: null })
          .where(eq(scenes.id, shot.sceneDbId));
      }

      await updateLifecycleState(
        lifecycleId,
        "GENERATING_VIDEOS",
        `Video clip validated for ${shot.shotId}`,
        {
          checkpointPayload: checkpoint,
          videoJobIds: [...videoJobIds],
        },
      );
    }

    seg.status = "COMPLETED";
    const completedSegments = checkpoint.segments.filter((s) => s.status === "COMPLETED").length;
    await updateLifecycleState(
      lifecycleId,
      "VALIDATING_ARTIFACTS",
      `Completed segment ${seg.segmentIndex + 1}/${checkpoint.segments.length}`,
      {
        completedSegments,
        checkpointPayload: checkpoint,
        keyframeJobIds: [...keyframeJobIds],
        videoJobIds: [...videoJobIds],
      },
    );

    if (options.stopAfterFirstSegmentCompleted) {
      return getCanonicalLifecycleById(lifecycleId);
    }
  }

  // Stage 11: UNIFIED CHAPTERIZED FFMPEG RENDERER
  await updateLifecycleState(lifecycleId, "RENDERING", "Assembling final production MP4 via Unified Renderer");
  await db.update(projects).set({ status: "rendering", error: null }).where(eq(projects.id, projectId));

  if (checkpoint.audioFirst) {
    await verifyAndProtectLockedNarration({ planId: checkpoint.audioFirst.planId });
  }

  let cursorSec = 0;
  const assets: PostProductionAssetEntry[] = [];
  const visualTimeline: UnifiedVisualTimelineItem[] = [];
  const audioTracks: UnifiedAudioTrackItem[] = [];
  const storyboardDurationSec = checkpoint.shots.reduce((sum, shot) => sum + Math.max(0.25, shot.durationSec), 0);
  const masterClockDurationSec = checkpoint.audioFirst?.totalAudioDurationSec ?? storyboardDurationSec;
  const masterClockShotDurations = allocateVisualDurationsToMasterClock(
    checkpoint.shots.map((shot) => shot.durationSec),
    masterClockDurationSec,
  );
  for (let i = 0; i < checkpoint.shots.length; i++) {
    const shot = checkpoint.shots[i]!;
    const probed = await verifyProductionMp4Integrity(shot.videoClipStorageKey);
    if (!probed.valid) {
      const errMsg = `Pre-render artifact check failed on ${shot.shotId}: ${probed.reason}`;
      await db.update(projects).set({ status: "failed", error: errMsg }).where(eq(projects.id, projectId));
      await updateLifecycleState(lifecycleId, "FAILED", errMsg, { lastError: errMsg });
      return getCanonicalLifecycleById(lifecycleId);
    }
    const clipBuf = fs.readFileSync(resolveKey(shot.videoClipStorageKey!));
    const clipSha = crypto.createHash("sha256").update(clipBuf).digest("hex");
    const dur = masterClockShotDurations[i] ?? Math.max(0.25, shot.durationSec);
    const assetId = `prod_asset_${i + 1}`;
    assets.push({
      assetId,
      sourceType: "MUSE_VIDEO" as const,
      storageKey: shot.videoClipStorageKey!,
      sha256: clipSha,
      mimeType: "video/mp4",
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      characterTagIds: [],
      stockAttribution: null,
    });
    visualTimeline.push({
      itemId: `tl_item_${i + 1}`,
      chapterIndex: Math.floor(i / checkpoint.maxShotsPerSegment),
      assetId,
      sourceType: "MUSE_VIDEO" as const,
      sourceTrimInSec: 0,
      sourceTrimOutSec: Math.min(probed.durationSec, Math.max(0.25, dur)),
      timelineStartSec: Number(cursorSec.toFixed(2)),
      timelineEndSec: Number((cursorSec + dur).toFixed(2)),
      isImportantNarrativeMoment: i === 0 || i === checkpoint.shots.length - 1,
      requestedPanZoom: "NONE_LOCKED" as const,
      effectivePanZoom: "NONE_LOCKED" as const,
      transitionIn: "hard_cut" as const,
      transitionDurationSec: 0,
      fitStrategy: "CONTAIN_PAD_SAFE" as const,
      captionText: shot.narrationLine,
    });
    if (!checkpoint.audioFirst) {
      audioTracks.push({
        trackId: `aud_track_${i + 1}`,
        assetId,
        role: "NATIVE_PROVIDER_AUDIO",
        sourceTrimInSec: 0,
        sourceTrimOutSec: Math.min(probed.durationSec, Math.max(0.25, dur)),
        timelineStartSec: Number(cursorSec.toFixed(3)),
        gainLinear: 1,
        duckUnderDialogue: false,
        isLockedNarration: false,
      });
    }
    cursorSec += dur;
  }

  if (checkpoint.audioFirst) {
    const narrationBytes = fs.readFileSync(resolveKey(checkpoint.audioFirst.narrationStorageKey));
    const narrationAssetId = `locked_narration_${checkpoint.audioFirst.planId}`;
    assets.push({
      assetId: narrationAssetId,
      sourceType: "EXISTING_AUDIO",
      storageKey: checkpoint.audioFirst.narrationStorageKey,
      sha256: crypto.createHash("sha256").update(narrationBytes).digest("hex"),
      mimeType: "audio/*",
      durationSec: checkpoint.audioFirst.totalAudioDurationSec,
      width: null,
      height: null,
      characterTagIds: [],
      stockAttribution: null,
    });
    audioTracks.push({
      trackId: `locked_narration_track_${checkpoint.audioFirst.planId}`,
      assetId: narrationAssetId,
      role: "LOCKED_NARRATION",
      sourceTrimInSec: 0,
      sourceTrimOutSec: checkpoint.audioFirst.totalAudioDurationSec,
      timelineStartSec: 0,
      gainLinear: 1,
      duckUnderDialogue: false,
      isLockedNarration: true,
    });
    cursorSec = checkpoint.audioFirst.totalAudioDurationSec;
  }

  const renderJobId = crypto.randomUUID();
  let unifiedRenderResult: Awaited<ReturnType<typeof executeUnifiedRenderJob>>;
  try {
    unifiedRenderResult = await executeUnifiedRenderJob({
      spec: {
        schemaVersion: "6.0",
        renderJobId,
        projectId,
        directorSessionId: initial.directorSessionId,
        dnaVersionId: initial.pinnedDnaVersionId,
        title: checkpoint.title,
        aspectRatio: checkpoint.aspectRatio,
        qualityProfile: "STANDARD_720P",
        targetFps: 24,
        dnaProhibitsPanZoom:
          checkpoint.motionRestrictions.includes("NO_PAN") ||
          checkpoint.motionRestrictions.includes("NO_ZOOM") ||
          checkpoint.motionRestrictions.includes("STATIC_CAMERA") ||
          (pinnedDna?.camera.params.lockedTripodOnly ?? true),
        stockFootageEnabled: false,
        requiresCinematicAnimationOnly: true,
        subtitles: {
          embedSoftSubtitles: pinnedDna?.typography.params.captionPolicy !== "no_captions",
          burnInSubtitles: pinnedDna?.typography.params.captionPolicy === "burned_satori_captions",
          fontSizePx: 40,
        },
        branding: {
          enabled: false,
          watermarkText: "",
          position: "top_right",
          opacity: 0.75,
        },
        exportThumbnail: false,
        audioMixDna: {
          targetIntegratedLufs: pinnedDna?.sound.params.targetIntegratedLufs ?? -14,
          maxTruePeakDbtp: pinnedDna?.sound.params.maxTruePeakDbtp ?? -1,
          bgmDuckUnderDialogueLinear: pinnedDna?.sound.params.bgmDuckLinearUnderVoice ?? 0.25,
          normalizeLoudness: false,
        },
        assets,
        visualTimeline,
        audioTracks,
        dramaticSilences: [],
      },
    });
  } catch (err) {
    const errMsg = `Unified render failed: ${err instanceof Error ? err.message : String(err)}`;
    await db.update(projects).set({ status: "failed", error: errMsg }).where(eq(projects.id, projectId));
    await updateLifecycleState(lifecycleId, "FAILED", errMsg, { lastError: errMsg });
    return getCanonicalLifecycleById(lifecycleId);
  }

  const isMockExecution =
    Boolean(options.providerOverride?.name.startsWith("mock")) ||
    initial.providerProfileId.startsWith("mock") ||
    checkpoint.shots.some(
      (s) =>
        Boolean(s.videoClipStorageKey) &&
        inspectMockArtifactProvenance(resolveKey(s.videoClipStorageKey!)).isMock,
    );
  const canonicalFinalKey = isMockExecution
    ? `projects/${projectId}/MOCK_final.mp4`
    : `projects/${projectId}/final.mp4`;
  await saveFile(canonicalFinalKey, fs.readFileSync(resolveKey(unifiedRenderResult.outputVideoKey)));
  if (isMockExecution) {
    stampMp4FileWithMockMetadata(resolveKey(canonicalFinalKey));
    await saveFile(
      `${canonicalFinalKey}.mock.json`,
      Buffer.from(
        JSON.stringify(
          {
            artifactClassification: "MOCK",
            isMock: true,
            artisticQualityClaimable: false,
            lifecycleId,
            projectId,
            note: "Offline deterministic MOCK verification output. Artistic quality MUST NOT be claimed.",
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf8",
      ),
    );
  }
  const canonicalSrtKey = unifiedRenderResult.outputSrtKey
    ? await saveFile(
        `projects/${projectId}/captions.srt`,
        fs.readFileSync(resolveKey(unifiedRenderResult.outputSrtKey)),
      )
    : null;

  // Test fault-injection hook for Acceptance Test #8 (simulating missing/deleted final MP4 before completion)
  if (options.simulateMissingFinalMp4BeforeQc) {
    const absFinal = resolveKey(canonicalFinalKey);
    if (fs.existsSync(absFinal)) fs.unlinkSync(absFinal);
  }

  // HARD ARTIFACT INTEGRITY CHECK BEFORE QC & COMPLETION (Acceptance Test #8)
  const finalMp4Integrity = await verifyProductionMp4Integrity(canonicalFinalKey);
  if (!finalMp4Integrity.valid) {
    const errMsg = `Final production MP4 validation failed: ${finalMp4Integrity.reason}`;
    await db
      .update(projects)
      .set({ status: "failed", finalVideoPath: null, error: errMsg })
      .where(eq(projects.id, projectId));
    await updateLifecycleState(lifecycleId, "FAILED", errMsg, {
      renderJobId,
      finalVideoStorageKey: null,
      lastError: errMsg,
    });
    return getCanonicalLifecycleById(lifecycleId);
  }

  if (checkpoint.audioFirst) {
    const lockedNarrationVerification = await verifyLockedNarrationInRenderedOutput({
      narrationStorageKey: checkpoint.audioFirst.narrationStorageKey,
      renderedVideoStorageKey: canonicalFinalKey,
      expectedSourceSha256: checkpoint.audioFirst.lockedAudioSha256,
    });
    if (!lockedNarrationVerification.passed) {
      const errMsg = `Locked narration integrity failed: checksum=${lockedNarrationVerification.sourceSha256Matches}, durationDrift=${lockedNarrationVerification.durationDriftSec}s, similarity=${lockedNarrationVerification.cosineSimilarity}`;
      await db
        .update(projects)
        .set({ status: "failed", finalVideoPath: null, error: errMsg })
        .where(eq(projects.id, projectId));
      await updateLifecycleState(lifecycleId, "QC_REJECTED", errMsg, {
        renderJobId,
        finalVideoStorageKey: null,
        lastError: errMsg,
      });
      return getCanonicalLifecycleById(lifecycleId);
    }
  }

  // Stage 12: MANDATORY HARD QC
  await updateLifecycleState(lifecycleId, "QC_PENDING", "Running mandatory Shot QA, Project QA & 100-pt Genre Fidelity Hard QC", {
    renderJobId,
  });

  // HARD_QC covers every produced shot. Adaptive frame sampling remains bounded inside each
  // shot evaluator; a separate FAST_QA profile may sample fewer shots but can never release.
  const shotsForQa = checkpoint.shots;

  const shotInspections = [];
  for (const s of shotsForQa) {
    const insp = await inspectShotQuality({
      shotId: s.shotId,
      clipStorageKey: s.videoClipStorageKey!,
      expectedAspectRatio: checkpoint.aspectRatio,
      fixedCanvasHex: pinnedDna?.visual.params.fixedCanvasHex ?? null,
      dnaProhibitsPanZoom: pinnedDna?.camera.params.lockedTripodOnly ?? false,
    });
    shotInspections.push(insp);
  }

  const projectInspection = await inspectProjectQuality({
    renderJobId,
    videoStorageKey: canonicalFinalKey,
    srtStorageKey: canonicalSrtKey,
    expectedDurationSec: finalMp4Integrity.durationSec,
    expectedShotIds: shotInspections.map((s) => s.shotId),
    shotInspections,
    allowStaticVisuals: true,
  });

  const visualSemanticReports = [];
  try {
    for (const s of checkpoint.shots) {
      const report = await assessVisualSemanticQuality({
        projectId,
        renderJobId,
        shotId: s.shotId,
        clipStorageKey: s.videoClipStorageKey,
        characterReferenceStorageKeys: checkpoint.qaPolicy.characterReferenceStorageKeys,
        requiredCharacterTags: checkpoint.qaPolicy.requiredCharacterTags,
        requiredPropTags: checkpoint.qaPolicy.requiredPropTags,
        expectedArtStyleDescriptor: checkpoint.qaPolicy.expectedArtStyleDescriptor,
        expectedNarrativeBeat: s.narrationLine,
        expectStaticOrControlledMotion: checkpoint.motionRestrictions.includes("STATIC_CAMERA"),
      });
      visualSemanticReports.push(report);
    }
  } catch (err) {
    const reason = `Mandatory Visual Semantic QA unavailable: ${err instanceof Error ? err.message : String(err)}`;
    await db.update(projects).set({ status: "failed", finalVideoPath: null, error: reason }).where(eq(projects.id, projectId));
    await updateLifecycleState(lifecycleId, "QC_REJECTED", reason, {
      renderJobId,
      finalVideoStorageKey: null,
      lastError: reason,
    });
    return getCanonicalLifecycleById(lifecycleId);
  }

  const outputScriptText = checkpoint.shots.map((s) => s.narrationLine).join("\n");
  const independentValidation = await validateCompletedOutputMp4Independently({
    projectId,
    lifecycleId,
    renderJobId,
    completedVideoStorageKey: canonicalFinalKey,
    srtStorageKey: canonicalSrtKey,
    knownPreviewArtifactKeys: initial.previewArtifactKey ? [initial.previewArtifactKey] : [],
    approvedTimelineDurationSec: Number(cursorSec.toFixed(2)),
    approvedTimelineScenes: visualTimeline.map((vt, idx) => ({
      sceneIndex: idx + 1,
      shotId: checkpoint.shots[idx]?.shotId ?? vt.itemId,
      startSec: vt.timelineStartSec,
      endSec: vt.timelineEndSec,
      expectedNarrationLine: vt.captionText,
      producedClipStorageKey: checkpoint.shots[idx]?.videoClipStorageKey ?? null,
      producedKeyframeStorageKey: checkpoint.shots[idx]?.keyframeStorageKey ?? null,
    })),
    voiceAudioRequired: pinnedDna?.voice.params.voiceEnabled ?? true,
    captionTrackRequired: pinnedDna?.typography.params.captionPolicy !== "no_captions",
  });

  const lockedDnaThreshold = pinnedDna?.quality.params.minDnaAlignmentScore ?? 85;
  const requiredAcceptanceThreshold = resolveRequiredAcceptanceThreshold({
    lockedDnaThreshold,
    checkpointThreshold: checkpoint.qaPolicy.requiredAcceptanceThreshold,
    projectThresholdOverride: options.acceptanceThresholdOverride,
  });
  const fidelityEval = await evaluateCompletedVideoGenreFidelity({
    projectId,
    renderJobId,
    dnaTemplateId: initial.dnaTemplateId,
    pinnedDnaVersionId: initial.pinnedDnaVersionId,
    rubricOverrides: {
      acceptanceThreshold: requiredAcceptanceThreshold,
    },
    completedVideoTitle: checkpoint.title,
    completedVideoStorageKey: canonicalFinalKey,
    expectedDna: {
      primaryGenreSlug: checkpoint.genreSlug,
      fixedCanvasHex: pinnedDna?.visual.params.fixedCanvasHex ?? null,
      dnaProhibitsPanZoom: pinnedDna?.camera.params.lockedTripodOnly ?? false,
    },
    shotInspections,
    projectInspection,
    productionAudit: {
      outputScriptText,
    },
  });

  const releaseGate = await evaluateProductionReleaseReadinessGate({
    projectId,
    lifecycleId,
    renderJobId,
    finalVideoStorageKey: canonicalFinalKey,
    independentValidation,
    shotInspections,
    projectInspection,
    visualSemanticReports,
    genreFidelityEvaluation: fidelityEval,
    outputScriptText,
    lockedScriptSha256: initial.isScriptLocked ? initial.lockedScriptSha256 : null,
    requireLiveProviderForApproval: true,
    allowMockForOfflineVerification: true,
  });

  const completionAllowed = mayMarkCanonicalProductionCompleted({
    releaseApproved: releaseGate.releaseApproved,
    isMockExecution,
    fidelityVerdict: fidelityEval.finalVerdict,
    numericThresholdPassed: fidelityEval.numericThresholdPassed,
    hardRejectionCount: fidelityEval.hardRejections.length,
  });

  if (!completionAllowed) {
    const reason = `Hard QC / Release Gate blocked (verdict=${fidelityEval.finalVerdict}, gate=${releaseGate.gateVerdict}, score=${fidelityEval.totalNumericScore}/100, reasons=${releaseGate.blockingReasons.join(" | ") || "none"})`;
    await db
      .update(projects)
      .set({ status: "failed", finalVideoPath: null, error: reason })
      .where(eq(projects.id, projectId));
    await updateLifecycleState(lifecycleId, "QC_REJECTED", reason, {
      renderJobId,
      qaEvaluationId: fidelityEval.evaluationId,
      finalVideoStorageKey: null,
      lastError: reason,
    });
    return getCanonicalLifecycleById(lifecycleId);
  }

  // Stage 13: FINAL EXPORT & ATOMIC COMPLETION
  // Re-verify MP4 exists on disk AND zero pending scenes exist before marking 'done' / 'COMPLETED'!
  const recheckMp4 = await verifyProductionMp4Integrity(canonicalFinalKey);
  if (!recheckMp4.valid) {
    const errMsg = `Final export check failed: ${recheckMp4.reason}`;
    await db.update(projects).set({ status: "failed", finalVideoPath: null, error: errMsg }).where(eq(projects.id, projectId));
    await updateLifecycleState(lifecycleId, "FAILED", errMsg, { lastError: errMsg });
    return getCanonicalLifecycleById(lifecycleId);
  }

  await db
    .update(projects)
    .set({
      status: "done",
      finalVideoPath: canonicalFinalKey,
      captionsPath: canonicalSrtKey,
      error: null,
    })
    .where(eq(projects.id, projectId));

  await updateLifecycleState(
    lifecycleId,
    "COMPLETED",
    `Canonical production completed (${fidelityEval.totalNumericScore}/100 Hard QC PASS, ${checkpoint.shots.length} shots)`,
    {
      renderJobId,
      qaEvaluationId: fidelityEval.evaluationId,
      finalVideoStorageKey: canonicalFinalKey,
      lastError: null,
    },
  );

  return getCanonicalLifecycleById(lifecycleId);
}

/**
 * Worker Startup / Crash Restart Recovery:
 * Scans PostgreSQL for any interrupted or queued `generation_jobs` and `canonical_production_lifecycles`
 * and resumes them cleanly from their persisted checkpoints without duplicate submissions.
 */
export async function recoverOutstandingProductionJobs(opts?: {
  enqueueToPgBoss?: boolean;
  executeDirectly?: boolean;
  providerOverride?: ExtendedGenerationProvider;
}): Promise<{
  recoveredGenerationJobIds: string[];
  recoveredLifecycleIds: string[];
}> {
  const outstandingGenRows = await db
    .select()
    .from(generationJobs)
    .where(inArray(generationJobs.status, ["QUEUED", "SUBMITTING", "POLLING", "FAILED_RETRYABLE"]));

  const outstandingLifecycleRows = await db
    .select()
    .from(canonicalProductionLifecycles)
    .where(
      inArray(canonicalProductionLifecycles.productionState, [
        "QUEUED",
        "GENERATING_KEYFRAMES",
        "GENERATING_VIDEOS",
        "VALIDATING_ARTIFACTS",
        "RENDERING",
        "QC_PENDING",
      ]),
    );

  const lifecycleOwnedJobIds = new Set(
    outstandingLifecycleRows.flatMap((l) => [...l.keyframeJobIds, ...l.videoJobIds]),
  );

  const standaloneGenIds = outstandingGenRows
    .map((g) => g.id)
    .filter((id) => !lifecycleOwnedJobIds.has(id));
  const lifecycleIds = outstandingLifecycleRows.map((l) => l.id);

  if (opts?.executeDirectly) {
    // Runs the work itself, one production at a time (Muse takes one task at a time).
    for (const jobId of standaloneGenIds) {
      await executeOrResumeGenerationJob({ jobId, providerOverride: opts.providerOverride });
    }
    for (const lcId of lifecycleIds) {
      await advanceCanonicalProductionLifecycle(lcId, { providerOverride: opts.providerOverride });
    }
  } else if (opts?.enqueueToPgBoss !== false) {
    await enqueueGenerationExecuteMany(standaloneGenIds);
    await enqueueCanonicalLifecycleMany(lifecycleIds);
  }

  return {
    recoveredGenerationJobIds: standaloneGenIds,
    recoveredLifecycleIds: lifecycleIds,
  };
}
