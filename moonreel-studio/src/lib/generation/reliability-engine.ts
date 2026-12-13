import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { desc, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { generationJobs, generationPackets } from "@/db/schema-generation";
import { resolveGenerationProvider, type ExtendedGenerationProvider } from "@/lib/providers";
import { ComfyUiError } from "@/lib/providers/comfyui-adapter";
import { MuseRefusedError } from "@/lib/providers/muse2api";
import { isRegionBlock } from "@/lib/scene-errors";
import { enqueueGenerationExecute } from "@/lib/queue";
import { resolveKey, saveFile, toDataUrl } from "@/lib/storage";
import { getBuiltinProviderProfile } from "./capability-registry";
import {
  generationJobRecordSchema,
  quotaRoutingPolicySchema,
  type CompiledGenerationPacket,
  type GenerationJobRecord,
  type ProviderErrorCategory,
  type QuotaRoutingPolicy,
} from "./schema";

/**
 * GENERATION RELIABILITY ENGINE
 *
 * Implements:
 * 1. Idempotent job submission (SHA-256 idempotencyKey + PostgreSQL UNIQUE index).
 * 2. Persistent provider task identifiers (checkpointed BEFORE polling so crashed/timed-out workers resume without duplicate billing).
 * 3. Retry classification (Transient vs Quota-Exhausted vs Terminal Refusal/400/Allowlist).
 * 4. Timeout handling & Exponential backoff.
 * 5. Quota-aware scheduling (pauses as PAUSED_QUOTA retaining state; routes to fallback ONLY when explicitly authorized & never to paid providers).
 * 6. Safe cancellation, Resume from checkpoints, Per-shot regeneration, and FFprobe/sharp Artifact Validation.
 */

export function computeGenerationIdempotencyKey(params: {
  packetId: string;
  packetVersion: number;
  providerProfileId: string;
  packetKind: "KEYFRAME" | "VIDEO";
  regenerationSeq?: number;
}): string {
  const canonical = [
    params.packetId,
    `v${params.packetVersion}`,
    params.providerProfileId,
    params.packetKind,
    `regen:${params.regenerationSeq ?? 0}`,
  ].join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function computeExponentialBackoffMs(
  attemptNumber: number,
  baseDelayMs = 1_000,
  maxDelayMs = 30_000,
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attemptNumber - 1));
  return Math.round(exp);
}

export interface ClassifiedProviderError {
  category: ProviderErrorCategory;
  retryable: boolean;
  pausesOnQuota: boolean;
  message: string;
}

export function classifyProviderError(err: unknown): ClassifiedProviderError {
  const msg = err instanceof Error ? err.message : String(err);

  if (err instanceof ComfyUiError) {
    if (err.code === "UNAPPROVED_CUSTOM_NODE") {
      return { category: "UNAPPROVED_COMFY_NODE", retryable: false, pausesOnQuota: false, message: msg };
    }
    if (err.code === "MISSING_MODEL_OR_NODE") {
      return { category: "MISSING_MODEL_OR_NODE", retryable: false, pausesOnQuota: false, message: msg };
    }
    if (err.code === "GPU_OOM") {
      return { category: "GPU_OOM", retryable: false, pausesOnQuota: true, message: msg };
    }
    if (err.code === "NETWORK_UNREACHABLE") {
      return { category: "NETWORK_UNREACHABLE", retryable: true, pausesOnQuota: false, message: msg };
    }
    if (err.code === "TIMEOUT") {
      return { category: "TIMEOUT", retryable: true, pausesOnQuota: false, message: msg };
    }
    if (err.code === "WORKFLOW_INVALID" || err.code === "ENDPOINT_INVALID") {
      return { category: "INVALID_PROMPT_400", retryable: false, pausesOnQuota: false, message: msg };
    }
  }

  if (isRegionBlock(msg)) {
    return { category: "REGION_BLOCKED_403", retryable: false, pausesOnQuota: true, message: msg };
  }
  if (err instanceof MuseRefusedError || /仅返回文本|declined to generate media/i.test(msg)) {
    return { category: "REFUSAL_TEXT_ONLY", retryable: false, pausesOnQuota: false, message: msg };
  }
  if (
    /\b402\b|insufficient_quota|quota[ _-]?exceeded|100%\s*used|额度已用完|weekly limit/i.test(
      msg,
    )
  ) {
    return { category: "QUOTA_EXHAUSTED", retryable: false, pausesOnQuota: true, message: msg };
  }
  if (/\b429\b|rate_limit_error|too many requests/i.test(msg)) {
    return { category: "RATE_LIMIT_429", retryable: true, pausesOnQuota: false, message: msg };
  }
  if (/timed out|timeout|AbortError|ETIMEDOUT/i.test(msg)) {
    return { category: "TIMEOUT", retryable: true, pausesOnQuota: false, message: msg };
  }
  if (/artifact validation failed/i.test(msg)) {
    return { category: "ARTIFACT_VALIDATION_FAILED", retryable: false, pausesOnQuota: false, message: msg };
  }
  if (/\b400\b|invalid_prompt|blocked by MoonReel/i.test(msg)) {
    return { category: "INVALID_PROMPT_400", retryable: false, pausesOnQuota: false, message: msg };
  }
  if (/ECONNREFUSED|ENOTFOUND|fetch failed/i.test(msg)) {
    return { category: "NETWORK_UNREACHABLE", retryable: true, pausesOnQuota: false, message: msg };
  }
  return { category: "UPSTREAM_5XX", retryable: true, pausesOnQuota: false, message: msg };
}

