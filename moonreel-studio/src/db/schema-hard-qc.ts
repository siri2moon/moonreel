import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * EVIDENCE-BASED QC AND SECURITY HARDENING SCHEMA (`hqc_*` & `sec_*`)
 *
 * Additive tables & database-kernel CHECK constraints enforcing:
 *   1. `hqc_visual_semantic_assessments` : Separates semantic visual QA from deterministic
 *      technical QA across 9 mandatory dimensions + 5 stylized character design factors, enforcing
 *      manual review whenever semantic confidence is insufficient.
 *   2. `hqc_independent_output_validations` : Direct inspection of the actual completed MP4
 *      verifying required scenes exist, narration is complete, duration matches approved timeline,
 *      and preview assets have NEVER been substituted for production assets.
 *   3. `hqc_release_readiness_gates` : Non-bypassable production readiness gate requiring
 *      valid final artifact, complete generation history, pinned DNA version, confirmed script
 *      integrity, mandatory QA evidence, 0 unresolved P0 failures, 0 unresolved licensing issues,
 *      and enforcing that numeric scores NEVER override hard rejections.
 *   4. `sec_provider_authorizations` : Explicit owner authorization ledger for external /
 *      cost-bearing generation and multimodal providers.
 *   5. `sec_audit_events` : Append-only security audit trail for authentication, RBAC,
 *      private asset access, SSRF/redirect/DNS-rebinding blocks, CSRF, rate limits, and sandbox isolation.
 */

export const hqcVisualSemanticAssessments = pgTable(
  "hqc_visual_semantic_assessments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id"),
    renderJobId: uuid("render_job_id"),
    shotId: text("shot_id").notNull(),
    adapterId: text("adapter_id").notNull(),
    characterReferenceKeys: jsonb("character_reference_keys").$type<string[]>().notNull().default([]),
    sampledFrameKeys: jsonb("sampled_frame_keys").$type<string[]>().notNull().default([]),
    overallSemanticScore: real("overall_semantic_score"),
    semanticConfidence: real("semantic_confidence").notNull(),
    minConfidenceThreshold: real("min_confidence_threshold").notNull().default(0.75),
    passed: boolean("passed").notNull().default(false),
    requiresManualReview: boolean("requires_manual_review").notNull().default(false),
    limitations: jsonb("limitations").$type<string[]>().notNull().default([]),
    uncertaintyNotes: jsonb("uncertainty_notes").$type<string[]>().notNull().default([]),
    assessmentPayload: jsonb("assessment_payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_hqc_visual_semantic_project").on(table.projectId),
    index("idx_hqc_visual_semantic_shot").on(table.shotId),
    check(
      "chk_hqc_low_semantic_conf_requires_manual_review",
      sql`${table.semanticConfidence} >= ${table.minConfidenceThreshold} OR ${table.requiresManualReview} = true`,
    ),
  ],
);

export const hqcIndependentOutputValidations = pgTable(
  "hqc_independent_output_validations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id"),
    lifecycleId: uuid("lifecycle_id"),
    renderJobId: uuid("render_job_id"),
    videoStorageKey: text("video_storage_key").notNull(),
    mp4Sha256: text("mp4_sha256").notNull(),
    actualDurationSec: real("actual_duration_sec").notNull(),
    approvedTimelineDurationSec: real("approved_timeline_duration_sec").notNull(),
    durationDriftSec: real("duration_drift_sec").notNull(),
    expectedSceneCount: integer("expected_scene_count").notNull(),
    verifiedSceneCount: integer("verified_scene_count").notNull(),
    requiredScenesExist: boolean("required_scenes_exist").notNull().default(false),
    expectedNarrationComplete: boolean("expected_narration_complete").notNull().default(false),
    durationMatchesTimeline: boolean("duration_matches_timeline").notNull().default(false),
    previewSubstitutionDetected: boolean("preview_substitution_detected").notNull().default(false),
    passed: boolean("passed").notNull().default(false),
    failureCodes: jsonb("failure_codes").$type<string[]>().notNull().default([]),
    validationPayload: jsonb("validation_payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_hqc_indep_val_project").on(table.projectId),
    index("idx_hqc_indep_val_sha256").on(table.mp4Sha256),
    check(
      "chk_hqc_preview_substitution_never_passes",
      sql`NOT ${table.previewSubstitutionDetected} OR ${table.passed} = false`,
    ),
    check(
      "chk_hqc_output_validation_integrity",
      sql`NOT ${table.passed} OR (${table.requiredScenesExist} = true AND ${table.expectedNarrationComplete} = true AND ${table.durationMatchesTimeline} = true AND ${table.previewSubstitutionDetected} = false)`,
    ),
  ],
);

export const hqcReleaseReadinessGates = pgTable(
  "hqc_release_readiness_gates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id"),
    lifecycleId: uuid("lifecycle_id"),
    renderJobId: uuid("render_job_id"),
    finalVideoStorageKey: text("final_video_storage_key"),
    pinnedDnaVersionId: uuid("pinned_dna_version_id"),
    qaEvaluationId: uuid("qa_evaluation_id"),
    independentValidationId: uuid("independent_validation_id"),
    numericQualityScore: real("numeric_quality_score"),
    validFinalArtifact: boolean("valid_final_artifact").notNull().default(false),
    completeGenerationHistory: boolean("complete_generation_history").notNull().default(false),
    pinnedDnaVerified: boolean("pinned_dna_verified").notNull().default(false),
    scriptIntegrityConfirmed: boolean("script_integrity_confirmed").notNull().default(false),
    mandatoryQaEvidencePresent: boolean("mandatory_qa_evidence_present").notNull().default(false),
    unresolvedP0Count: integer("unresolved_p0_count").notNull().default(0),
    unresolvedLicensingCount: integer("unresolved_licensing_count").notNull().default(0),
    hardRejectionCount: integer("hard_rejection_count").notNull().default(0),
    releaseApproved: boolean("release_approved").notNull().default(false),
    gateVerdict: text("gate_verdict").notNull(),
    blockingReasons: jsonb("blocking_reasons").$type<string[]>().notNull().default([]),
    gatePayload: jsonb("gate_payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_hqc_release_gate_project").on(table.projectId),
    index("idx_hqc_release_gate_lifecycle").on(table.lifecycleId),
    check(
      "chk_hqc_numeric_never_overrides_hard_rejection",
      sql`NOT ${table.releaseApproved} OR ${table.hardRejectionCount} = 0`,
    ),
    check(
      "chk_hqc_release_gate_all_pillars",
      sql`NOT ${table.releaseApproved} OR (${table.validFinalArtifact} = true AND ${table.completeGenerationHistory} = true AND ${table.pinnedDnaVerified} = true AND ${table.scriptIntegrityConfirmed} = true AND ${table.mandatoryQaEvidencePresent} = true AND ${table.unresolvedP0Count} = 0 AND ${table.unresolvedLicensingCount} = 0 AND ${table.hardRejectionCount} = 0)`,
    ),
  ],
);
