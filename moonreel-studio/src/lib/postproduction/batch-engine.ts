import crypto from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { canonicalProductionLifecycles } from "@/db/schema-orchestration";
import { postprodBatches } from "@/db/schema-postproduction";
import { getBuiltinProviderProfile } from "@/lib/generation/capability-registry";
import {
  advanceCanonicalProductionLifecycle,
  cancelCanonicalLifecycles,
  startCanonicalProductionLifecycle,
  verifyProductionMp4Integrity,
} from "@/lib/orchestration/canonical-pipeline";
import type { ExtendedGenerationProvider } from "@/lib/providers";
import { enqueueBatchItemExecuteMany } from "@/lib/queue";
import {
  batchCampaignSchema,
  batchItemSpecSchema,
  verifiedBatchQuotaEstimateSchema,
  type BatchCampaign,
  type BatchItemSpec,
  type VerifiedBatchQuotaEstimate,
} from "./schema";

/**
 * REAL CANONICAL BATCH PRODUCTION ENGINE & QUOTA ESTIMATOR
 *
 * Enforces 
 * - A batch item is NEVER marked COMPLETED by assigning a `plan_ready.json` path!
 * - Each batch item creates and drives an independent Canonical Production Project & Lifecycle:
 *   QUEUED -> PLANNING -> PLAN_READY -> GENERATING -> (QUOTA_PAUSED) -> RENDERING ->
 *   QC_PENDING -> (QC_REJECTED | COMPLETED | FAILED | CANCELLED).
 * - COMPLETED strictly requires:
 *   1. A real `linkedProjectId` and `linkedLifecycleId` in PostgreSQL,
 *   2. Durable `generation_jobs` completed for keyframes & video clips,
 *   3. A validated final MP4 artifact on disk (`verifyProductionMp4Integrity().valid === true`), AND
 *   4. Successful mandatory Hard QC (`qaEvaluationId !== null` & `productionState === "COMPLETED"`).
 */

function parseCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseBatchManifestInput(
  rawFormat: "CSV" | "JSON",
  rawContent: string,
  defaults?: {
    dnaTemplateId?: string | null;
    channelProfileSlug?: string;
    providerProfileId?: string;
  },
): BatchItemSpec[] {
  const trimmed = rawContent.trim();
  if (!trimmed) throw new Error("Batch manifest input is empty");

  if (rawFormat === "JSON") {
    const parsed = JSON.parse(trimmed) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { items?: unknown[] })?.items)
        ? (parsed as { items: unknown[] }).items
        : [];
    if (arr.length === 0) throw new Error("JSON batch manifest contains zero items");
    return arr.map((raw, idx) => {
      const obj = (raw ?? {}) as Record<string, unknown>;
      return batchItemSpecSchema.parse({
        itemId: typeof obj.itemId === "string" ? obj.itemId : crypto.randomUUID(),
        orderIndex: idx,
        priority: Number(obj.priority ?? 50),
        title: String(obj.title || `Batch Project ${idx + 1}`),
        channelProfileSlug: String(
          obj.channelProfileSlug || defaults?.channelProfileSlug || "default-channel",
        ),
        dnaTemplateId:
          typeof obj.dnaTemplateId === "string"
            ? obj.dnaTemplateId
            : (defaults?.dnaTemplateId ?? null),
        scriptText: String(obj.scriptText || obj.script || obj.topic || ""),
        isApprovedScript: obj.isApprovedScript !== false,
        targetDurationSec: Number(obj.targetDurationSec ?? 30),
        aspectRatio:
          obj.aspectRatio === "16:9" || obj.aspectRatio === "1:1" ? obj.aspectRatio : "9:16",
        providerProfileId: String(
          obj.providerProfileId || defaults?.providerProfileId || "muse2api:muse-spark-v1.5",
        ),
        status: "QUEUED",
        stateHistory: ["QUEUED"],
      });
    });
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error("CSV batch manifest requires a header row and at least 1 project row");
  }
  const headers = parseCsvRow(lines[0]!).map((h) => h.toLowerCase());
  const col = (row: string[], name: string) => {
    const idx = headers.indexOf(name.toLowerCase());
    return idx >= 0 ? row[idx] : undefined;
  };

  return lines.slice(1).map((line, idx) => {
    const row = parseCsvRow(line);
    const arRaw = col(row, "aspectratio") || "9:16";
    return batchItemSpecSchema.parse({
      itemId: crypto.randomUUID(),
      orderIndex: idx,
      priority: Number(col(row, "priority") || 50),
      title: col(row, "title") || `CSV Project ${idx + 1}`,
      channelProfileSlug:
        col(row, "channelprofileslug") || defaults?.channelProfileSlug || "default-channel",
      dnaTemplateId: col(row, "dnatemplateid") || defaults?.dnaTemplateId || null,
      scriptText: col(row, "scripttext") || col(row, "script") || col(row, "topic") || row[1] || "",
      isApprovedScript: (col(row, "isapprovedscript") ?? "true").toLowerCase() !== "false",
      targetDurationSec: Number(col(row, "targetdurationsec") || 30),
      aspectRatio: arRaw === "16:9" || arRaw === "1:1" ? arRaw : "9:16",
      providerProfileId:
        col(row, "providerprofileid") || defaults?.providerProfileId || "muse2api:muse-spark-v1.5",
      status: "QUEUED",
      stateHistory: ["QUEUED"],
    });
  });
}

