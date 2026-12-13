import { boolean, integer, jsonb, pgEnum, pgTable, real, text, timestamp, uuid, index } from "drizzle-orm/pg-core";
import type {
  AnalyzedShot,
  EvidenceItem,
  HierarchicalGenreClassification,
  MultiReferenceStudyRecord,
  PipelineStageProgress,
  ProductionRecipe,
  ReferenceAnalysisRecord,
} from "@/lib/video-intelligence/schema";
import type { VideoDna } from "@/lib/contracts/universal-studio";

export const viInputSourceEnum = pgEnum("vi_input_source", [
  "local_upload",
  "public_url",
  "videomd_import",
  "moonreel_video",
]);

export const viAnalysisStatusEnum = pgEnum("vi_analysis_status", ["queued", "analyzing", "ready", "failed"]);

export const viDnaApprovalStatusEnum = pgEnum("vi_dna_approval_status", ["draft", "approved", "archived"]);

const viTimestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const viTaxonomyNodes = pgTable(
  "vi_taxonomy_nodes",
  {
    slug: text("slug").primaryKey(),
    axis: text("axis").notNull(),
    parentSlug: text("parent_slug"),
    labelEn: text("label_en").notNull(),
    labelVi: text("label_vi").notNull(),
    descriptionEn: text("description_en").notNull().default(""),
    descriptionVi: text("description_vi").notNull().default(""),
    isStarter: boolean("is_starter").notNull().default(false),
    isUserConfirmed: boolean("is_user_confirmed").notNull().default(false),
    ...viTimestamps,
  },
  (t) => [index("idx_vi_taxonomy_nodes_axis").on(t.axis)],
);

export const viReferenceAnalyses = pgTable(
  "vi_reference_analyses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    inputSource: viInputSourceEnum("input_source").notNull(),
    sourceUrl: text("source_url"),
    moonreelProjectId: uuid("moonreel_project_id"),
    videoStorageKey: text("video_storage_key"),
    storyboardStorageKey: text("storyboard_storage_key"),
    videomdStorageKey: text("videomd_storage_key"),
    sha256: text("sha256").notNull(),
    status: viAnalysisStatusEnum("status").notNull().default("queued"),
    error: text("error"),
    processingTimeMs: real("processing_time_ms").notNull().default(0),
    stages: jsonb("stages").$type<PipelineStageProgress[]>().notNull().default([]),
    mediaInfo: jsonb("media_info").$type<ReferenceAnalysisRecord["mediaInfo"]>(),
    shots: jsonb("shots").$type<AnalyzedShot[]>().notNull().default([]),
    speech: jsonb("speech").$type<ReferenceAnalysisRecord["speech"]>(),
    audioSummary: jsonb("audio_summary").$type<ReferenceAnalysisRecord["audioSummary"]>(),
    evidenceLedger: jsonb("evidence_ledger").$type<EvidenceItem[]>().notNull().default([]),
    classification: jsonb("classification").$type<HierarchicalGenreClassification>(),
    recipe: jsonb("recipe").$type<ProductionRecipe>(),
    videomdText: text("videomd_text").notNull().default(""),
    unsupportedCapabilities: jsonb("unsupported_capabilities")
      .$type<ReferenceAnalysisRecord["unsupportedCapabilities"]>()
      .notNull()
      .default([]),
    savedDnaId: uuid("saved_dna_id"),
    ...viTimestamps,
  },
  (t) => [
    index("idx_vi_reference_analyses_sha256").on(t.sha256),
    index("idx_vi_reference_analyses_created").on(t.createdAt.desc()),
  ],
);

export const viMultiReferenceStudies = pgTable("vi_multi_reference_studies", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  referenceIds: uuid("reference_ids").array().notNull(),
  payload: jsonb("payload").$type<MultiReferenceStudyRecord>().notNull(),
  ...viTimestamps,
});

export const viVideoDnaLibrary = pgTable("vi_video_dna_library", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  version: integer("version").notNull().default(1),
  status: viDnaApprovalStatusEnum("status").notNull().default("draft"),
  sourceAnalysisId: uuid("source_analysis_id"),
  sourceStudyId: uuid("source_study_id"),
  dnaPayload: jsonb("dna_payload").$type<VideoDna>().notNull(),
  recipePayload: jsonb("recipe_payload").$type<ProductionRecipe>(),
  classificationPayload: jsonb("classification_payload").$type<HierarchicalGenreClassification>(),
  sanitizationVerified: boolean("sanitization_verified").notNull().default(true),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  ...viTimestamps,
});