/**
 * Validates generated image/video buffers using magic bytes, `sharp` metadata (for PNG/JPEG/WEBP),
 * and `ffprobe` stream inspection (for MP4) against the packet's expected output contract.
 */
export async function validateGeneratedArtifact(
  media: { data: Buffer; ext: string },
  packet: CompiledGenerationPacket,
): Promise<NonNullable<GenerationJobRecord["artifactValidation"]>> {
  const issues: string[] = [];
  const buf = media.data;

  if (!buf || buf.byteLength < 32) {
    return {
      passed: false,
      byteLength: buf?.byteLength ?? 0,
      detectedMime: "application/octet-stream",
      width: null,
      height: null,
      durationSec: null,
      issues: ["Artifact buffer is empty or truncated (< 32 bytes)"],
    };
  }

  const isPng =
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP";
  const isMp4 = buf.subarray(4, 8).toString("ascii") === "ftyp";

  if (packet.packetKind === "KEYFRAME") {
    if (!isPng && !isJpeg && !isWebp) {
      return {
        passed: false,
        byteLength: buf.byteLength,
        detectedMime: "unknown",
        width: null,
        height: null,
        durationSec: null,
        issues: ["Keyframe magic bytes do not match PNG, JPEG, or WEBP"],
      };
    }

    const meta = await sharp(buf).metadata();
    const width = meta.width ?? null;
    const height = meta.height ?? null;

    if (packet.validationRequirements.verifyExactAspectRatio && width && height) {
      const actualRatio = width / height;
      const expectedRatio = packet.expectedOutput.expectedWidth / packet.expectedOutput.expectedHeight;
      if (Math.abs(actualRatio - expectedRatio) > 0.04) {
        issues.push(
          `Aspect ratio mismatch: got ${width}x${height} (${actualRatio.toFixed(2)}), expected ${packet.expectedOutput.expectedWidth}x${packet.expectedOutput.expectedHeight} (${expectedRatio.toFixed(2)})`,
        );
      }
    }

    return {
      passed: issues.length === 0,
      byteLength: buf.byteLength,
      detectedMime: isPng ? "image/png" : isWebp ? "image/webp" : "image/jpeg",
      width,
      height,
      durationSec: null,
      issues,
    };
  }

  // VIDEO packet validation (MP4 or animated WEBP from ComfyUI)
  if (!isMp4 && !isWebp) {
    return {
      passed: false,
      byteLength: buf.byteLength,
      detectedMime: "unknown",
      width: null,
      height: null,
      durationSec: null,
      issues: ["Video magic bytes do not match ISO-BMFF MP4 (ftyp) or Animated WEBP"],
    };
  }

  if (isWebp) {
    const meta = await sharp(buf, { animated: true }).metadata();
    return {
      passed: Boolean(meta.width && meta.height),
      byteLength: buf.byteLength,
      detectedMime: "image/webp",
      width: meta.width ?? null,
      height: meta.height ?? null,
      durationSec: null,
      issues: meta.width && meta.height ? [] : ["Animated WEBP missing dimensions"],
    };
  }

  const tmpMp4 = path.join(os.tmpdir(), `moonreel-validate-${crypto.randomUUID()}.mp4`);
  try {
    fs.writeFileSync(tmpMp4, buf);
    const probeJson = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,duration:format=duration",
        "-of",
        "json",
        tmpMp4,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    const parsed = JSON.parse(probeJson) as {
      streams?: { width?: number; height?: number; duration?: string }[];
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const width = stream?.width ?? null;
    const height = stream?.height ?? null;
    const durRaw = stream?.duration ?? parsed.format?.duration;
    const durationSec = durRaw ? Number(durRaw) : null;

    if (!width || !height) {
      issues.push("ffprobe detected no valid video stream dimensions");
    } else if (packet.validationRequirements.verifyExactAspectRatio) {
      const actualRatio = width / height;
      const expectedRatio = packet.expectedOutput.expectedWidth / packet.expectedOutput.expectedHeight;
      if (Math.abs(actualRatio - expectedRatio) > 0.05) {
        issues.push(`Video aspect ratio mismatch: ${width}x${height}`);
      }
    }

    return {
      passed: issues.length === 0,
      byteLength: buf.byteLength,
      detectedMime: "video/mp4",
      width,
      height,
      durationSec,
      issues,
    };
  } catch (err) {
    return {
      passed: false,
      byteLength: buf.byteLength,
      detectedMime: "video/mp4",
      width: null,
      height: null,
      durationSec: null,
      issues: [`ffprobe validation failed: ${err instanceof Error ? err.message : String(err)}`],
    };
  } finally {
    if (fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
  }
}

export interface SubmitGenerationJobParams {
  packetId: string;
  regenerationSeq?: number;
  parentJobId?: string | null;
  maxAttempts?: number;
  routingPolicy?: Partial<QuotaRoutingPolicy>;
  executeImmediately?: boolean;
  enqueueToWorker?: boolean;
  providerOverride?: ExtendedGenerationProvider;
  fallbackProviderOverride?: ExtendedGenerationProvider;
  explicitUserApprovedProviderSwitch?: boolean;
  backoffBaseMs?: number;
}

/**
 * Idempotent Job Submission:
 * If a job with the exact `(packetId, packetVersion, providerProfileId, packetKind, regenerationSeq)`
 * already exists, returns the existing job record with `deduplicated: true` without dispatching a duplicate request!
 */
export async function submitIdempotentGenerationJob(
  params: SubmitGenerationJobParams,
): Promise<{ job: GenerationJobRecord; deduplicated: boolean }> {
  const [packetRow] = await db
    .select()
    .from(generationPackets)
    .where(eq(generationPackets.id, params.packetId))
    .limit(1);
  if (!packetRow) {
    throw new Error(`Cannot submit job: generation packet ${params.packetId} not found`);
  }

  const packet = packetRow.packetPayload;
  const regenSeq = params.regenerationSeq ?? 0;
  const idempotencyKey = computeGenerationIdempotencyKey({
    packetId: packet.packetId,
    packetVersion: packetRow.versionNumber,
    providerProfileId: packet.providerProfileId,
    packetKind: packet.packetKind,
    regenerationSeq: regenSeq,
  });

  const [existing] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.idempotencyKey, idempotencyKey))
    .limit(1);
  if (existing) {
    return { job: existing.jobPayload, deduplicated: true };
  }

  const routingPolicy = quotaRoutingPolicySchema.parse(params.routingPolicy ?? {});
  const nowIso = new Date().toISOString();
  const jobId = crypto.randomUUID();

  const initialRecord: GenerationJobRecord = generationJobRecordSchema.parse({
    schemaVersion: "5.0",
    jobId,
    idempotencyKey,
    packetId: packet.packetId,
    packetVersion: packetRow.versionNumber,
    directorSessionId: packet.directorSessionId,
    shotId: packet.shotId,
    packetKind: packet.packetKind,
    providerProfileId: packet.providerProfileId,
    providerId: packet.providerId,
    regenerationSeq: regenSeq,
    parentJobId: params.parentJobId ?? null,
    status: "QUEUED",
    providerTaskId: null,
    checkpointStage: "CREATED",
    attemptCount: 0,
    maxAttempts: params.maxAttempts ?? 3,
    nextRetryAt: null,
    outputArtifactKey: null,
    artifactValidation: null,
    lastErrorCategory: null,
    lastErrorMessage: null,
    routedFromProviderId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(generationJobs).values({
    id: jobId,
    idempotencyKey,
    packetId: packet.packetId,
    packetVersion: packetRow.versionNumber,
    directorSessionId: packet.directorSessionId,
    shotId: packet.shotId,
    packetKind: packet.packetKind,
    providerProfileId: packet.providerProfileId,
    providerId: packet.providerId,
    regenerationSeq: regenSeq,
    parentJobId: params.parentJobId ?? null,
    status: "QUEUED",
    checkpointStage: "CREATED",
    attemptCount: 0,
    maxAttempts: initialRecord.maxAttempts,
    routingPolicy,
    jobPayload: initialRecord,
  });

  if (params.executeImmediately) {
    const executed = await executeOrResumeGenerationJob({
      jobId,
      providerOverride: params.providerOverride,
      fallbackProviderOverride: params.fallbackProviderOverride,
      explicitUserApprovedProviderSwitch: params.explicitUserApprovedProviderSwitch,
      backoffBaseMs: params.backoffBaseMs,
    });
    return { job: executed, deduplicated: false };
  }

  if (params.enqueueToWorker) {
    await enqueueGenerationExecute(jobId);
  }

  return { job: initialRecord, deduplicated: false };
}

async function persistJobState(
  jobId: string,
  patch: Partial<GenerationJobRecord>,
  attemptEntry?: {
    attempt: number;
    startedAt: string;
    finishedAt: string;
    providerId: string;
    providerTaskId: string | null;
    outcome: "COMPLETED" | "RETRYABLE_ERROR" | "QUOTA_PAUSED" | "TERMINAL_ERROR" | "CANCELLED";
    errorCategory: string | null;
    errorMessage: string | null;
    backoffDelayMs: number;
  },
): Promise<GenerationJobRecord> {
  const [row] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.id, jobId))
    .limit(1);
  if (!row) throw new Error(`Job ${jobId} not found`);

  const nowIso = new Date().toISOString();
  const updated = generationJobRecordSchema.parse({
    ...row.jobPayload,
    ...patch,
    updatedAt: nowIso,
  });
  const nextAttempts = attemptEntry
    ? [...row.attemptHistory, attemptEntry]
    : row.attemptHistory;

  await db
    .update(generationJobs)
    .set({
      status: updated.status,
      providerProfileId: updated.providerProfileId,
      providerId: updated.providerId,
      providerTaskId: updated.providerTaskId,
      checkpointStage: updated.checkpointStage,
      attemptCount: updated.attemptCount,
      nextRetryAt: updated.nextRetryAt ? new Date(updated.nextRetryAt) : null,
      outputArtifactKey: updated.outputArtifactKey,
      jobPayload: updated,
      attemptHistory: nextAttempts,
      lastErrorCategory: updated.lastErrorCategory,
      lastErrorMessage: updated.lastErrorMessage,
      routedFromProviderId: updated.routedFromProviderId,
      updatedAt: new Date(nowIso),
    })
    .where(eq(generationJobs.id, jobId));

  return updated;
}