export function computeVerifiedBatchQuotaEstimates(
  items: BatchItemSpec[],
): VerifiedBatchQuotaEstimate[] {
  const byProfile = new Map<string, BatchItemSpec[]>();
  for (const item of items) {
    const list = byProfile.get(item.providerProfileId) ?? [];
    list.push(item);
    byProfile.set(item.providerProfileId, list);
  }

  const estimates: VerifiedBatchQuotaEstimate[] = [];
  for (const [profileId, group] of byProfile.entries()) {
    const cap = getBuiltinProviderProfile(profileId);
    if (cap.isPaidExternalApi) {
      throw new Error(
        `Batch item rejected: Paid external provider '${profileId}' cannot be enabled automatically.`,
      );
    }

    const sweetSpotClipSec = Math.max(4, cap.maxClipDuration.sweetSpotSeconds || 6);
    const maxClipSec = Math.max(4, cap.maxClipDuration.maxSeconds || 10);
    let totalKeyframes = 0;
    let totalClips = 0;
    let totalVideoSec = 0;

    for (const item of group) {
      const clipsForProject = Math.max(1, Math.ceil(item.targetDurationSec / sweetSpotClipSec));
      totalClips += clipsForProject;
      totalKeyframes += clipsForProject;
      totalVideoSec += item.targetDurationSec;
    }

    const concurrency = Math.max(1, cap.rateAndQuotaLimitations.defaultConcurrency);
    const perClipSec = cap.providerId === "mock-deterministic" ? 1.5 : 95;
    const perKeyframeSec = cap.providerId === "mock-deterministic" ? 0.5 : 35;
    const serialWallMinutes = Number(
      (((totalClips * perClipSec + totalKeyframes * perKeyframeSec) / concurrency) / 60).toFixed(2),
    );

    const advisory =
      cap.rateAndQuotaLimitations.quotaModel === "self_hosted_session_weekly_pct"
        ? `Verified against ${cap.profileId}: maxClipDuration=${maxClipSec}s, defaultConcurrency=${concurrency}, quotaModel=self_hosted_session_weekly_pct. Actual throughput depends strictly on your authenticated Muse account's remaining weekly % allowance (no assumed daily clip quota). Jobs pause automatically as QUOTA_PAUSED if weekly allowance reaches 100%.`
        : cap.rateAndQuotaLimitations.quotaModel === "local_gpu_vram_bound"
          ? `Verified against ${cap.profileId}: local/external GPU VRAM-bound worker (concurrency=${concurrency}, zero third-party per-second billing).`
          : `Verified against ${cap.profileId}: offline deterministic studio mock (zero external quota consumed).`;

    estimates.push(
      verifiedBatchQuotaEstimateSchema.parse({
        providerProfileId: cap.profileId,
        totalItems: group.length,
        estimatedKeyframeRequests: totalKeyframes,
        estimatedVideoClipRequests: totalClips,
        totalRequestedVideoSeconds: Number(totalVideoSec.toFixed(1)),
        verifiedMaxClipDurationSec: maxClipSec,
        verifiedDefaultConcurrency: concurrency,
        estimatedSerialWallMinutes: serialWallMinutes,
        quotaModel: cap.rateAndQuotaLimitations.quotaModel,
        assumedDailyProductionCapacityUsed: false,
        paidServiceAutoEnabled: false,
        honestQuotaAdvisory: advisory,
      }),
    );
  }

  return estimates;
}

