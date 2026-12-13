import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * DEEP VIDEO INTELLIGENCE DATABASE SCHEMA
 *
 * Additive tables for:
 *  1. `dvi_deep_semantic_analyses` — Multimodal semantic analysis, 17-domain Deep Video DNA extraction,
 *     strict multi-axis blind/assisted classification, microstyle recognition, and executable recipes.
 *  2. `dvi_taxonomy_compatibility_edges` — Stable canonical taxonomy graph edges enforcing zero cross-axis
 *     conflation (visual medium is NEVER equivalent to content genre).
 *  3. `dvi_discovered_microstyles` — Open-set unknown microstyle discovery & owner approval ledger.
 *  4. `dvi_real_benchmark_evaluations` — Separate tuning/holdout real-video benchmark evaluations with
 *     hard SQL prohibition against reporting synthetic visual-family runs as real-world genre accuracy.
 */

export const viDeepSemanticAnalyses = pgTable(
  "dvi_deep_semantic_analyses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    referenceAnalysisId: uuid("reference_analysis_id"),
    videoSha256: text("video_sha256").notNull(),
    blindMode: boolean("blind_mode").notNull().default(false),
    adapterId: text("adapter_id").notNull(),
    executionMode: text("execution_mode").notNull(),
    fallbackReason: text("fallback_reason"),
    paidApiUsed: boolean("paid_api_used").notNull().default(false),
    paidApiExplicitlyAuthorized: boolean("paid_api_explicitly_authorized").notNull().default(false),
    deepDna17Domains: jsonb("deep_dna_17_domains").notNull(),
    strictTaxonomyResult: jsonb("strict_taxonomy_result").notNull(),
    microstyleRecognition: jsonb("microstyle_recognition").notNull(),
    executableRecipe: jsonb("executable_recipe").notNull(),
    metadataHintAudit: jsonb("metadata_hint_audit").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("idx_vi_deep_semantic_sha256").on(t.videoSha256),
    index("idx_vi_deep_semantic_ref").on(t.referenceAnalysisId),
    check(
      "chk_vi_paid_multimodal_explicit_opt_in",
      sql`${t.paidApiUsed} = false OR ${t.paidApiExplicitlyAuthorized} = true`,
    ),
    check(
      "chk_vi_execution_mode_valid",
      sql`${t.executionMode} IN ('FULL_VIDEO_MULTIMODAL', 'KEYFRAME_SEQUENCE_PLUS_TRANSCRIPT_FALLBACK', 'LOCAL_FORENSIC_MULTIMODAL')`,
    ),
  ],
);

export const viTaxonomyCompatibilityEdges = pgTable(
  "dvi_taxonomy_compatibility_edges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceNodeId: text("source_node_id").notNull(),
    sourceAxis: text("source_axis").notNull(),
    targetNodeId: text("target_node_id").notNull(),
    targetAxis: text("target_axis").notNull(),
    relationType: text("relation_type").notNull(),
    isApproved: boolean("is_approved").notNull().default(true),
    rationale: text("rationale").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("uq_vi_taxonomy_edge").on(t.sourceNodeId, t.targetNodeId, t.relationType),
    check(
      "chk_vi_no_cross_axis_genre_conflation",
      sql`NOT (${t.relationType} IN ('EQUIVALENT_GENRE', 'COMPATIBLE_CONTENT_GENRE', 'PARENT_OF_GENRE') AND ${t.sourceAxis} LIKE 'VISUAL_%') AND NOT (${t.relationType} IN ('EQUIVALENT_GENRE', 'COMPATIBLE_CONTENT_GENRE', 'PARENT_OF_GENRE') AND ${t.targetAxis} LIKE 'VISUAL_%')`,
    ),
  ],
);

export const viDiscoveredMicrostyles = pgTable(
  "dvi_discovered_microstyles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    proposedTaxonomyId: text("proposed_taxonomy_id").notNull().unique(),
    proposedSlug: text("proposed_slug").notNull().unique(),
    labelEn: text("label_en").notNull(),
    labelVi: text("label_vi").notNull(),
    parentVisualMediumId: text("parent_visual_medium_id").notNull(),
    status: text("status").notNull().default("DISCOVERED_PENDING_APPROVAL"),
    confidence: real("confidence").notNull(),
    featureSignature: jsonb("feature_signature").notNull(),
    distinguishingTraits: jsonb("distinguishing_traits").notNull(),
    evidenceTimestamps: jsonb("evidence_timestamps").notNull(),
    supportingKeyframes: jsonb("supporting_keyframes").notNull().default(sql`'[]'::jsonb`),
    sourceVideoSha256: text("source_video_sha256").notNull(),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "chk_vi_discovered_microstyle_status",
      sql`${t.status} IN ('DISCOVERED_PENDING_APPROVAL', 'APPROVED', 'REJECTED')`,
    ),
    check(
      "chk_vi_discovered_microstyle_approved_ts",
      sql`${t.status} <> 'APPROVED' OR ${t.approvedAt} IS NOT NULL`,
    ),
  ],
);

export const viRealBenchmarkEvaluations = pgTable(
  "dvi_real_benchmark_evaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    corpusName: text("corpus_name").notNull(),
    datasetSplit: text("dataset_split").notNull(),
    isSyntheticCorpus: boolean("is_synthetic_corpus").notNull().default(false),
    reportedAsRealWorldGenreAccuracy: boolean("reported_as_real_world_genre_accuracy")
      .notNull()
      .default(true),
    blindModeEnforced: boolean("blind_mode_enforced").notNull().default(true),
    sampleCount: real("sample_count").notNull(),
    primaryGenreAccuracy: real("primary_genre_accuracy"),
    subgenreAccuracy: real("subgenre_accuracy"),
    visualMediumAccuracy: real("visual_medium_accuracy").notNull(),
    microstyleAccuracy: real("microstyle_accuracy"),
    unknownAbstentionAccuracy: real("unknown_abstention_accuracy"),
    providerFeasibilityAccuracy: real("provider_feasibility_accuracy"),
    confusionMatrix: jsonb("confusion_matrix").notNull(),
    sampleResults: jsonb("sample_results").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "chk_vi_benchmark_split_valid",
      sql`${t.datasetSplit} IN ('REAL_TUNING', 'REAL_HOLDOUT', 'SYNTHETIC_TECHNICAL_REGRESSION')`,
    ),
    check(
      "chk_vi_never_report_synthetic_as_real_genre_accuracy",
      sql`NOT (${t.isSyntheticCorpus} = true AND ${t.reportedAsRealWorldGenreAccuracy} = true)`,
    ),
  ],
);