/**
 * Executes a queued job OR resumes an interrupted job from its persisted `providerTaskId` checkpoint!
 * - If `providerTaskId` is already stored (`SUBMITTED_TASK_ID` / `POLLING_IN_PROGRESS`), polls the existing
 *   provider task instead of submitting a duplicate task.
 * - Handles transient retries with exponential backoff.
 * - Pauses cleanly as `PAUSED_QUOTA` on quota exhaustion, retaining full production state, and ONLY fails over
 *   if `routingPolicy.allowAuthorizedFallback === true` with a non-paid authorized provider!
 */
export async function executeOrResumeGenerationJob(params: {
  jobId: string;
  providerOverride?: ExtendedGenerationProvider;
  fallbackProviderOverride?: ExtendedGenerationProvider;
  explicitUserApprovedProviderSwitch?: boolean;
  backoffBaseMs?: number;
  stopAfterTaskSubmissionCheckpoint?: boolean;
}): Promise<GenerationJobRecord> {
  const [jobRow] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.id, params.jobId))
    .limit(1);
  if (!jobRow) throw new Error(`Generation job ${params.jobId} not found`);

  if (jobRow.status === "COMPLETED" || jobRow.status === "CANCELLED") {
    return jobRow.jobPayload;
  }

  const [packetRow] = await db
    .select()
    .from(generationPackets)
    .where(eq(generationPackets.id, jobRow.packetId))
    .limit(1);
  if (!packetRow) throw new Error(`Packet ${jobRow.packetId} missing for job ${params.jobId}`);

  const packet = packetRow.packetPayload;
  const routingPolicy = jobRow.routingPolicy;
  const backoffBaseMs = params.backoffBaseMs ?? 50;

  let activeProviderId = jobRow.providerId;
  let activeProfileId = jobRow.providerProfileId;
  let routedFrom: string | null = jobRow.routedFromProviderId ?? null;
  let currentTaskId: string | null = jobRow.providerTaskId ?? null;
  let attempt = jobRow.attemptCount;

  const getActiveProviderInstance = (provId: string, isFallback: boolean) => {
    if (isFallback && params.fallbackProviderOverride) return params.fallbackProviderOverride;
    if (!isFallback && params.providerOverride) return params.providerOverride;
    return resolveGenerationProvider(provId, {
      explicitUserApprovedProviderSwitch:
        params.explicitUserApprovedProviderSwitch || isFallback || provId === "muse2api",
    });
  };

  const resolveReferenceForProvider = async (provId: string, keyOrUrl?: string) => {
    if (!keyOrUrl) return undefined;
    if (keyOrUrl.startsWith("data:") || keyOrUrl.startsWith("http://") || keyOrUrl.startsWith("https://")) {
      return keyOrUrl;
    }
    if (provId === "muse2api" && fs.existsSync(resolveKey(keyOrUrl))) {
      return toDataUrl(keyOrUrl);
    }
    return keyOrUrl;
  };

  let isUsingFallback = false;

  while (attempt < jobRow.maxAttempts) {
    attempt += 1;
    const startedAt = new Date().toISOString();
    const provider = getActiveProviderInstance(activeProviderId, isUsingFallback);

    try {
      let media: { data: Buffer; ext: string; isMock?: boolean; artifactClassification?: string; artisticQualityClaimable?: boolean } | undefined;

      // CHECKPOINT RESUME PATH: If providerTaskId already exists, poll first without re-submitting!
      if (
        currentTaskId &&
        (packet.packetKind === "KEYFRAME" ? provider.pollImageTask : provider.pollVideoTask)
      ) {
        await persistJobState(params.jobId, {
          status: "POLLING",
          checkpointStage: "POLLING_IN_PROGRESS",
          attemptCount: attempt,
        });

        for (let pollIdx = 0; pollIdx < 20; pollIdx++) {
          const pollFn =
            packet.packetKind === "KEYFRAME"
              ? provider.pollImageTask!.bind(provider)
              : provider.pollVideoTask!.bind(provider);
          const res = await pollFn(currentTaskId);
          if (res.status === "completed" && res.media) {
            media = res.media;
            break;
          }
          if (res.status === "cancelled") {
            return persistJobState(
              params.jobId,
              {
                status: "CANCELLED",
                attemptCount: attempt,
                lastErrorCategory: "CANCELLED_BY_USER",
                lastErrorMessage: "Provider reported task cancelled",
              },
              {
                attempt,
                startedAt,
                finishedAt: new Date().toISOString(),
                providerId: activeProviderId,
                providerTaskId: currentTaskId,
                outcome: "CANCELLED",
                errorCategory: "CANCELLED_BY_USER",
                errorMessage: "Cancelled",
                backoffDelayMs: 0,
              },
            );
          }
          if (res.status === "failed") {
            throw new Error(res.error ?? "Provider task failed during polling");
          }
          await sleep(15);
        }
      } else {
        // FRESH SUBMISSION PATH: Persist SUBMITTED_TASK_ID checkpoint immediately before polling!
        await persistJobState(params.jobId, {
          status: "SUBMITTING",
          attemptCount: attempt,
          providerId: activeProviderId,
          providerProfileId: activeProfileId,
          routedFromProviderId: routedFrom,
        });

        if (packet.packetKind === "KEYFRAME" && provider.submitImageTask) {
          const sub = await provider.submitImageTask({
            prompt: packet.normalizedPrompt,
            negativePrompt: packet.negativeConstraints.compiledNegativeString,
            aspectRatio: packet.format.aspectRatio,
            referenceImage: await resolveReferenceForProvider(activeProviderId, packet.referenceAssets.attachedKeys[0]),
            width: packet.format.targetWidth,
            height: packet.format.targetHeight,
            idempotencyKey: jobRow.idempotencyKey,
          });
          currentTaskId = sub.providerTaskId;
          const checkpointed = await persistJobState(params.jobId, {
            status: "POLLING",
            providerTaskId: currentTaskId,
            checkpointStage: "SUBMITTED_TASK_ID",
          });
          if (params.stopAfterTaskSubmissionCheckpoint) {
            return checkpointed;
          }
          if (sub.immediateMedia) {
            media = sub.immediateMedia;
          } else if (provider.pollImageTask) {
            for (let pollIdx = 0; pollIdx < 20; pollIdx++) {
              const polled = await provider.pollImageTask(currentTaskId);
              if (polled.status === "completed" && polled.media) {
                media = polled.media;
                break;
              }
              if (polled.status === "failed") throw new Error(polled.error ?? "Poll image failed");
              await sleep(15);
            }
          }
        } else if (packet.packetKind === "VIDEO" && provider.submitVideoTask) {
          const videoAspect =
            packet.format.aspectRatio === "1:1" ? "16:9" : packet.format.aspectRatio;
          const sub = await provider.submitVideoTask({
            prompt: packet.normalizedPrompt,
            negativePrompt: packet.negativeConstraints.compiledNegativeString,
            aspectRatio: videoAspect,
            durationSeconds: packet.format.durationSec,
            firstFrame: await resolveReferenceForProvider(activeProviderId, packet.referenceAssets.attachedKeys[0]),
            width: packet.format.targetWidth,
            height: packet.format.targetHeight,
            idempotencyKey: jobRow.idempotencyKey,
          });
          currentTaskId = sub.providerTaskId;
          const checkpointed = await persistJobState(params.jobId, {
            status: "POLLING",
            providerTaskId: currentTaskId,
            checkpointStage: "SUBMITTED_TASK_ID",
          });
          if (params.stopAfterTaskSubmissionCheckpoint) {
            return checkpointed;
          }
          if (sub.immediateMedia) {
            media = sub.immediateMedia;
          } else if (provider.pollVideoTask) {
            for (let pollIdx = 0; pollIdx < 20; pollIdx++) {
              const polled = await provider.pollVideoTask(currentTaskId);
              if (polled.status === "completed" && polled.media) {
                media = polled.media;
                break;
              }
              if (polled.status === "failed") throw new Error(polled.error ?? "Poll video failed");
              await sleep(15);
            }
          }
        } else if (packet.packetKind === "KEYFRAME") {
          media = await provider.generateImage({
            prompt: packet.normalizedPrompt,
            aspectRatio: packet.format.aspectRatio,
            referenceImage: await resolveReferenceForProvider(activeProviderId, packet.referenceAssets.attachedKeys[0]),
          });
        } else {
          const videoAspect =
            packet.format.aspectRatio === "1:1" ? "16:9" : packet.format.aspectRatio;
          media = await provider.generateVideo({
            prompt: packet.normalizedPrompt,
            aspectRatio: videoAspect,
            durationSeconds: packet.format.durationSec,
            firstFrame: await resolveReferenceForProvider(activeProviderId, packet.referenceAssets.attachedKeys[0]),
          });
        }
      }

      if (!media) {
        throw new Error("Timed out waiting for media completion during poll loop");
      }

      const validation = await validateGeneratedArtifact(media, packet);
      if (!validation.passed) {
        throw new Error(`Artifact validation failed: ${validation.issues.join("; ")}`);
      }

      const isMockArtifact = Boolean(media.isMock || provider.name.startsWith("mock"));
      const mockPrefix = isMockArtifact ? "MOCK_" : "";
      const effectiveExecutedProviderId = isMockArtifact ? provider.name : activeProviderId;
      const effectiveExecutedProfileId = isMockArtifact
        ? (provider.profileId ?? activeProfileId)
        : activeProfileId;
      const storageKey = `generations/${packet.shotId}/${mockPrefix}${packet.packetKind.toLowerCase()}_v${packet.versionNumber}_r${jobRow.regenerationSeq}${media.ext}`;
      await saveFile(storageKey, media.data);
      if (isMockArtifact) {
        await saveFile(
          `${storageKey}.mock.json`,
          Buffer.from(
            JSON.stringify(
              {
                artifactClassification: "MOCK",
                isMock: true,
                artisticQualityClaimable: false,
                providerId: effectiveExecutedProviderId,
                providerProfileId: effectiveExecutedProfileId,
                shotId: packet.shotId,
                packetKind: packet.packetKind,
                createdAt: new Date().toISOString(),
              },
              null,
              2,
            ),
            "utf8",
          ),
        );
      }

      return persistJobState(
        params.jobId,
        {
          status: "COMPLETED",
          providerId: effectiveExecutedProviderId,
          providerProfileId: effectiveExecutedProfileId,
          providerTaskId: currentTaskId,
          checkpointStage: "VALIDATED_ARTIFACT",
          attemptCount: attempt,
          outputArtifactKey: storageKey,
          artifactValidation: validation,
          lastErrorCategory: null,
          lastErrorMessage: null,
          nextRetryAt: null,
          routedFromProviderId: routedFrom,
        },
        {
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          providerId: activeProviderId,
          providerTaskId: currentTaskId,
          outcome: "COMPLETED",
          errorCategory: null,
          errorMessage: null,
          backoffDelayMs: 0,
        },
      );
    } catch (err) {
      const classified = classifyProviderError(err);

      // QUOTA EXHAUSTION POLICY:
      // 1. If authorized non-paid fallback is explicitly configured, route once.
      // 2. Otherwise pause job as PAUSED_QUOTA and retain production state (never bypass limits or auto-bill paid API).
      if (classified.pausesOnQuota) {
        if (
          !isUsingFallback &&
          routingPolicy.allowAuthorizedFallback &&
          routingPolicy.authorizedFallbackProfileId
        ) {
          const fallbackProfile = getBuiltinProviderProfile(
            routingPolicy.authorizedFallbackProfileId,
          );
          if (!fallbackProfile.isPaidExternalApi && fallbackProfile.isCallable) {
            routedFrom = activeProviderId;
            activeProviderId = fallbackProfile.providerId;
            activeProfileId = fallbackProfile.profileId;
            currentTaskId = null;
            isUsingFallback = true;
            continue;
          }
        }

        return persistJobState(
          params.jobId,
          {
            status: "PAUSED_QUOTA",
            attemptCount: attempt,
            lastErrorCategory: classified.category,
            lastErrorMessage: classified.message,
            nextRetryAt: null,
          },
          {
            attempt,
            startedAt,
            finishedAt: new Date().toISOString(),
            providerId: activeProviderId,
            providerTaskId: currentTaskId,
            outcome: "QUOTA_PAUSED",
            errorCategory: classified.category,
            errorMessage: classified.message,
            backoffDelayMs: 0,
          },
        );
      }

      if (!classified.retryable || attempt >= jobRow.maxAttempts) {
        return persistJobState(
          params.jobId,
          {
            status: "FAILED_TERMINAL",
            attemptCount: attempt,
            lastErrorCategory: classified.category,
            lastErrorMessage: classified.message,
            nextRetryAt: null,
          },
          {
            attempt,
            startedAt,
            finishedAt: new Date().toISOString(),
            providerId: activeProviderId,
            providerTaskId: currentTaskId,
            outcome: "TERMINAL_ERROR",
            errorCategory: classified.category,
            errorMessage: classified.message,
            backoffDelayMs: 0,
          },
        );
      }

      const delayMs = computeExponentialBackoffMs(attempt, backoffBaseMs, 10_000);
      const nextRetryIso = new Date(Date.now() + delayMs).toISOString();
      await persistJobState(
        params.jobId,
        {
          status: "FAILED_RETRYABLE",
          attemptCount: attempt,
          lastErrorCategory: classified.category,
          lastErrorMessage: classified.message,
          nextRetryAt: nextRetryIso,
        },
        {
          attempt,
          startedAt,
          finishedAt: new Date().toISOString(),
          providerId: activeProviderId,
          providerTaskId: currentTaskId,
          outcome: "RETRYABLE_ERROR",
          errorCategory: classified.category,
          errorMessage: classified.message,
          backoffDelayMs: delayMs,
        },
      );
      await sleep(delayMs);
    }
  }

  const [finalRow] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.id, params.jobId))
    .limit(1);
  return finalRow!.jobPayload;
}

