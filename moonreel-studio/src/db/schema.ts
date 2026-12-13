import { relations, sql } from "drizzle-orm";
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
} from "drizzle-orm/pg-core";

export const aspectRatioEnum = pgEnum("aspect_ratio", ["9:16", "16:9"]);

/**
 * "story": a narrated script, one clip per line. "ambient": a looping background for a
 * soundtrack the user uploads; scenes carry only a short shot note, nothing is spoken.
 * "wordless": a story told by pictures alone (visual parables for Reels and Shorts); scenes
 * carry a shot note, nothing is spoken and there are no subtitles.
 * "song": a music video. The AI writes the lyrics and a style prompt the user pastes into a
 * music generator (Suno…); the song they upload plays over the clips, one scene per lyric part.
 * "dialogue": the characters talk on screen in their own voices, no narrator. Each scene's
 * narration holds its lines as "Name: words", one per line, and Muse speaks them in the clip.
 */
export const nicheFormatEnum = pgEnum("niche_format", ["story", "ambient", "wordless", "song", "dialogue"]);

export const referenceStatusEnum = pgEnum("reference_status", [
  "none",
  "generating",
  "ready",
  "failed",
]);

export const projectStatusEnum = pgEnum("project_status", [
  "scripting",
  "script_ready",
  "producing",
  "rendering",
  "done",
  "failed",
]);

export const postsStatusEnum = pgEnum("posts_status", ["none", "writing", "ready", "failed"]);

/** Ready-to-paste captions for each platform, written after the video is rendered. */
export type SocialPosts = {
  youtube: {
    title: string;
    description: string;
    tags: string[];
    /** Chapter start in seconds, measured on the rendered video. Empty for vertical videos. */
    chapters: { start: number; title: string }[];
  };
  tiktok: { caption: string };
  instagram: { caption: string };
  facebook: { caption: string };
};

/**
 * A reel posted from MoonReel to Facebook or Instagram, for a vertical video or a Short.
 * Facebook schedules reels itself; Instagram cannot, so MoonReel holds an Instagram reel
 * ("scheduled") and uploads it at `publishAt`.
 */
export type ReelPost = {
  status: "uploading" | "scheduled" | "published" | "failed";
  caption: string;
  /** ISO time it goes public; null posts it right away. */
  publishAt: string | null;
  /** The platform's id for the reel (Instagram: its media container) once the upload has started. */
  videoId: string | null;
  error: string | null;
  /** Something that went wrong without stopping the reel, e.g. the cover image was not set. */
  note?: string | null;
};

export const thumbnailStatusEnum = pgEnum("thumbnail_status", ["none", "drawing", "ready", "failed"]);

/** What the thumbnail shows. The look (template, accent, brand) comes from the niche. */
export type ThumbnailSpec = {
  /** Headline; words wrapped in *stars* are drawn in the accent colour. */
  text: string;
  /** English description of the background image Muse draws. */
  prompt: string;
  /** "ai": a dedicated Muse image; "scene": the keyframe of `scene`. */
  background: "ai" | "scene";
  /** 1-based scene whose keyframe is used for "scene", and as the fallback when Muse declines. */
  scene: number;
  basePath: string | null;
  path: string | null;
  /** Set when the background fell back to a keyframe, with Muse's reason. */
  note: string | null;
};

/** Render state of one Short. */
export const shortStatusEnum = pgEnum("short_status", ["rendering", "ready", "failed"]);

