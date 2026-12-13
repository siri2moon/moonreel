import {
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  index,
  foreignKey,
} from "drizzle-orm/pg-core";
import { niches, projects } from "./schema";
import type {
  NicheChannelDnaProfile,
  ProjectDnaOverrides,
  ReusableStylePresetPayload,
  SixteenLayerVideoDna,
} from "@/lib/video-dna/schema";
import type { ProviderCapabilities } from "@/lib/contracts/universal-studio";

export const dnaLifecycleStatusEnum = pgEnum("dna_lifecycle_status", [
  "DRAFT",
  "ANALYZED",
  "PENDING_REVIEW",
  "APPROVED",
  "ACTIVE",
  "DEPRECATED",
  "ARCHIVED",
]);

export const dnaMaturityEnum = pgEnum("dna_maturity_level", ["EXPERIMENTAL", "APPROVED_PRODUCTION"]);

export const dnaHierarchyLevelEnum = pgEnum("dna_hierarchy_level", ["GENRE", "SUBGENRE", "STYLE"]);

export const dnaEvalVerdictEnum = pgEnum("dna_eval_verdict", ["ACCEPTED", "REJECTED", "NEEDS_REVISION"]);

const dnaTimestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** 1. video_references — Canonical registry of reference videos (links seamlessly with vi_reference_analyses). */
export const videoReferences = pgTable("video_references", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  sha256: text("sha256").notNull(),
  inputSource: text("input_source").notNull().default("local_upload"),
  storageKey: text("storage_key"),
  sourceUrl: text("source_url"),
  aspectRatio: text("aspect_ratio").notNull().default("9:16"),
  durationSec: real("duration_sec").notNull().default(0),
  analysisId: uuid("analysis_id"),
  ...dnaTimestamps,
});

/** 3. genre_taxonomies — Hierarchical genre definitions with EXPERIMENTAL vs APPROVED_PRODUCTION maturity. */
export const genreTaxonomies = pgTable("genre_taxonomies", {
  slug: text("slug").primaryKey(),
  axis: text("axis").notNull().default("mainGenre"),
  parentSlug: text("parent_slug"),
  labelEn: text("label_en").notNull(),
  labelVi: text("label_vi").notNull(),
  descriptionEn: text("description_en").notNull().default(""),
  descriptionVi: text("description_vi").notNull().default(""),
  maturity: dnaMaturityEnum("maturity").notNull().default("APPROVED_PRODUCTION"),
  isSystemStarter: boolean("is_system_starter").notNull().default(false),
  ...dnaTimestamps,
});

/** 8. style_presets — Reusable visual style presets separated from narrative genre definitions. */
export const stylePresets = pgTable("style_presets", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  nameEn: text("name_en").notNull(),
  nameVi: text("name_vi").notNull(),
  descriptionEn: text("description_en").notNull().default(""),
  descriptionVi: text("description_vi").notNull().default(""),
  visualFamilySlug: text("visual_family_slug").notNull(),
  payload: jsonb("payload").$type<ReusableStylePresetPayload>().notNull(),
  isSystemStarter: boolean("is_system_starter").notNull().default(false),
  ...dnaTimestamps,
});

/** 4. video_dna_templates — Master Video DNA Template entity supporting inheritance & hybrid presets. */
export const videoDnaTemplates = pgTable(
  "video_dna_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    hierarchyLevel: dnaHierarchyLevelEnum("hierarchy_level").notNull().default("STYLE"),
    parentTemplateId: uuid("parent_template_id"),
    genreSlug: text("genre_slug").notNull(),
    subgenreSlug: text("subgenre_slug"),
    stylePresetId: uuid("style_preset_id").references(() => stylePresets.id, { onDelete: "set null" }),
    secondaryStylePresetId: uuid("secondary_style_preset_id"),
    hybridBlendRatio: real("hybrid_blend_ratio").notNull().default(0.5),
    maturity: dnaMaturityEnum("maturity").notNull().default("EXPERIMENTAL"),
    lifecycleStatus: dnaLifecycleStatusEnum("lifecycle_status").notNull().default("DRAFT"),
    activeVersionId: uuid("active_version_id"),
    latestVersionNumber: integer("latest_version_number").notNull().default(1),
    ...dnaTimestamps,
  },
  (t) => [
    index("idx_dna_templates_genre").on(t.genreSlug, t.lifecycleStatus),
    // Named explicitly: the generated name is longer than Postgres's 63-character limit, gets
    // truncated, and then shows up as a change on every `pnpm db:push`.
    foreignKey({
      name: "video_dna_templates_secondary_style_preset_id_fk",
      columns: [t.secondaryStylePresetId],
      foreignColumns: [stylePresets.id],
    }).onDelete("set null"),
  ],
);

