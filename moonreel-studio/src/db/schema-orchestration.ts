import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  foreignKey,
} from "drizzle-orm/pg-core";
import { projects } from "./schema";

export interface DnaRuleExecutionTraceEntry {
  ruleId: string;
  layer: string;
  parameter: string;
  expectedValueSummary: string;
  targetStage:
    | "SCRIPT_GENERATION"
    | "CHARACTER_AND_ASSETS"
    | "CAMERA_AND_MOTION"
    | "PROMPT_PACKET_KEYFRAME"
    | "PROMPT_PACKET_VIDEO"
    | "AUDIO_AND_RENDER"
    | "HARD_QC_ACCEPTANCE";
  disposition:
    | "APPLIED_TO_SCRIPT"
    | "APPLIED_TO_PACKET"
    | "APPLIED_TO_RENDER_OR_QC"
    | "UNSUPPORTED_CAPABILITY_WARNING";
  appliedDetail: string;
  unsupportedCapabilityWarning: string | null;
}

export interface ProductionSegmentCheckpoint {
  segmentIndex: number;
  startShotIndex: number;
  endShotIndex: number;
  shotIds: string[];
  segmentSha256: string;
  status: "PENDING" | "GENERATING" | "COMPLETED" | "QUOTA_PAUSED" | "FAILED";
}

export interface CanonicalLifecycleCheckpointPayload {
  title: string;
  genreSlug: string;
  language: "vi" | "en";
  aspectRatio: "9:16" | "16:9";
  styleEngine: string;
  maxShotsPerSegment: number;
  motionRestrictions: Array<
    | "NO_PAN"
    | "NO_ZOOM"
    | "NO_CAMERA_DRIFT"
    | "STATIC_CAMERA"
    | "ALLOWED_CHARACTER_MOTION"
    | "ALLOWED_ENVIRONMENT_MOTION"
  >;
  audioFirst: null | {
    planId: string;
    narrationStorageKey: string;
    lockedAudioSha256: string;
    totalAudioDurationSec: number;
    segments: Array<{
      segmentIndex: number;
      startSec: number;
      endSec: number;
      transcriptText: string;
    }>;
  };
  qaPolicy: {
    profile: "HARD_QC";
    requiredAcceptanceThreshold: number;
    expectedArtStyleDescriptor: string;
    characterReferenceStorageKeys: string[];
    requiredCharacterTags: string[];
    requiredPropTags: string[];
  };
  segments: ProductionSegmentCheckpoint[];
  shots: {
    shotId: string;
    shotIndex: number;
    sceneDbId: string | null;
    narrationLine: string;
    durationSec: number;
    cameraMove: string;
    keyframePacketId: string | null;
    videoPacketId: string | null;
    keyframeJobId: string | null;
    videoJobId: string | null;
    keyframeStorageKey: string | null;
    videoClipStorageKey: string | null;
    status:
      | "PENDING"
      | "KEYFRAME_QUEUED"
      | "KEYFRAME_READY"
      | "VIDEO_QUEUED"
      | "VIDEO_READY"
      | "QUOTA_PAUSED"
      | "FAILED";
  }[];
  stateHistory: {
    state: string;
    at: string;
    detail: string;
  }[];
}

const phase08Timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/**
 * 1. canonical_production_lifecycles — Single unified state machine connecting
 * Reference Analysis -> Approved Video DNA -> Director Session -> Script/Audio Lock ->
 * Asset Bible -> Resumable Shot Segments -> Prompt Compilation -> Approval ->
 * Durable pg-boss Generation -> Artifact Validation -> Unified Renderer -> Hard QC -> Final Export.
 */