export const sceneStatusEnum = pgEnum("scene_status", [
  "pending",
  "keyframe",
  "video",
  "done",
  "failed",
]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const niches = pgTable("niches", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  scriptInstructions: text("script_instructions").notNull(),
  tone: text("tone").notNull().default(""),
  visualStyle: text("visual_style").notNull().default(""),
  sceneCount: integer("scene_count").notNull().default(6),
  sceneSeconds: integer("scene_seconds").notNull().default(10),
  language: text("language").notNull().default("Vietnamese"),
  icon: text("icon").notNull().default("✦"),
  format: nicheFormatEnum("format").notNull().default("story"),
  /** Ambient only: every shot reuses scene 1's keyframe, so the camera never changes angle. */
  fixedCamera: boolean("fixed_camera").notNull().default(false),
  defaultAspectRatio: aspectRatioEnum("default_aspect_ratio").notNull().default("9:16"),
  // ElevenLabs voice for an off-screen narrator. When set, clips keep only ambient sound
  // and the whole narration is read in this one voice at render time.
  narratorVoiceId: text("narrator_voice_id"),
  /** Thumbnail template (see THUMBNAIL_STYLES), accent colour and brand label shared by the niche. */
  thumbnailStyle: text("thumbnail_style").notNull().default("impact"),
  thumbnailAccent: text("thumbnail_accent").notNull().default("#FFC23D"),
  thumbnailBrand: text("thumbnail_brand").notNull().default(""),
  /** The channel's own title and thumbnail rules; they win over the general ones in the captions prompt. */
  postsInstructions: text("posts_instructions").notNull().default(""),
  /** Facebook Page that this niche's reels are posted to; its token lives in facebook_pages. */
  facebookPageId: text("facebook_page_id"),
  ...timestamps,
});

/**
 * Facebook Pages MoonReel may post to. Kept apart from niches so a Page access token never
 * travels with a niche row to the browser or into an exported niche file.
 */
export const facebookPages = pgTable("facebook_pages", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  accessToken: text("access_token").notNull(),
  /** The Instagram professional account linked to the Page, when there is one and the token may post to it. */
  instagramId: text("instagram_id"),
  instagramUsername: text("instagram_username"),
  ...timestamps,
});

export const characters = pgTable("characters", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  appearance: text("appearance").notNull(),
  personality: text("personality").notNull().default(""),
  /** How the character sounds when it talks on screen (dialogue videos), e.g. "high, bright little girl's voice". */
  voice: text("voice").notNull().default(""),
  referenceImagePath: text("reference_image_path"),
  referenceStatus: referenceStatusEnum("reference_status").notNull().default("none"),
  referenceError: text("reference_error"),
  ...timestamps,
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  topic: text("topic").notNull(),
  nicheId: uuid("niche_id")
    .notNull()
    .references(() => niches.id, { onDelete: "restrict" }),
  aspectRatio: aspectRatioEnum("aspect_ratio").notNull(),
  status: projectStatusEnum("status").notNull().default("scripting"),
  error: text("error"),
  finalVideoPath: text("final_video_path"),
  captionsPath: text("captions_path"),
  /** Uploaded soundtrack of an ambient video; the clips loop until it ends. */
  audioPath: text("audio_path"),
  /** Length of the soundtrack, which is also the length of the final ambient or song video. */
  audioSeconds: real("audio_seconds"),
  /** Song only: the style prompt to paste into a music generator (genre, mood, voice, tempo). */
  musicPrompt: text("music_prompt"),
  /** Song only: the full lyrics with [Verse]/[Chorus] tags, to paste with the style prompt. */
  lyrics: text("lyrics"),
  /** Scenes in this video's script; null uses the niche's count. */
  sceneCount: integer("scene_count"),
  /** Optional photo of the place; Muse copies it when drawing keyframes and the thumbnail. */
  referenceImagePath: text("reference_image_path"),
  posts: jsonb("posts").$type<SocialPosts>(),
  postsStatus: postsStatusEnum("posts_status").notNull().default("none"),
  postsError: text("posts_error"),
  thumbnail: jsonb("thumbnail").$type<ThumbnailSpec>(),
  thumbnailStatus: thumbnailStatusEnum("thumbnail_status").notNull().default("none"),
  thumbnailError: text("thumbnail_error"),
  /** "writing" while the AI picks the moments for the Shorts; each Short then renders on its own. */
  shortsStatus: postsStatusEnum("shorts_status").notNull().default("none"),
  shortsError: text("shorts_error"),
  facebookReel: jsonb("facebook_reel").$type<ReelPost>(),
  instagramReel: jsonb("instagram_reel").$type<ReelPost>(),
  ...timestamps,
});