/** 5. video_dna_versions — Immutable versioned 16-layer DNA snapshots. */
export const videoDnaVersions = pgTable(
  "video_dna_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => videoDnaTemplates.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    lifecycleStatus: dnaLifecycleStatusEnum("lifecycle_status").notNull().default("DRAFT"),
    sixteenLayers: jsonb("sixteen_layers").$type<SixteenLayerVideoDna>().notNull(),
    parentVersionId: uuid("parent_version_id"),
    changeSummary: text("change_summary").notNull().default("Initial version"),
    isCandidateRevision: boolean("is_candidate_revision").notNull().default(false),
    sourceEvaluationId: uuid("source_evaluation_id"),
    checksumSha256: text("checksum_sha256").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedBy: text("approved_by"),
    ...dnaTimestamps,
  },
  (t) => [uniqueIndex("video_dna_versions_tpl_ver_uq").on(t.templateId, t.versionNumber)],
);

/** 6. video_dna_reference_links — Links DNA templates/versions to source reference videos & analyses. */
export const videoDnaReferenceLinks = pgTable(
  "video_dna_reference_links",
  {
    templateId: uuid("template_id")
      .notNull()
      .references(() => videoDnaTemplates.id, { onDelete: "cascade" }),
    referenceId: uuid("reference_id")
      .notNull()
      .references(() => videoReferences.id, { onDelete: "cascade" }),
    dnaVersionId: uuid("dna_version_id"),
    analysisId: uuid("analysis_id"),
    linkRole: text("link_role").notNull().default("primary"),
    weight: real("weight").notNull().default(1.0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.templateId, t.referenceId] }),
    foreignKey({
      name: "video_dna_reference_links_dna_version_id_fk",
      columns: [t.dnaVersionId],
      foreignColumns: [videoDnaVersions.id],
    }).onDelete("set null"),
  ],
);

/** 7. production_recipes — Executable provider-neutral recipes compiled per DNA version. */
export const productionRecipes = pgTable("production_recipes", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateId: uuid("template_id")
    .notNull()
    .references(() => videoDnaTemplates.id, { onDelete: "cascade" }),
  dnaVersionId: uuid("dna_version_id")
    .notNull()
    .references(() => videoDnaVersions.id, { onDelete: "cascade" }),
  workflowMode: text("workflow_mode").notNull().default("muse_keyframe_first"),
  storyboardBlueprint: jsonb("storyboard_blueprint").$type<Record<string, unknown>>().notNull(),
  compilationRules: jsonb("compilation_rules").$type<Record<string, unknown>>().notNull(),
  museCompatibilityScore: real("muse_compatibility_score").notNull().default(85),
  ...dnaTimestamps,
});

/** 9. prompt_templates — Versioned provider-specific prompt compiler templates. */
export const promptTemplates = pgTable(
  "prompt_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    version: integer("version").notNull().default(1),
    providerId: text("provider_id").notNull().default("muse2api"),
    stage: text("stage").notNull(), // storyboard | keyframe | video_i2v | voiceover
    templateBody: text("template_body").notNull(),
    negativeRules: jsonb("negative_rules").$type<string[]>().notNull().default([]),
    isActive: boolean("is_active").notNull().default(true),
    ...dnaTimestamps,
  },
  (t) => [uniqueIndex("prompt_templates_slug_ver_uq").on(t.slug, t.version)],
);

/** 10. asset_bibles — References existing MoonReel `characters` (zero duplication) + environments, props & brand assets. */
export const assetBibles = pgTable("asset_bibles", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  nicheId: uuid("niche_id").references(() => niches.id, { onDelete: "set null" }),
  templateId: uuid("template_id").references(() => videoDnaTemplates.id, { onDelete: "set null" }),
  characterIds: uuid("character_ids").array().notNull(),
  environments: jsonb("environments")
    .$type<{ tag: string; name: string; descriptor: string; lightingDirection: string }[]>()
    .notNull()
    .default([]),
  props: jsonb("props")
    .$type<{ tag: string; name: string; descriptor: string; scaleAnchor: string }[]>()
    .notNull()
    .default([]),
  brandAssets: jsonb("brand_assets").$type<NicheChannelDnaProfile["brandAssets"]>(),
  ...dnaTimestamps,
});