export const canonicalProductionLifecycles = pgTable(
  "canonical_production_lifecycles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    referenceAnalysisId: uuid("reference_analysis_id"),
    dnaTemplateId: uuid("dna_template_id"),
    pinnedDnaVersionId: uuid("pinned_dna_version_id"),
    directorSessionId: uuid("director_session_id"),
    batchId: uuid("batch_id"),
    batchItemId: uuid("batch_item_id"),
    providerProfileId: text("provider_profile_id").notNull().default("muse2api:muse-spark-v1.5"),
    previewState: text("preview_state").notNull().default("NONE"),
    previewArtifactKey: text("preview_artifact_key"),
    productionState: text("production_state").notNull().default("PLANNING"),
    approvalConfirmed: boolean("approval_confirmed").notNull().default(false),
    isScriptLocked: boolean("is_script_locked").notNull().default(false),
    lockedScriptSha256: text("locked_script_sha256"),
    totalSourceLines: integer("total_source_lines").notNull().default(0),
    segmentCount: integer("segment_count").notNull().default(1),
    completedSegments: integer("completed_segments").notNull().default(0),
    keyframeJobIds: jsonb("keyframe_job_ids").$type<string[]>().notNull().default([]),
    videoJobIds: jsonb("video_job_ids").$type<string[]>().notNull().default([]),
    renderJobId: uuid("render_job_id"),
    qaEvaluationId: uuid("qa_evaluation_id"),
    finalVideoStorageKey: text("final_video_storage_key"),
    checkpointPayload: jsonb("checkpoint_payload")
      .$type<CanonicalLifecycleCheckpointPayload>()
      .notNull(),
    lastError: text("last_error"),
    ...phase08Timestamps,
  },
  (t) => [
    index("canonical_lifecycles_project_idx").on(t.projectId),
    index("canonical_lifecycles_state_idx").on(t.productionState),
    index("canonical_lifecycles_batch_idx").on(t.batchId, t.batchItemId),
    check(
      "chk_completed_requires_final_and_qc",
      sql`${t.productionState} <> 'COMPLETED' OR (${t.finalVideoStorageKey} IS NOT NULL AND ${t.qaEvaluationId} IS NOT NULL)`,
    ),
    check(
      "chk_final_video_never_preview",
      sql`${t.finalVideoStorageKey} IS NULL OR (${t.finalVideoStorageKey} NOT ILIKE '%preview%' AND ${t.finalVideoStorageKey} NOT ILIKE '%animatic%')`,
    ),
  ],
);

/**
 * 2. dna_execution_traces — Verifiable rule-by-rule trace proving every rule in an Approved
 * 16-layer Video DNA version reached the relevant script/provider packet/renderer/QC gate
 * OR generated an explicit unsupported-capability warning.
 */
export const dnaExecutionTraces = pgTable(
  "dna_execution_traces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    lifecycleId: uuid("lifecycle_id"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    dnaTemplateId: uuid("dna_template_id"),
    pinnedDnaVersionId: uuid("pinned_dna_version_id").notNull(),
    shotId: text("shot_id"),
    packetId: uuid("packet_id"),
    providerProfileId: text("provider_profile_id").notNull(),
    totalRulesEvaluated: integer("total_rules_evaluated").notNull(),
    appliedRulesCount: integer("applied_rules_count").notNull(),
    unsupportedWarningsCount: integer("unsupported_warnings_count").notNull(),
    unaccountedRulesCount: integer("unaccounted_rules_count").notNull().default(0),
    traceEntries: jsonb("trace_entries").$type<DnaRuleExecutionTraceEntry[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("dna_execution_traces_lifecycle_idx").on(t.lifecycleId),
    index("dna_execution_traces_project_idx").on(t.projectId),
    check("chk_zero_unaccounted_dna_rules", sql`${t.unaccountedRulesCount} = 0`),
    check(
      "chk_dna_trace_accounting",
      sql`${t.appliedRulesCount} + ${t.unsupportedWarningsCount} = ${t.totalRulesEvaluated}`,
    ),
    // Named explicitly: the generated name is longer than Postgres's 63-character limit, gets
    // truncated, and then shows up as a change on every `pnpm db:push`.
    foreignKey({
      name: "dna_execution_traces_lifecycle_id_fk",
      columns: [t.lifecycleId],
      foreignColumns: [canonicalProductionLifecycles.id],
    }).onDelete("cascade"),
  ],
);