export const scenes = pgTable(
  "scenes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    index: integer("index").notNull(),
    narration: text("narration").notNull(),
    visualPrompt: text("visual_prompt").notNull(),
    camera: text("camera").notNull().default(""),
    status: sceneStatusEnum("status").notNull().default("pending"),
    keyframePath: text("keyframe_path"),
    clipPath: text("clip_path"),
    /**
     * The shot carries on from the previous one: its first frame is the previous clip's last
     * frame, so no keyframe is drawn (one Muse call fewer). Never set on scene 1.
     */
    continuesPrevious: boolean("continues_previous").notNull().default(false),
    /** Cast members on screen in this shot, from the project's cast; empty means none. */
    characterIds: uuid("character_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    error: text("error"),
    ...timestamps,
  },
  (t) => [uniqueIndex("scenes_project_index_uq").on(t.projectId, t.index)],
);

/** A vertical Short cut from a project's final video: scenes `fromScene`..`toScene` (0-based, inclusive). */
export const shorts = pgTable(
  "shorts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    index: integer("index").notNull(),
    fromScene: integer("from_scene").notNull(),
    toScene: integer("to_scene").notNull(),
    /** On-screen hook; words wrapped in *stars* are drawn in the niche's accent colour. */
    hook: text("hook").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: shortStatusEnum("status").notNull().default("rendering"),
    videoPath: text("video_path"),
    error: text("error"),
    facebookReel: jsonb("facebook_reel").$type<ReelPost>(),
    instagramReel: jsonb("instagram_reel").$type<ReelPost>(),
    ...timestamps,
  },
  (t) => [uniqueIndex("shorts_project_index_uq").on(t.projectId, t.index)],
);

/** A project's recurring cast, in order: position 0 is the lead. */
export const projectCharacters = pgTable(
  "project_characters",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.characterId] })],
);

/** The cast preselected for a new video in a niche, in the same order. */
export const nicheCharacters = pgTable(
  "niche_characters",
  {
    nicheId: uuid("niche_id")
      .notNull()
      .references(() => niches.id, { onDelete: "cascade" }),
    characterId: uuid("character_id")
      .notNull()
      .references(() => characters.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (t) => [primaryKey({ columns: [t.nicheId, t.characterId] })],
);

export const nichesRelations = relations(niches, ({ one, many }) => ({
  projects: many(projects),
  defaultCast: many(nicheCharacters),
  facebookPage: one(facebookPages, { fields: [niches.facebookPageId], references: [facebookPages.id] }),
}));

export const charactersRelations = relations(characters, ({ many }) => ({
  projects: many(projectCharacters),
  niches: many(nicheCharacters),
}));

export const projectCharactersRelations = relations(projectCharacters, ({ one }) => ({
  project: one(projects, { fields: [projectCharacters.projectId], references: [projects.id] }),
  character: one(characters, { fields: [projectCharacters.characterId], references: [characters.id] }),
}));

export const nicheCharactersRelations = relations(nicheCharacters, ({ one }) => ({
  niche: one(niches, { fields: [nicheCharacters.nicheId], references: [niches.id] }),
  character: one(characters, { fields: [nicheCharacters.characterId], references: [characters.id] }),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  niche: one(niches, { fields: [projects.nicheId], references: [niches.id] }),
  cast: many(projectCharacters),
  scenes: many(scenes),
  shorts: many(shorts),
}));

export const shortsRelations = relations(shorts, ({ one }) => ({
  project: one(projects, { fields: [shorts.projectId], references: [projects.id] }),
}));

export const scenesRelations = relations(scenes, ({ one }) => ({
  project: one(projects, { fields: [scenes.projectId], references: [projects.id] }),
}));

export type Niche = typeof niches.$inferSelect;
export type Character = typeof characters.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Scene = typeof scenes.$inferSelect;
export type Short = typeof shorts.$inferSelect;
export type NicheFormat = (typeof nicheFormatEnum.enumValues)[number];
export type AspectRatio = (typeof aspectRatioEnum.enumValues)[number];

export * from "./schema-intelligence";
export * from "./schema-dna";
export * from "./schema-director";

export * from "./schema-generation";
export * from "./schema-postproduction";
export * from "./schema-qa";
export * from "./schema-orchestration";
export * from "./schema-deep-intelligence";
export * from "./schema-hard-qc";
export * from "./schema-security";