function summarizeBatchProgress(items: BatchItemSpec[]): BatchCampaign["progress"] {
  const total = items.length;
  const completed = items.filter((i) => i.status === "COMPLETED").length;
  const activeOrQueuedStates = new Set([
    "QUEUED",
    "PLANNING",
    "PLAN_READY",
    "GENERATING",
    "RENDERING",
    "QC_PENDING",
  ]);
  const queued = items.filter((i) => activeOrQueuedStates.has(i.status)).length;
  const paused = items.filter((i) => i.status === "PAUSED" || i.status === "QUOTA_PAUSED").length;
  const cancelled = items.filter((i) => i.status === "CANCELLED").length;
  const failed = items.filter((i) => i.status === "FAILED" || i.status === "QC_REJECTED").length;
  return {
    total,
    completed,
    queued,
    paused,
    cancelled,
    failed,
    percentComplete: total > 0 ? Number(((completed / total) * 100).toFixed(1)) : 0,
  };
}

export async function createBatchCampaign(params: {
  name: string;
  sourceMode: BatchCampaign["sourceMode"];
  priority?: number;
  items: BatchItemSpec[];
}): Promise<BatchCampaign> {
  const sortedItems = [...params.items]
    .sort((a, b) => b.priority - a.priority || a.orderIndex - b.orderIndex)
    .map((it, idx) => ({
      ...it,
      orderIndex: idx,
      stateHistory: it.stateHistory?.length ? it.stateHistory : ["QUEUED"],
    }));

  const quotaEstimates = computeVerifiedBatchQuotaEstimates(sortedItems);
  const nowIso = new Date().toISOString();

  const campaign = batchCampaignSchema.parse({
    schemaVersion: "6.0",
    batchId: crypto.randomUUID(),
    name: params.name,
    sourceMode: params.sourceMode,
    status: "DRAFT",
    priority: params.priority ?? 50,
    items: sortedItems,
    quotaEstimates,
    progress: summarizeBatchProgress(sortedItems),
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(postprodBatches).values({
    id: campaign.batchId,
    name: campaign.name,
    sourceMode: campaign.sourceMode,
    status: campaign.status,
    priority: campaign.priority,
    campaignPayload: campaign,
  });

  return campaign;
}

async function saveUpdatedCampaign(campaign: BatchCampaign): Promise<BatchCampaign> {
  const nowIso = new Date().toISOString();
  const next = batchCampaignSchema.parse({
    ...campaign,
    progress: summarizeBatchProgress(campaign.items),
    updatedAt: nowIso,
  });

  await db
    .update(postprodBatches)
    .set({
      status: next.status,
      priority: next.priority,
      campaignPayload: next,
      updatedAt: new Date(nowIso),
    })
    .where(eq(postprodBatches.id, next.batchId));

  return next;
}

function recordItemTransition(item: BatchItemSpec, nextStatus: BatchItemSpec["status"]): void {
  item.status = nextStatus;
  item.stateHistory = [...(item.stateHistory ?? []), nextStatus];
}

/**
 * Executes a single batch item through its own independent Canonical Production Lifecycle:
 * QUEUED -> PLANNING -> PLAN_READY -> GENERATING -> RENDERING -> QC_PENDING -> COMPLETED
 * (or QUOTA_PAUSED / QC_REJECTED / FAILED / CANCELLED).
 *
 * Never sets `COMPLETED` unless `verifyProductionMp4Integrity` passes on the
 * final rendered MP4 AND mandatory Hard QC succeeded (`qaEvaluationId !== null`)!
 */
export async function executeBatchItemCanonicalLifecycle(params: {
  batchId: string;
  itemId: string;
  providerOverride?: ExtendedGenerationProvider;
  simulateMissingFinalMp4BeforeQc?: boolean;
}): Promise<BatchCampaign> {
  const [row] = await db
    .select()
    .from(postprodBatches)
    .where(eq(postprodBatches.id, params.batchId))
    .limit(1);
  if (!row) throw new Error(`Batch campaign ${params.batchId} not found`);

  const campaign = structuredClone(row.campaignPayload);
  if (campaign.status === "PAUSED" || campaign.status === "CANCELLED") {
    return campaign;
  }

  const item = campaign.items.find((i) => i.itemId === params.itemId);
  if (!item) throw new Error(`Batch item ${params.itemId} not found in batch ${params.batchId}`);
  if (item.status === "COMPLETED" || item.status === "CANCELLED") {
    return campaign;
  }

  try {
    // 1. PLANNING -> PLAN_READY (create canonical MoonReel project + DNA trace + shot packets)
    let lifecycleId = item.linkedLifecycleId ?? null;
    if (!lifecycleId) {
      recordItemTransition(item, "PLANNING");
      await saveUpdatedCampaign(campaign);

      const planned = await startCanonicalProductionLifecycle({
        title: item.title,
        ideaOrScript: item.scriptText,
        isScriptLocked: item.isApprovedScript,
        aspectRatio: item.aspectRatio === "1:1" ? "9:16" : item.aspectRatio,
        dnaTemplateId: item.dnaTemplateId,
        providerProfileId: item.providerProfileId,
        autoApproveProduction: true,
        enqueueDurableWorker: false,
        executeSynchronously: false,
        batchId: campaign.batchId,
        batchItemId: item.itemId,
      });

      lifecycleId = planned.id;
      item.linkedLifecycleId = planned.id;
      item.linkedProjectId = planned.projectId;
      recordItemTransition(item, "PLAN_READY");
      await saveUpdatedCampaign(campaign);
    }

    // 2. GENERATING -> RENDERING -> QC_PENDING
    recordItemTransition(item, "GENERATING");
    await saveUpdatedCampaign(campaign);

    const finishedLc = await advanceCanonicalProductionLifecycle(lifecycleId, {
      providerOverride: params.providerOverride,
      simulateMissingFinalMp4BeforeQc: params.simulateMissingFinalMp4BeforeQc,
    });

    item.renderJobId = finishedLc.renderJobId ?? null;
    item.qaEvaluationId = finishedLc.qaEvaluationId ?? null;

    if (finishedLc.productionState === "QUOTA_PAUSED") {
      recordItemTransition(item, "QUOTA_PAUSED");
      item.errorMessage = finishedLc.lastError ?? "Paused on provider quota limit";
      campaign.status = "PAUSED";
      return saveUpdatedCampaign(campaign);
    }

    if (finishedLc.productionState === "CANCELLED") {
      recordItemTransition(item, "CANCELLED");
      return saveUpdatedCampaign(campaign);
    }

    // QC rejections and failures fall through to the campaign status update below, so a batch
    // whose last item fails does not stay RUNNING.
    if (finishedLc.productionState === "QC_REJECTED") {
      recordItemTransition(item, "RENDERING");
      recordItemTransition(item, "QC_PENDING");
      recordItemTransition(item, "QC_REJECTED");
      item.outputArtifactKey = null;
      item.errorMessage = finishedLc.lastError ?? "Mandatory Hard QC rejected video";
    } else if (
      finishedLc.productionState !== "COMPLETED" ||
      !finishedLc.finalVideoStorageKey ||
      !finishedLc.qaEvaluationId
    ) {
      recordItemTransition(item, "FAILED");
      item.outputArtifactKey = null;
      item.errorMessage = finishedLc.lastError ?? "Canonical production failed before completion";
    } else {
      recordItemTransition(item, "RENDERING");
      recordItemTransition(item, "QC_PENDING");
      // Final completion gate: the MP4 must exist on disk and decode with ffprobe.
      const mp4Check = await verifyProductionMp4Integrity(finishedLc.finalVideoStorageKey);
      if (!mp4Check.valid) {
        recordItemTransition(item, "FAILED");
        item.outputArtifactKey = null;
        item.errorMessage = `Batch completion blocked: ${mp4Check.reason}`;
      } else {
        item.outputArtifactKey = finishedLc.finalVideoStorageKey;
        item.errorMessage = null;
        recordItemTransition(item, "COMPLETED");
      }
    }
  } catch (err) {
    recordItemTransition(item, "FAILED");
    item.outputArtifactKey = null;
    item.errorMessage = err instanceof Error ? err.message : String(err);
  }

  const terminalSet = new Set(["COMPLETED", "FAILED", "QC_REJECTED", "CANCELLED"]);
  if (campaign.items.every((it) => it.status === "COMPLETED")) {
    campaign.status = "COMPLETED";
  } else if (campaign.items.every((it) => terminalSet.has(it.status))) {
    campaign.status = campaign.items.some((it) => it.status === "COMPLETED") ? "COMPLETED" : "PAUSED";
  }

  return saveUpdatedCampaign(campaign);
}

export async function controlBatchCampaign(params: {
  batchId: string;
  action: "START_OR_RESUME" | "PAUSE" | "CANCEL" | "STEP_EXECUTE_NEXT" | "SET_PRIORITY";
  newPriority?: number;
  maxStepItems?: number;
  enqueueToWorker?: boolean;
  providerOverride?: ExtendedGenerationProvider;
  simulateMissingFinalMp4BeforeQc?: boolean;
}): Promise<BatchCampaign> {
  const [row] = await db
    .select()
    .from(postprodBatches)
    .where(eq(postprodBatches.id, params.batchId))
    .limit(1);
  if (!row) throw new Error(`Batch campaign ${params.batchId} not found`);

  const campaign = structuredClone(row.campaignPayload);

  if (params.action === "SET_PRIORITY" && params.newPriority !== undefined) {
    campaign.priority = Math.max(1, Math.min(100, Math.round(params.newPriority)));
    return saveUpdatedCampaign(campaign);
  }

  if (params.action === "PAUSE") {
    campaign.status = "PAUSED";
    campaign.items = campaign.items.map((it) =>
      it.status === "QUEUED" || it.status === "PLANNING" || it.status === "PLAN_READY" || it.status === "GENERATING"
        ? { ...it, status: "PAUSED", stateHistory: [...(it.stateHistory ?? []), "PAUSED"] }
        : it,
    );
    return saveUpdatedCampaign(campaign);
  }

  if (params.action === "CANCEL") {
    campaign.status = "CANCELLED";
    // Finished items keep their outcome; everything else is cancelled in one pass.
    const finished = new Set(["COMPLETED", "FAILED", "QC_REJECTED", "CANCELLED"]);
    const open = campaign.items.filter((it) => !finished.has(it.status));
    const lifecycleIds = open.flatMap((it) => (it.linkedLifecycleId ? [it.linkedLifecycleId] : []));
    await cancelCanonicalLifecycles(lifecycleIds, params.providerOverride).catch((err) =>
      console.warn(`[batch] cancelling lifecycles failed: ${err instanceof Error ? err.message : err}`),
    );
    for (const it of open) recordItemTransition(it, "CANCELLED");
    return saveUpdatedCampaign(campaign);
  }

  if (params.action === "START_OR_RESUME") {
    if (campaign.status === "CANCELLED") {
      throw new Error("Cannot resume a CANCELLED batch campaign");
    }
    campaign.status = "RUNNING";
    campaign.items = campaign.items.map((it) =>
      it.status === "PAUSED" || it.status === "QUOTA_PAUSED"
        ? { ...it, status: "QUEUED", stateHistory: [...(it.stateHistory ?? []), "QUEUED"] }
        : it,
    );
    const saved = await saveUpdatedCampaign(campaign);

    if (params.enqueueToWorker) {
      await enqueueBatchItemExecuteMany(
        saved.items.filter((it) => it.status === "QUEUED").map((it) => ({ batchId: saved.batchId, itemId: it.itemId })),
      );
    }
    return saved;
  }

  // STEP_EXECUTE_NEXT: executes up to `maxStepItems` highest-priority runnable items through real Canonical Production!
  if (campaign.status === "PAUSED" || campaign.status === "CANCELLED") {
    throw new Error(`Cannot execute batch items while campaign is ${campaign.status}`);
  }
  campaign.status = "RUNNING";
  await saveUpdatedCampaign(campaign);

  const budget = Math.max(1, params.maxStepItems ?? 1);
  const runnableIds = [...campaign.items]
    .filter((it) => it.status === "QUEUED" || it.status === "PLAN_READY")
    .sort((a, b) => b.priority - a.priority || a.orderIndex - b.orderIndex)
    .slice(0, budget)
    .map((it) => it.itemId);

  let latest = campaign;
  for (const itemId of runnableIds) {
    latest = await executeBatchItemCanonicalLifecycle({
      batchId: campaign.batchId,
      itemId,
      providerOverride: params.providerOverride,
      simulateMissingFinalMp4BeforeQc: params.simulateMissingFinalMp4BeforeQc,
    });
    if (latest.status === "PAUSED" || latest.status === "CANCELLED") {
      break;
    }
  }

  return latest;
}

export async function recoverRunningBatchesOnWorkerStartup(): Promise<string[]> {
  const runningRows = await db
    .select()
    .from(postprodBatches)
    .where(inArray(postprodBatches.status, ["RUNNING"]));

  const unfinished = new Set(["QUEUED", "PLANNING", "PLAN_READY", "GENERATING", "RENDERING", "QC_PENDING"]);
  const candidates = runningRows.flatMap((row) =>
    row.campaignPayload.items
      .filter((item) => unfinished.has(item.status))
      .map((item) => ({ batchId: row.campaignPayload.batchId, item })),
  );
  // One query for the lifecycles of every candidate, to skip those that already finished.
  const lifecycleIds = candidates.flatMap(({ item }) => (item.linkedLifecycleId ? [item.linkedLifecycleId] : []));
  const completedLifecycles = new Set(
    lifecycleIds.length === 0
      ? []
      : (
          await db
            .select({ id: canonicalProductionLifecycles.id })
            .from(canonicalProductionLifecycles)
            .where(
              and(
                inArray(canonicalProductionLifecycles.id, lifecycleIds),
                eq(canonicalProductionLifecycles.productionState, "COMPLETED"),
              ),
            )
        ).map((r) => r.id),
  );
  const toEnqueue = candidates
    .filter(({ item }) => !item.linkedLifecycleId || !completedLifecycles.has(item.linkedLifecycleId))
    .map(({ batchId, item }) => ({ batchId, itemId: item.itemId }));
  await enqueueBatchItemExecuteMany(toEnqueue);
  return toEnqueue.map(({ batchId, itemId }) => `${batchId}:${itemId}`);
}

export async function listBatchCampaignsFromDb(limit = 20): Promise<BatchCampaign[]> {
  try {
    const rows = await db
      .select()
      .from(postprodBatches)
      .orderBy(desc(postprodBatches.priority), desc(postprodBatches.updatedAt))
      .limit(limit);
    return rows.map((r) => r.campaignPayload);
  } catch {
    return [];
  }
}
