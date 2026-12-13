import {
  boolean,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  index,
  foreignKey,
} from "drizzle-orm/pg-core";
import { characters, niches, projects } from "./schema";
import { videoDnaTemplates, videoDnaVersions } from "./schema-dna";
import type {
  AudioCueTimestamp,
  CinematicFilmPackage,
  DirectorProductionSession,
  HandDrawnShotSpec,
  MultiLevelTimeline,
  ShotAssetContinuityState,
  StickmanStylePreset,
  UniversalConsistencyAsset,
} from "@/lib/director/schema";

export const directorProductionModeEnum = pgEnum("director_production_mode", [
  "FAST_MODE",
  "STANDARD_MODE",
  "CINEMATIC_MODE",
  "REFERENCE_MODE",
  "SCRIPT_LOCK_MODE",
]);

export const directorStyleEngineEnum = pgEnum("director_style_engine", [
  "STICKMAN_ENGINE",
  "HAND_DRAWN_ENGINE",
  "CINEMATIC_FILM_ENGINE",
  "CODE_PRODUCTION_ENGINE",
]);

export const directorAssetTypeEnum = pgEnum("director_asset_type", ["CHARACTER", "ENVIRONMENT", "PROP"]);

const directorTimestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/**
 * 1. director_stickman_styles — Dynamic & versioned Stickman Style Engine presets
 * (20 extracted catalogue styles from kaomei/stickman-video-director + hybrid & custom styles).
 */
export const directorStickmanStyles = pgTable(
  "director_stickman_styles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    styleId: text("style_id").notNull(),
    slug: text("slug").notNull(),
    version: integer("version").notNull().default(1),
    engineGroup: text("engine_group").notNull().default("MODEL_ENGINE_A"),
    isSystemCatalogue: boolean("is_system_catalogue").notNull().default(true),
    parentStyleIds: text("parent_style_ids").array().notNull().default([]),
    nameEn: text("name_en").notNull(),
    nameVi: text("name_vi").notNull(),
    payload: jsonb("payload").$type<StickmanStylePreset>().notNull(),
    ...directorTimestamps,
  },
  (t) => [uniqueIndex("director_stickman_styles_slug_ver_uq").on(t.slug, t.version)],
);

/**
 * 2. director_consistency_assets — Universal Asset Consistency Registry (@char_*, @env_*, @prop_*).
 * Links optionally to existing MoonReel `characters.id` without duplicating character tables!
 */
export const directorConsistencyAssets = pgTable(
  "director_consistency_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    canonicalTag: text("canonical_tag").notNull().unique(),
    assetType: directorAssetTypeEnum("asset_type").notNull(),
    linkedCharacterId: uuid("linked_character_id"),
    name: text("name").notNull(),
    canonicalDescription: text("canonical_description").notNull(),
    versionNumber: integer("version_number").notNull().default(1),
    payload: jsonb("payload").$type<UniversalConsistencyAsset>().notNull(),
    ...directorTimestamps,
  },
  (t) => [
    // Named explicitly: the generated name is longer than Postgres's 63-character limit, gets
    // truncated, and then shows up as a change on every `pnpm db:push`.
    foreignKey({
      name: "director_consistency_assets_linked_character_id_fk",
      columns: [t.linkedCharacterId],
      foreignColumns: [characters.id],
    }).onDelete("set null"),
  ],
);

/**
 * 3. director_sessions — Unified 12-stage Universal Film Director session & 5-tier timeline state.
 * Links directly to MoonReel `projects`, `niches`, and `video_dna_templates` / `video_dna_versions`.
 */
export const directorSessions = pgTable(
  "director_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    nicheId: uuid("niche_id").references(() => niches.id, { onDelete: "set null" }),
    genreSlug: text("genre_slug").notNull().default("education"),
    dnaTemplateId: uuid("dna_template_id").references(() => videoDnaTemplates.id, {
      onDelete: "set null",
    }),
    pinnedDnaVersionId: uuid("pinned_dna_version_id"),
    productionMode: directorProductionModeEnum("production_mode").notNull().default("STANDARD_MODE"),
    styleEngine: directorStyleEngineEnum("style_engine").notNull().default("STICKMAN_ENGINE"),
    selectedStickmanStyleId: text("selected_stickman_style_id"),
    providerId: text("provider_id").notNull().default("muse2api"),
    scriptInputLevel: text("script_input_level").notNull().default("L3_COMPLETE_SCRIPT"),
    creativeBriefInput: text("creative_brief_input").notNull(),
    validatedScriptText: text("validated_script_text").notNull(),
    isScriptLocked: boolean("is_script_locked").notNull().default(false),
    lockedScriptSha256: text("locked_script_sha256"),
    audioCueTimestamps: jsonb("audio_cue_timestamps").$type<AudioCueTimestamp[]>().notNull().default([]),
    currentStage: text("current_stage").notNull().default("REVIEW"),
    productionApproved: boolean("production_approved").notNull().default(false),
    cinematicPackage: jsonb("cinematic_package").$type<CinematicFilmPackage | null>(),
    handDrawnShots: jsonb("hand_drawn_shots").$type<HandDrawnShotSpec[]>().notNull().default([]),
    timeline: jsonb("timeline").$type<MultiLevelTimeline>().notNull(),
    sessionPayload: jsonb("session_payload").$type<DirectorProductionSession>().notNull(),
    masterPreviewVideoKey: text("master_preview_video_key"),
    ...directorTimestamps,
  },
  (t) => [
    index("idx_director_sessions_project").on(t.projectId, t.productionMode),
    foreignKey({
      name: "director_sessions_pinned_dna_version_id_fk",
      columns: [t.pinnedDnaVersionId],
      foreignColumns: [videoDnaVersions.id],
    }).onDelete("set null"),
  ],
);

/**
 * 4. director_asset_state_ledger — Per-shot continuity state tracking for costumes, props,
 * locations, physical conditions, and 180-degree screen direction.
 */
export const directorAssetStateLedger = pgTable(
  "director_asset_state_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => directorSessions.id, { onDelete: "cascade" }),
    shotId: text("shot_id").notNull(),
    shotIndex: integer("shot_index").notNull(),
    assetId: uuid("asset_id").notNull(),
    canonicalTag: text("canonical_tag").notNull(),
    stateSnapshot: jsonb("state_snapshot").$type<ShotAssetContinuityState>().notNull(),
    continuityValid: boolean("continuity_valid").notNull().default(true),
    ...directorTimestamps,
  },
  (t) => [
    index("idx_director_state_ledger_session").on(t.sessionId, t.shotIndex),
    foreignKey({
      name: "director_asset_state_ledger_asset_id_fk",
      columns: [t.assetId],
      foreignColumns: [directorConsistencyAssets.id],
    }).onDelete("cascade"),
  ],
);

/**
 * 5. director_code_renders — Audit ledger of sandboxed deterministic code-based renders
 * (SVG, HTML/Canvas, Motion Graphics, Remotion compositions) & untrusted metadata rejections.
 */
export const directorCodeRenders = pgTable("director_code_renders", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: uuid("session_id").references(() => directorSessions.id, { onDelete: "set null" }),
  shotId: text("shot_id").notNull(),
  technology: text("technology").notNull(),
  provenance: text("provenance").notNull(),
  sandboxPassed: boolean("sandbox_passed").notNull().default(true),
  executionTimeMs: real("execution_time_ms").notNull().default(0),
  memoryLimitMb: integer("memory_limit_mb").notNull().default(192),
  artifactStorageKey: text("artifact_storage_key"),
  securityAuditNote: text("security_audit_note").notNull().default(""),
  ...directorTimestamps,
});