/** 11. provider_capabilities — Persisted provider capability profiles for runtime compatibility checks. */
export const providerCapabilitiesTable = pgTable("provider_capabilities", {
  providerId: text("provider_id").primaryKey(),
  displayName: text("display_name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  isEnabled: boolean("is_enabled").notNull().default(true),
  capabilities: jsonb("capabilities").$type<ProviderCapabilities>().notNull(),
  ...dnaTimestamps,
});

/** Niche Integration (Section 5): Extends existing `niches` into full Channel DNA Profiles without breaking v0.7.0 columns. */
export const nicheDnaProfiles = pgTable(
  "niche_dna_profiles",
  {
    nicheId: uuid("niche_id")
      .primaryKey()
      .references(() => niches.id, { onDelete: "cascade" }),
    defaultTemplateId: uuid("default_template_id"),
    compatibleTemplateIds: uuid("compatible_template_ids").array().notNull(),
    defaultGenreSlug: text("default_genre_slug").notNull().default("education"),
    defaultStylePresetId: uuid("default_style_preset_id").references(() => stylePresets.id, {
      onDelete: "set null",
    }),
    defaultProductionWorkflow: text("default_production_workflow").notNull().default("muse_keyframe_first"),
    brandAssets: jsonb("brand_assets").$type<NicheChannelDnaProfile["brandAssets"]>().notNull(),
    defaultProviderId: text("default_provider_id").notNull().default("muse2api"),
    customMotionRestrictions: jsonb("custom_motion_restrictions")
      .$type<NicheChannelDnaProfile["customMotionRestrictions"]>()
      .notNull(),
    defaultQualityThresholds: jsonb("default_quality_thresholds")
      .$type<NicheChannelDnaProfile["defaultQualityThresholds"]>()
      .notNull(),
    ...dnaTimestamps,
  },
  (t) => [
    foreignKey({
      name: "niche_dna_profiles_default_template_id_fk",
      columns: [t.defaultTemplateId],
      foreignColumns: [videoDnaTemplates.id],
    }).onDelete("set null"),
  ],
);

/** Project Version Pinning (Section 3): Projects pin the exact immutable approved DNA version used for production. */
export const projectDnaBindings = pgTable("project_dna_bindings", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  templateId: uuid("template_id")
    .notNull()
    .references(() => videoDnaTemplates.id, { onDelete: "restrict" }),
  pinnedVersionId: uuid("pinned_version_id")
    .notNull()
    .references(() => videoDnaVersions.id, { onDelete: "restrict" }),
  pinnedVersionNumber: integer("pinned_version_number").notNull(),
  projectOverrides: jsonb("project_overrides").$type<ProjectDnaOverrides>().notNull(),
  resolvedDnaSnapshot: jsonb("resolved_dna_snapshot").$type<SixteenLayerVideoDna>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 12. production_runs — Executable DNA-to-Storyboard-to-Prompts-to-Video production runs. */
export const productionRuns = pgTable("production_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  nicheId: uuid("niche_id").references(() => niches.id, { onDelete: "set null" }),
  templateId: uuid("template_id")
    .notNull()
    .references(() => videoDnaTemplates.id, { onDelete: "restrict" }),
  pinnedVersionId: uuid("pinned_version_id")
    .notNull()
    .references(() => videoDnaVersions.id, { onDelete: "restrict" }),
  providerId: text("provider_id").notNull().default("muse2api"),
  promptTemplateSlug: text("prompt_template_slug").notNull().default("muse-keyframe-i2v"),
  promptVersion: integer("prompt_version").notNull().default(1),
  ideaOrScript: text("idea_or_script").notNull(),
  resolvedDna: jsonb("resolved_dna").$type<SixteenLayerVideoDna>().notNull(),
  storyboard: jsonb("storyboard")
    .$type<
      {
        sceneIndex: number;
        beatRole: string;
        durationSec: number;
        narration: string;
        visualComposition: string;
        cameraMove: string;
        continuesPrevious: boolean;
      }[]
    >()
    .notNull()
    .default([]),
  compiledPrompts: jsonb("compiled_prompts")
    .$type<
      {
        sceneIndex: number;
        providerId: string;
        keyframePrompt: string;
        motionPrompt: string;
        negativePrompt: string;
        appliedRules: string[];
      }[]
    >()
    .notNull()
    .default([]),
  outputVideoKey: text("output_video_key"),
  status: text("status").notNull().default("completed"), // planned | producing | completed | accepted | rejected | failed
  ...dnaTimestamps,
});

/** 13. quality_evaluations — Stores DNA comparison evaluations, accepted/rejected feedback & candidate revisions. */
export const qualityEvaluations = pgTable(
  "quality_evaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productionRunId: uuid("production_run_id")
      .notNull()
      .references(() => productionRuns.id, { onDelete: "cascade" }),
    templateId: uuid("template_id")
      .notNull()
      .references(() => videoDnaTemplates.id, { onDelete: "cascade" }),
    templateVersionId: uuid("template_version_id").notNull(),
    templateVersionNumber: integer("template_version_number").notNull(),
    providerId: text("provider_id").notNull(),
    promptVersion: integer("prompt_version").notNull().default(1),
    verdict: dnaEvalVerdictEnum("verdict").notNull(),
    failureType: text("failure_type"),
    overallDnaAlignmentScore: real("overall_dna_alignment_score").notNull(),
    antiCloneOriginalityPassed: boolean("anti_clone_originality_passed").notNull().default(true),
    layerScores: jsonb("layer_scores").$type<Record<string, number | "UNKNOWN" | "NOT_EVALUATED">>().notNull(),
    qualityMeasurements: jsonb("quality_measurements").$type<Record<string, unknown>>().notNull(),
    ownerFeedback: text("owner_feedback").notNull().default(""),
    proposedImprovements: jsonb("proposed_improvements").$type<string[]>().notNull().default([]),
    candidateRevisionVersionId: uuid("candidate_revision_version_id"),
    ...dnaTimestamps,
  },
  (t) => [
    foreignKey({
      name: "quality_evaluations_template_version_id_fk",
      columns: [t.templateVersionId],
      foreignColumns: [videoDnaVersions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "quality_evaluations_candidate_revision_version_id_fk",
      columns: [t.candidateRevisionVersionId],
      foreignColumns: [videoDnaVersions.id],
    }).onDelete("set null"),
  ],
);
