import type { PgBoss } from "pg-boss";
import { env } from "@/lib/env";
import { executeOrResumeGenerationJob } from "@/lib/generation/reliability-engine";
import {
  advanceCanonicalProductionLifecycle,
  recoverOutstandingProductionJobs,
} from "@/lib/orchestration/canonical-pipeline";
import {
  generateCharacterReference,
  generatePosts,
  generateScript,
  generateThumbnail,
  planShorts,
  produceScene,
  renderProject,
  renderShortClip,
} from "@/lib/pipeline/jobs";
import { postReel } from "@/lib/pipeline/reels";
import {
  executeBatchItemCanonicalLifecycle,
  recoverRunningBatchesOnWorkerStartup,
} from "@/lib/postproduction/batch-engine";
import type { ExtendedGenerationProvider } from "@/lib/providers";
import {
  QUEUES,
  type BatchItemExecuteJob,
  type CanonicalLifecycleJob,
  type CharacterReferenceJob,
  type GenerationExecuteJob,
  type ProjectPostsJob,
  type ProjectRenderJob,
  type ProjectShortsJob,
  type ProjectThumbnailJob,
  type ReelPostJob,
  type ReferenceAnalyzeJob,
  type SceneProduceJob,
  type ScriptGenerateJob,
  type ShortRenderJob,
} from "@/lib/queue";
import { runVideoAnalysisPipeline } from "@/lib/video-intelligence/engine";

export interface RegisterWorkerHandlersOptions {
  museConcurrency?: number;
  providerOverride?: ExtendedGenerationProvider;
}

/**
 * Registers ALL durable `pg-boss` job handlers across MoonReel baseline AND Universal Studio Phases 02..08:
 * - Baseline: scriptGenerate, characterReference, sceneProduce, projectRender, projectPosts,
 *   projectThumbnail, projectShorts, shortRender, reelPost
 * - referenceAnalyze
 * - : generationExecute, canonicalLifecycle, batchItemExecute
 */
export async function registerAllWorkerHandlers(
  boss: PgBoss,
  options: RegisterWorkerHandlersOptions = {},
): Promise<void> {
  const museConcurrency =
    options.museConcurrency ??
    Number(process.env.MUSE_CONCURRENCY || (process.env.MUSE2API_KEY ? env().MUSE_CONCURRENCY : 1));

  await boss.work<ScriptGenerateJob>(QUEUES.scriptGenerate, async ([job]) => {
    console.log(`[script] project ${job.data.projectId}`);
    await generateScript(job.data.projectId);
  });

  await boss.work<CharacterReferenceJob>(QUEUES.characterReference, async ([job]) => {
    console.log(`[character] ${job.data.characterId}`);
    await generateCharacterReference(job.data.characterId);
  });

  await boss.work<SceneProduceJob>(
    QUEUES.sceneProduce,
    { localConcurrency: museConcurrency },
    async ([job]) => {
      console.log(`[scene] ${job.data.sceneId}`);
      await produceScene(job.data.sceneId);
    },
  );

  await boss.work<ProjectRenderJob>(QUEUES.projectRender, async ([job]) => {
    console.log(`[render] project ${job.data.projectId}`);
    await renderProject(job.data.projectId);
  });

  await boss.work<ProjectPostsJob>(QUEUES.projectPosts, async ([job]) => {
    console.log(`[posts] project ${job.data.projectId}`);
    await generatePosts(job.data.projectId);
  });

  await boss.work<ProjectThumbnailJob>(QUEUES.projectThumbnail, async ([job]) => {
    console.log(`[thumbnail] project ${job.data.projectId}`);
    await generateThumbnail(job.data.projectId);
  });

  await boss.work<ProjectShortsJob>(QUEUES.projectShorts, async ([job]) => {
    console.log(`[shorts] project ${job.data.projectId}`);
    await planShorts(job.data.projectId);
  });

  await boss.work<ShortRenderJob>(QUEUES.shortRender, async ([job]) => {
    console.log(`[short] ${job.data.shortId}`);
    await renderShortClip(job.data.shortId);
  });

  await boss.work<ReelPostJob>(QUEUES.reelPost, async ([job]) => {
    console.log(`[reel] ${job.data.platform} ${job.data.kind} ${job.data.id}`);
    await postReel(job.data);
  });

  await boss.work<ReferenceAnalyzeJob>(QUEUES.referenceAnalyze, async ([job]) => {
    console.log(`[video-intelligence] ${job.data.analysisId}`);
    await runVideoAnalysisPipeline(job.data.analysisId);
  });

  // Durable Generation Job Consumer (never leaves QUEUED generation_jobs stranded!)
  await boss.work<GenerationExecuteJob>(
    QUEUES.generationExecute,
    { localConcurrency: museConcurrency },
    async ([job]) => {
      console.log(`[generation-execute] ${job.data.jobId}`);
      await executeOrResumeGenerationJob({
        jobId: job.data.jobId,
        providerOverride: options.providerOverride,
      });
    },
  );

  // Durable Canonical Production Lifecycle Consumer
  await boss.work<CanonicalLifecycleJob>(
    QUEUES.canonicalLifecycle,
    { localConcurrency: museConcurrency },
    async ([job]) => {
      console.log(`[canonical-lifecycle] ${job.data.lifecycleId}`);
      await advanceCanonicalProductionLifecycle(job.data.lifecycleId, {
        providerOverride: options.providerOverride,
      });
    },
  );

  // Durable Batch Item Canonical Execution Consumer
  await boss.work<BatchItemExecuteJob>(
    QUEUES.batchItemExecute,
    { localConcurrency: museConcurrency },
    async ([job]) => {
      console.log(`[batch-item] ${job.data.batchId} :: ${job.data.itemId}`);
      await executeBatchItemCanonicalLifecycle({
        batchId: job.data.batchId,
        itemId: job.data.itemId,
        providerOverride: options.providerOverride,
      });
    },
  );
}

/**
 * Recovers all interrupted / outstanding durable jobs from PostgreSQL checkpoints when a worker starts or restarts.
 */
export async function runWorkerStartupRecovery(): Promise<{
  recoveredGenerationJobIds: string[];
  recoveredLifecycleIds: string[];
  recoveredBatchItems: string[];
}> {
  const { recoveredGenerationJobIds, recoveredLifecycleIds } =
    await recoverOutstandingProductionJobs({ enqueueToPgBoss: true });
  const recoveredBatchItems = await recoverRunningBatchesOnWorkerStartup();
  return {
    recoveredGenerationJobIds,
    recoveredLifecycleIds,
    recoveredBatchItems,
  };
}
