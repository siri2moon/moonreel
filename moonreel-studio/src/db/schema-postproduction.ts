import {
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
  foreignKey,
} from "drizzle-orm/pg-core";
import { projects } from "./schema";
import { directorSessions } from "./schema-director";
import { videoDnaVersions } from "./schema-dna";
import {
  BATCH_CAMPAIGN_STATUSES,
  RENDER_QUALITY_PROFILES,
  type AudioFirstProductionPlan,
  type BatchCampaign,
  type ChapterArtifactRecord,
  type ExtractedShortCandidate,
  type ResourceUsageReport,
  type StockMediaAttribution,
  type UnifiedRenderJobSpec,
} from "@/lib/postproduction/schema";

export const renderQualityProfileEnum = pgEnum(
  "postprod_quality_profile",
  RENDER_QUALITY_PROFILES,
);

export const batchCampaignStatusEnum = pgEnum(
  "postprod_batch_status",
  BATCH_CAMPAIGN_STATUSES,
);

const postprodTimestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * 1. postprod_stock_attributions — Mandatory provenance & license ledger for every external stock asset
 */
export const postprodStockAttributions = pgTable("postprod_stock_attributions", {
  id: uuid("id").primaryKey().defaultRandom(),
  assetId: text("asset_id").notNull().unique(),
  provider: text("provider").notNull(),
  externalAssetId: text("external_asset_id").notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: text("sha256").notNull(),
  publicSourceUrl: text("public_source_url").notNull(),
  creatorName: text("creator_name").notNull(),
  licenseName: text("license_name").notNull(),
  licenseUrl: text("license_url").notNull(),
  searchKeyword: text("search_keyword").notNull(),
  ownerAuthorizedForCinematicSubstitution: boolean("owner_authorized_cinematic_sub")
    .notNull()
    .default(false),
  attributionPayload: jsonb("attribution_payload").$type<StockMediaAttribution>().notNull(),
  ...postprodTimestamps,
});

/**
 * 2. postprod_audio_first_plans — Cryptographically locked Audio-First narration timelines
 */
export const postprodAudioFirstPlans = pgTable("postprod_audio_first_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  narrationStorageKey: text("narration_storage_key").notNull(),
  lockedAudioSha256: text("locked_audio_sha256").notNull(),
  isAudioLocked: boolean("is_audio_locked").notNull().default(true),
  totalAudioDurationSec: real("total_audio_duration_sec").notNull(),
  visualStrategy: text("visual_strategy").notNull(),
  dnaProhibitsPanZoom: boolean("dna_prohibits_pan_zoom").notNull().default(false),
  planPayload: jsonb("plan_payload").$type<AudioFirstProductionPlan>().notNull(),
  ...postprodTimestamps,
});

/**
 * 3. postprod_render_jobs — Unified 10-source timeline renders, chapter artifacts & resource telemetry
 */
export const postprodRenderJobs = pgTable(
  "postprod_render_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    directorSessionId: uuid("director_session_id"),
    dnaVersionId: uuid("dna_version_id").references(() => videoDnaVersions.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    aspectRatio: text("aspect_ratio").notNull().default("16:9"),
    qualityProfile: renderQualityProfileEnum("quality_profile")
      .notNull()
      .default("MASTER_1080P"),
    status: text("status").notNull().default("QUEUED"),
    outputVideoKey: text("output_video_key"),
    outputSrtKey: text("output_srt_key"),
    outputThumbnailKey: text("output_thumbnail_key"),
    specPayload: jsonb("spec_payload").$type<UnifiedRenderJobSpec>().notNull(),
    chaptersPayload: jsonb("chapters_payload")
      .$type<ChapterArtifactRecord[]>()
      .notNull()
      .default([]),
    resourceReport: jsonb("resource_report").$type<ResourceUsageReport | null>().default(null),
    ...postprodTimestamps,
  },
  (t) => [
    // Named explicitly: the generated name is longer than Postgres's 63-character limit, gets
    // truncated, and then shows up as a change on every `pnpm db:push`.
    foreignKey({
      name: "postprod_render_jobs_director_session_id_fk",
      columns: [t.directorSessionId],
      foreignColumns: [directorSessions.id],
    }).onDelete("set null"),
  ],
);

/**
 * 4. postprod_batches — Multi-project Batch Production campaigns with priority & honest quota estimates
 */
export const postprodBatches = pgTable("postprod_batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  sourceMode: text("source_mode").notNull(),
  status: batchCampaignStatusEnum("status").notNull().default("DRAFT"),
  priority: integer("priority").notNull().default(50),
  campaignPayload: jsonb("campaign_payload").$type<BatchCampaign>().notNull(),
  ...postprodTimestamps,
});

/**
 * 5. postprod_short_candidates — Approval-gated Configurable Shorts candidates (never auto-published)
 */
export const postprodShortCandidates = pgTable(
  "postprod_short_candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    renderJobId: uuid("render_job_id"),
    sourceVideoKey: text("source_video_key").notNull(),
    criterion: text("criterion").notNull(),
    startSec: real("start_sec").notNull(),
    endSec: real("end_sec").notNull(),
    approvalStatus: text("approval_status").notNull().default("PENDING_OWNER_APPROVAL"),
    renderedShortStorageKey: text("rendered_short_storage_key"),
    autoPublished: boolean("auto_published").notNull().default(false),
    candidatePayload: jsonb("candidate_payload").$type<ExtractedShortCandidate>().notNull(),
    ...postprodTimestamps,
  },
  (t) => [
    foreignKey({
      name: "postprod_short_candidates_render_job_id_fk",
      columns: [t.renderJobId],
      foreignColumns: [postprodRenderJobs.id],
    }).onDelete("set null"),
  ],
);