export async function cancelGenerationJobSafely(params: {
  jobId: string;
  providerOverride?: ExtendedGenerationProvider;
}): Promise<{ job: GenerationJobRecord; remoteCancelled: boolean; mechanism: string }> {
  const [row] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.id, params.jobId))
    .limit(1);
  if (!row) throw new Error(`Job ${params.jobId} not found`);

  let remoteCancelled = false;
  let mechanism = "moonreel_ledger_cancel_gate";

  if (row.providerTaskId) {
    try {
      const provider =
        params.providerOverride ??
        resolveGenerationProvider(row.providerId, {
          explicitUserApprovedProviderSwitch: true,
        });
      if (provider.cancelTask) {
        const res = await provider.cancelTask(row.providerTaskId);
        remoteCancelled = res.cancelled;
        mechanism = res.mechanism;
      }
    } catch {
      mechanism = "moonreel_ledger_cancel_gate_fallback";
    }
  }

  const job = await persistJobState(params.jobId, {
    status: "CANCELLED",
    lastErrorCategory: "CANCELLED_BY_USER",
    lastErrorMessage: `Cancelled safely (${mechanism})`,
    nextRetryAt: null,
  });

  return { job, remoteCancelled, mechanism };
}

/**
 * Per-Shot Regeneration: Creates a new generation job for a single shot with incremented
 * `regenerationSeq` and `parentJobId` lineage without altering other shots in the project.
 */
export async function regenerateShotJob(params: {
  previousJobId: string;
  executeImmediately?: boolean;
  providerOverride?: ExtendedGenerationProvider;
}): Promise<GenerationJobRecord> {
  const [prev] = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.id, params.previousJobId))
    .limit(1);
  if (!prev) throw new Error(`Previous job ${params.previousJobId} not found`);

  const created = await submitIdempotentGenerationJob({
    packetId: prev.packetId,
    regenerationSeq: prev.regenerationSeq + 1,
    parentJobId: prev.id,
    routingPolicy: prev.routingPolicy,
    executeImmediately: params.executeImmediately,
    providerOverride: params.providerOverride,
  });
  return created.job;
}

export async function listGenerationJobsFromDb(limit = 40): Promise<GenerationJobRecord[]> {
  try {
    const rows = await db
      .select()
      .from(generationJobs)
      .orderBy(desc(generationJobs.updatedAt))
      .limit(limit);
    return rows.map((r) => r.jobPayload);
  } catch {
    return [];
  }
}
