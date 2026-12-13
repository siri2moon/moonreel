import { boolean, integer, jsonb, pgTable, real, text, timestamp, uuid, index, foreignKey } from "drizzle-orm/pg-core";
import { projects } from "./schema";
import { videoDnaTemplates, videoDnaVersions } from "./schema-dna";
import { postprodRenderJobs } from "./schema-postproduction";
import type {
  GenreFidelityEvaluation,
  ProjectQualityInspection,
  RejectedFrameEvidence,
  ShotQualityInspection,
  TargetedCorrectionPlan,
} from "@/lib/qa/schema";

const qaTimestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * 1. qa_shot_inspections — 17-point Shot-Level QA records with persisted rejected frames & timestamps
 */
export const qaShotInspections = pgTable(
  "qa_shot_inspections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectEvaluationId: uuid("project_evaluation_id"),
    shotId: text("shot_id").notNull(),
    chapterIndex: integer("chapter_index").notNull().default(0),
    clipStorageKey: text("clip_storage_key").notNull(),
    passed: boolean("passed").notNull(),
    overallShotScore: real("overall_shot_score").notNull(),
    epistemicConfidence: real("epistemic_confidence").notNull(),
    rejectedFrames: jsonb("rejected_frames").$type<RejectedFrameEvidence[]>().notNull().default([]),
    inspectionPayload: jsonb("inspection_payload").$type<ShotQualityInspection>().notNull(),
    ...qaTimestamps,
  },
  (t) => [index("qa_shot_inspections_shot_idx").on(t.shotId, t.passed)],
);

/**
 * 2. qa_project_inspections — 16-point Project-Level signal & export integrity inspections
 */
export const qaProjectInspections = pgTable("qa_project_inspections", {
  id: uuid("id").primaryKey().defaultRandom(),
  renderJobId: uuid("render_job_id").references(() => postprodRenderJobs.id, {
    onDelete: "set null",
  }),
  videoStorageKey: text("video_storage_key").notNull(),
  passed: boolean("passed").notNull(),
  overallProjectTechnicalScore: real("overall_project_technical_score").notNull(),
  epistemicConfidence: real("epistemic_confidence").notNull(),
  avSyncDriftSec: real("av_sync_drift_sec").notNull().default(0),
  inspectionPayload: jsonb("inspection_payload").$type<ProjectQualityInspection>().notNull(),
  ...qaTimestamps,
});

/**
 * 3. qa_genre_fidelity_evaluations — 100-point Genre Fidelity rubrics, separate confidence & 10 Hard Rejections
 */
export const qaGenreFidelityEvaluations = pgTable(
  "qa_genre_fidelity_evaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    renderJobId: uuid("render_job_id"),
    dnaTemplateId: uuid("dna_template_id"),
    pinnedDnaVersionId: uuid("pinned_dna_version_id"),
    totalNumericScore: real("total_numeric_score").notNull(),
    acceptanceThreshold: real("acceptance_threshold").notNull().default(90),
    overallEpistemicConfidence: real("overall_epistemic_confidence").notNull(),
    isLowConfidence: boolean("is_low_confidence").notNull().default(false),
    hardRejectionCount: integer("hard_rejection_count").notNull().default(0),
    finalVerdict: text("final_verdict").notNull(),
    evaluationPayload: jsonb("evaluation_payload").$type<GenreFidelityEvaluation>().notNull(),
    ...qaTimestamps,
  },
  (t) => [
    // Named explicitly: the generated name is longer than Postgres's 63-character limit, gets
    // truncated, and then shows up as a change on every `pnpm db:push`.
    foreignKey({
      name: "qa_genre_fidelity_evaluations_render_job_id_fk",
      columns: [t.renderJobId],
      foreignColumns: [postprodRenderJobs.id],
    }).onDelete("set null"),
    foreignKey({
      name: "qa_genre_fidelity_evaluations_dna_template_id_fk",
      columns: [t.dnaTemplateId],
      foreignColumns: [videoDnaTemplates.id],
    }).onDelete("set null"),
    foreignKey({
      name: "qa_genre_fidelity_evaluations_pinned_dna_version_id_fk",
      columns: [t.pinnedDnaVersionId],
      foreignColumns: [videoDnaVersions.id],
    }).onDelete("set null"),
  ],
);

/**
 * 4. qa_targeted_corrections — Shot-scoped surgical correction plans preserving approved assets
 */
export const qaTargetedCorrections = pgTable(
  "qa_targeted_corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    evaluationId: uuid("evaluation_id"),
    status: text("status").notNull(),
    preservedShotCount: integer("preserved_shot_count").notNull().default(0),
    affectedShotCount: integer("affected_shot_count").notNull().default(0),
    escalatedShotCount: integer("escalated_shot_count").notNull().default(0),
    planPayload: jsonb("plan_payload").$type<TargetedCorrectionPlan>().notNull(),
    ...qaTimestamps,
  },
  (t) => [
    foreignKey({
      name: "qa_targeted_corrections_evaluation_id_fk",
      columns: [t.evaluationId],
      foreignColumns: [qaGenreFidelityEvaluations.id],
    }).onDelete("set null"),
  ],
);
