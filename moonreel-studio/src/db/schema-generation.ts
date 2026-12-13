import {
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  index,
} from "drizzle-orm/pg-core";
import { projects } from "./schema";
import { directorSessions } from "./schema-director";
import { videoDnaVersions } from "./schema-dna";
import type {
  CapabilityResolutionWarning,
  ComfyWorkflowTemplate,
  CompiledGenerationPacket,
  GenerationJobRecord,
  GenerationPacketVersionRecord,
  QuotaRoutingPolicy,
  VerifiedProviderModelCapabilities,
} from "@/lib/generation/schema";
import { GENERATION_JOB_STATUSES, GENERATION_PACKET_KINDS, GENERATION_PACKET_STATUSES } from "@/lib/generation/schema";

export const generationPacketKindEnum = pgEnum("generation_packet_kind", GENERATION_PACKET_KINDS);
export const generationPacketStatusEnum = pgEnum("generation_packet_status", GENERATION_PACKET_STATUSES);
export const generationJobStatusEnum = pgEnum("generation_job_status", GENERATION_JOB_STATUSES);

const genTimestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * 1. generation_provider_profiles — 21-dimension verified per-provider & per-model capability matrix
 */
export const generationProviderProfiles = pgTable("generation_provider_profiles", {
  profileId: text("profile_id").primaryKey(),
  providerId: text("provider_id").notNull(),
  modelId: text("model_id").notNull(),
  displayName: text("display_name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  isEnabled: boolean("is_enabled").notNull().default(true),
  isCallable: boolean("is_callable").notNull().default(true),
  isPaidExternalApi: boolean("is_paid_external_api").notNull().default(false),
  endpointOverride: text("endpoint_override"),
  capabilities: jsonb("capabilities").$type<VerifiedProviderModelCapabilities>().notNull(),
  ...genTimestamps,
});

/**
 * 2. generation_packets — Compiled KEYFRAME and VIDEO packets with all 19 sections + version history
 */
export const generationPackets = pgTable(
  "generation_packets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    directorSessionId: uuid("director_session_id").references(() => directorSessions.id, {
      onDelete: "set null",
    }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    dnaVersionId: uuid("dna_version_id").references(() => videoDnaVersions.id, {
      onDelete: "set null",
    }),
    shotId: text("shot_id").notNull(),
    clipId: text("clip_id").notNull(),
    packetKind: generationPacketKindEnum("packet_kind").notNull(),
    status: generationPacketStatusEnum("status").notNull().default("COMPILED"),
    versionNumber: integer("version_number").notNull().default(1),
    providerProfileId: text("provider_profile_id").notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    rawPrompt: text("raw_prompt").notNull(),
    normalizedPrompt: text("normalized_prompt").notNull(),
    compiledNegative: text("compiled_negative").notNull(),
    packetPayload: jsonb("packet_payload").$type<CompiledGenerationPacket>().notNull(),
    capabilityWarnings: jsonb("capability_warnings").$type<CapabilityResolutionWarning[]>().notNull().default([]),
    versionHistory: jsonb("version_history").$type<GenerationPacketVersionRecord[]>().notNull().default([]),
    editedByUser: boolean("edited_by_user").notNull().default(false),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    ...genTimestamps,
  },
  (t) => [index("generation_packets_session_idx").on(t.directorSessionId, t.shotId, t.packetKind)],
);

/**
 * 3. comfyui_workflows — Validated external ComfyUI workflow templates & imported user workflows
 */
export const comfyuiWorkflows = pgTable(
  "comfyui_workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    templateSlug: text("template_slug").notNull(),
    name: text("name").notNull(),
    packetKind: generationPacketKindEnum("packet_kind").notNull(),
    allowlistValidated: boolean("allowlist_validated").notNull().default(true),
    workflowPayload: jsonb("workflow_payload").$type<ComfyWorkflowTemplate>().notNull(),
    ...genTimestamps,
  },
  (t) => [uniqueIndex("comfyui_workflows_slug_uq").on(t.templateSlug)],
);

/**
 * 4. generation_jobs — Idempotent, checkpointed, quota-aware provider execution ledger
 */
export const generationJobs = pgTable(
  "generation_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    idempotencyKey: text("idempotency_key").notNull(),
    packetId: uuid("packet_id")
      .notNull()
      .references(() => generationPackets.id, { onDelete: "cascade" }),
    packetVersion: integer("packet_version").notNull().default(1),
    directorSessionId: uuid("director_session_id").references(() => directorSessions.id, {
      onDelete: "set null",
    }),
    shotId: text("shot_id").notNull(),
    packetKind: generationPacketKindEnum("packet_kind").notNull(),
    providerProfileId: text("provider_profile_id").notNull(),
    providerId: text("provider_id").notNull(),
    regenerationSeq: integer("regeneration_seq").notNull().default(0),
    parentJobId: uuid("parent_job_id"),
    status: generationJobStatusEnum("status").notNull().default("QUEUED"),
    providerTaskId: text("provider_task_id"),
    checkpointStage: text("checkpoint_stage").notNull().default("CREATED"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    outputArtifactKey: text("output_artifact_key"),
    routingPolicy: jsonb("routing_policy").$type<QuotaRoutingPolicy>().notNull(),
    jobPayload: jsonb("job_payload").$type<GenerationJobRecord>().notNull(),
    attemptHistory: jsonb("attempt_history")
      .$type<
        {
          attempt: number;
          startedAt: string;
          finishedAt: string;
          providerId: string;
          providerTaskId: string | null;
          outcome: "COMPLETED" | "RETRYABLE_ERROR" | "QUOTA_PAUSED" | "TERMINAL_ERROR" | "CANCELLED";
          errorCategory: string | null;
          errorMessage: string | null;
          backoffDelayMs: number;
        }[]
      >()
      .notNull()
      .default([]),
    lastErrorCategory: text("last_error_category"),
    lastErrorMessage: text("last_error_message"),
    routedFromProviderId: text("routed_from_provider_id"),
    ...genTimestamps,
  },
  (t) => [
    uniqueIndex("generation_jobs_idempotency_uq").on(t.idempotencyKey),
    index("generation_jobs_status_idx").on(t.providerId, t.status),
  ],
);
