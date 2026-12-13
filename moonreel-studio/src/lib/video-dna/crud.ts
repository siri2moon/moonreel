/**
 * VIDEO DNA CRUD, VERSION LIFECYCLE, NICHE PROFILE & IMPORT/EXPORT SERVICE
 *
 * Persists across PostgreSQL (`video_dna_templates`, `video_dna_versions`, `style_presets`,
 * `genre_taxonomies`, `video_references`, `video_dna_reference_links`, `production_recipes`,
 * `prompt_templates`, `asset_bibles`, `provider_capabilities`, `niche_dna_profiles`,
 * `project_dna_bindings`) with a deterministic local JSON mirror under `STORAGE_DIR/dna-library/`
 * so both live PostgreSQL deployments and offline tools operate identically.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  assetBibles,
  genreTaxonomies,
  nicheDnaProfiles,
  niches,
  productionRecipes,
  projectDnaBindings,
  promptTemplates,
  providerCapabilitiesTable,
  stylePresets,
  videoDnaReferenceLinks,
  videoDnaTemplates,
  videoDnaVersions,
  videoReferences,
} from "@/db/schema";
import { resolveKey } from "@/lib/storage";
import { ALL_STARTER_TAXONOMY_NODES, STARTER_CONTENT_GENRES } from "@/lib/video-intelligence/taxonomy";
import { getReferenceAnalysis } from "@/lib/video-intelligence/store";
import {
  BUILTIN_PROVIDER_CAPABILITIES,
  STARTER_STYLE_PRESETS,
  buildStarterSixteenLayerDna,
  compileAnalysisToSixteenLayerDna,
  computeDnaChecksum,
  evaluateDnaProviderCompatibility,
  type ProviderCompatibilitySummary,
} from "./defaults";
import { compareDnaVersions, resolveInheritedVideoDna } from "./inheritance";
import {
  IMMUTABLE_DNA_STATUSES,
  nicheChannelDnaProfileSchema,
  projectDnaOverridesSchema,
  reusableStylePresetPayloadSchema,
  sixteenLayerVideoDnaSchema,
  videoDnaExportBundleSchema,
  type DnaLifecycleStatus,
  type GenreMaturityLevel,
  type NicheChannelDnaProfile,
  type ProjectDnaOverrides,
  type ReusableStylePresetPayload,
  type SixteenLayerVideoDna,
  type TemplateHierarchyLevel,
  type VideoDnaExportBundle,
} from "./schema";

export interface DnaTemplateRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  hierarchyLevel: TemplateHierarchyLevel;
  parentTemplateId: string | null;
  genreSlug: string;
  subgenreSlug: string | null;
  stylePresetId: string | null;
  secondaryStylePresetId: string | null;
  hybridBlendRatio: number;
  maturity: GenreMaturityLevel;
  lifecycleStatus: DnaLifecycleStatus;
  activeVersionId: string | null;
  latestVersionNumber: number;
  createdAt: string;
  updatedAt: string;
}

export interface DnaVersionRecord {
  id: string;
  templateId: string;
  versionNumber: number;
  lifecycleStatus: DnaLifecycleStatus;
  sixteenLayers: SixteenLayerVideoDna;
  parentVersionId: string | null;
  changeSummary: string;
  isCandidateRevision: boolean;
  sourceEvaluationId: string | null;
  checksumSha256: string;
  approvedAt: string | null;
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StylePresetRecord {
  id: string;
  slug: string;
  nameEn: string;
  nameVi: string;
  descriptionEn: string;
  descriptionVi: string;
  visualFamilySlug: string;
  payload: ReusableStylePresetPayload;
  isSystemStarter: boolean;
}

export interface GenreTaxonomyNodeRecord {
  slug: string;
  axis: string;
  parentSlug: string | null;
  labelEn: string;
  labelVi: string;
  maturity: GenreMaturityLevel;
  isSystemStarter: boolean;
}

export interface LinkedReferenceSummary {
  referenceId: string;
  analysisId: string | null;
  title: string;
  aspectRatio: string;
  durationSec: number;
  linkRole: string;
  weight: number;
}

export interface DnaTemplateWithLatest extends DnaTemplateRecord {
  effectiveVersion: DnaVersionRecord;
  providerCompatibility: ProviderCompatibilitySummary[];
  linkedReferencesCount: number;
}

async function tryDb<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  if (!process.env.DATABASE_URL) return { ok: false };
  try {
    return { ok: true, value: await fn() };
  } catch {
    return { ok: false };
  }
}

async function writeMirror(relKey: string, data: unknown): Promise<void> {
  const abs = resolveKey(relKey);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, JSON.stringify(data, null, 2), "utf-8");
}

async function readMirror<T>(relKey: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(resolveKey(relKey), "utf-8")) as T;
  } catch {
    return null;
  }
}

async function listMirrorDir<T>(relDir: string): Promise<T[]> {
  try {
    const abs = resolveKey(relDir);
    const files = await readdir(abs);
    const out: T[] = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const v = await readMirror<T>(`${relDir}/${f}`);
      if (v) out.push(v);
    }
    return out;
  } catch {
    return [];
  }
}

let seededOnce = false;

export async function ensureVideoDnaCatalogSeeded(): Promise<void> {
  if (seededOnce) return;
  seededOnce = true;

  // 1. Seed starter Style Presets
  for (const sp of STARTER_STYLE_PRESETS) {
    const deterministicId = createDeterministicUuid(`style-preset:${sp.slug}`);
    const rec: StylePresetRecord = {
      id: deterministicId,
      slug: sp.slug,
      nameEn: sp.nameEn,
      nameVi: sp.nameVi,
      descriptionEn: sp.descriptionEn,
      descriptionVi: sp.descriptionVi,
      visualFamilySlug: sp.visualFamilySlug,
      payload: sp.payload,
      isSystemStarter: true,
    };
    const existingMirror = await readMirror<StylePresetRecord>(`dna-library/style-presets/${rec.id}.json`);
    if (!existingMirror) {
      await writeMirror(`dna-library/style-presets/${rec.id}.json`, rec);
    }
    await tryDb(async () => {
      await db
        .insert(stylePresets)
        .values({
          id: rec.id,
          slug: rec.slug,
          nameEn: rec.nameEn,
          nameVi: rec.nameVi,
          descriptionEn: rec.descriptionEn,
          descriptionVi: rec.descriptionVi,
          visualFamilySlug: rec.visualFamilySlug,
          payload: rec.payload,
          isSystemStarter: true,
        })
        .onConflictDoNothing();
    });
  }

  // 2. Seed starter Genre Taxonomies (APPROVED_PRODUCTION for system starters)
  for (const node of STARTER_CONTENT_GENRES) {
    const gRec: GenreTaxonomyNodeRecord = {
      slug: node.slug,
      axis: node.axis,
      parentSlug: node.parentSlug,
      labelEn: node.labelEn,
      labelVi: node.labelVi,
      maturity: "APPROVED_PRODUCTION",
      isSystemStarter: true,
    };
    await tryDb(async () => {
      await db
        .insert(genreTaxonomies)
        .values({
          slug: gRec.slug,
          axis: gRec.axis,
          parentSlug: gRec.parentSlug,
          labelEn: gRec.labelEn,
          labelVi: gRec.labelVi,
          maturity: "APPROVED_PRODUCTION",
          isSystemStarter: true,
        })
        .onConflictDoNothing();
    });
  }

  // 3. Seed Provider Capabilities & Starter Prompt Templates
  for (const cap of BUILTIN_PROVIDER_CAPABILITIES) {
    await tryDb(async () => {
      await db
        .insert(providerCapabilitiesTable)
        .values({
          providerId: cap.providerId,
          displayName: cap.displayName,
          isDefault: cap.isDefault,
          isEnabled: true,
          capabilities: cap,
        })
        .onConflictDoUpdate({
          target: providerCapabilitiesTable.providerId,
          set: { capabilities: cap, updatedAt: new Date() },
        });
    });
  }

  await tryDb(async () => {
    await db
      .insert(promptTemplates)
      .values([
        {
          slug: "muse-keyframe-i2v",
          version: 1,
          providerId: "muse2api",
          stage: "keyframe_and_i2v",
          templateBody:
            "[FORMAT {{aspectRatio}}] [MEDIUM {{mediumDescriptor}}] [LIGHTING {{lightingSetup}}] {{sceneVisual}} | Motion: {{motionVerb}} ({{cameraMove}})",
          negativeRules: ["garbled text", "duplicate character clones", "watermarks", "brand logos"],
          isActive: true,
        },
        {
          slug: "code-motion-deterministic",
          version: 1,
          providerId: "code-motion",
          stage: "deterministic_svg_scene",
          templateBody:
            "[SEEK(t) CANVAS {{aspectRatio}} BG={{fixedCanvasHex}}] {{sceneVisual}} | CaptionPolicy={{captionPolicy}}",
          negativeRules: ["non-deterministic Math.random"],
          isActive: true,
        },
      ])
      .onConflictDoNothing();
  });
}

function createDeterministicUuid(seed: string): string {
  const bytes = Array.from(Buffer.from(seed.padEnd(32, "0"), "utf-8").subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function resetDnaSeedFlagForTests(): void {
  seededOnce = false;
}

export async function listStylePresets(): Promise<StylePresetRecord[]> {
  await ensureVideoDnaCatalogSeeded();
  const dbRes = await tryDb(async () => {
    const rows = await db.select().from(stylePresets).orderBy(asc(stylePresets.nameEn));
    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      nameEn: r.nameEn,
      nameVi: r.nameVi,
      descriptionEn: r.descriptionEn,
      descriptionVi: r.descriptionVi,
      visualFamilySlug: r.visualFamilySlug,
      payload: r.payload,
      isSystemStarter: r.isSystemStarter,
    }));
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;
  return listMirrorDir<StylePresetRecord>("dna-library/style-presets");
}

export async function createStylePreset(input: {
  slug: string;
  nameEn: string;
  nameVi: string;
  descriptionEn?: string;
  descriptionVi?: string;
  payload: ReusableStylePresetPayload;
}): Promise<StylePresetRecord> {
  await ensureVideoDnaCatalogSeeded();
  const parsed = reusableStylePresetPayloadSchema.parse(input.payload);
  const cleanSlug = input.slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  const rec: StylePresetRecord = {
    id: randomUUID(),
    slug: cleanSlug,
    nameEn: input.nameEn.trim(),
    nameVi: input.nameVi.trim() || input.nameEn.trim(),
    descriptionEn: input.descriptionEn ?? "",
    descriptionVi: input.descriptionVi ?? "",
    visualFamilySlug: parsed.visualFamilySlug,
    payload: parsed,
    isSystemStarter: false,
  };
  await writeMirror(`dna-library/style-presets/${rec.id}.json`, rec);
  await tryDb(async () => {
    await db.insert(stylePresets).values({
      id: rec.id,
      slug: rec.slug,
      nameEn: rec.nameEn,
      nameVi: rec.nameVi,
      descriptionEn: rec.descriptionEn,
      descriptionVi: rec.descriptionVi,
      visualFamilySlug: rec.visualFamilySlug,
      payload: rec.payload,
      isSystemStarter: false,
    });
  });
  return rec;
}

export async function listGenreTaxonomyTree(): Promise<GenreTaxonomyNodeRecord[]> {
  await ensureVideoDnaCatalogSeeded();
  const dbRes = await tryDb(async () => {
    const rows = await db.select().from(genreTaxonomies).orderBy(asc(genreTaxonomies.labelEn));
    return rows.map((r) => ({
      slug: r.slug,
      axis: r.axis,
      parentSlug: r.parentSlug,
      labelEn: r.labelEn,
      labelVi: r.labelVi,
      maturity: r.maturity,
      isSystemStarter: r.isSystemStarter,
    }));
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;
  return STARTER_CONTENT_GENRES.map((g) => ({
    slug: g.slug,
    axis: g.axis,
    parentSlug: g.parentSlug,
    labelEn: g.labelEn,
    labelVi: g.labelVi,
    maturity: "APPROVED_PRODUCTION" as const,
    isSystemStarter: true,
  }));
}

export async function registerOrPromoteGenreNode(input: {
  slug: string;
  parentSlug?: string | null;
  labelEn: string;
  labelVi?: string;
  maturity: GenreMaturityLevel;
}): Promise<GenreTaxonomyNodeRecord> {
  const cleanSlug = input.slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  const rec: GenreTaxonomyNodeRecord = {
    slug: cleanSlug,
    axis: input.parentSlug ? "subgenre" : "mainGenre",
    parentSlug: input.parentSlug ?? null,
    labelEn: input.labelEn,
    labelVi: input.labelVi || input.labelEn,
    maturity: input.maturity,
    isSystemStarter: ALL_STARTER_TAXONOMY_NODES.some((n) => n.slug === cleanSlug),
  };
  await writeMirror(`dna-library/genres/${rec.slug}.json`, rec);
  await tryDb(async () => {
    await db
      .insert(genreTaxonomies)
      .values(rec)
      .onConflictDoUpdate({
        target: genreTaxonomies.slug,
        set: { maturity: rec.maturity, labelEn: rec.labelEn, labelVi: rec.labelVi, updatedAt: new Date() },
      });
  });
  return rec;
}

/**
 * Creates a brand-new 16-layer Video DNA Template + initial v1 snapshot.
 */
export async function createDnaTemplate(input: {
  slug: string;
  name: string;
  description?: string;
  hierarchyLevel?: TemplateHierarchyLevel;
  parentTemplateId?: string | null;
  genreSlug: string;
  subgenreSlug?: string | null;
  stylePresetId?: string | null;
  secondaryStylePresetId?: string | null;
  hybridBlendRatio?: number;
  maturity?: GenreMaturityLevel;
  initialStatus?: "DRAFT" | "ANALYZED" | "PENDING_REVIEW";
  sixteenLayers?: SixteenLayerVideoDna;
  changeSummary?: string;
}): Promise<{ template: DnaTemplateRecord; version: DnaVersionRecord }> {
  await ensureVideoDnaCatalogSeeded();

  const cleanSlug =
    input.slug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || `dna-${randomUUID().slice(0, 8)}`;

  const layers = sixteenLayerVideoDnaSchema.parse(
    input.sixteenLayers ??
      buildStarterSixteenLayerDna({
        mainGenreSlug: input.genreSlug,
        subgenreSlug: input.subgenreSlug ?? "general",
      }),
  );

  const existingGenres = await listGenreTaxonomyTree();
  const knownGenre = existingGenres.find((g) => g.slug === input.genreSlug);
  const maturity: GenreMaturityLevel =
    input.maturity ?? (knownGenre?.maturity === "APPROVED_PRODUCTION" ? "EXPERIMENTAL" : "EXPERIMENTAL");

  if (!knownGenre) {
    // Newly learned experimental genre registered automatically as EXPERIMENTAL (Section 6)!
    await registerOrPromoteGenreNode({
      slug: input.genreSlug,
      labelEn: input.genreSlug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      maturity: "EXPERIMENTAL",
    });
  }

  const now = new Date().toISOString();
  const templateId = randomUUID();
  const versionId = randomUUID();
  const initialStatus = input.initialStatus ?? "DRAFT";
  const checksum = computeDnaChecksum(layers);

  const template: DnaTemplateRecord = {
    id: templateId,
    slug: cleanSlug,
    name: input.name.trim(),
    description: input.description?.trim() ?? "",
    hierarchyLevel: input.hierarchyLevel ?? "STYLE",
    parentTemplateId: input.parentTemplateId ?? null,
    genreSlug: input.genreSlug,
    subgenreSlug: input.subgenreSlug ?? null,
    stylePresetId: input.stylePresetId ?? null,
    secondaryStylePresetId: input.secondaryStylePresetId ?? null,
    hybridBlendRatio: input.hybridBlendRatio ?? 0.5,
    maturity,
    lifecycleStatus: initialStatus,
    activeVersionId: null,
    latestVersionNumber: 1,
    createdAt: now,
    updatedAt: now,
  };

  const version: DnaVersionRecord = {
    id: versionId,
    templateId,
    versionNumber: 1,
    lifecycleStatus: initialStatus,
    sixteenLayers: layers,
    parentVersionId: null,
    changeSummary: input.changeSummary ?? "Initial v1 creation",
    isCandidateRevision: false,
    sourceEvaluationId: null,
    checksumSha256: checksum,
    approvedAt: null,
    approvedBy: null,
    createdAt: now,
    updatedAt: now,
  };

  await writeMirror(`dna-library/templates/${template.id}.json`, template);
  await writeMirror(`dna-library/versions/${version.id}.json`, version);

  await tryDb(async () => {
    await db.insert(videoDnaTemplates).values({
      id: template.id,
      slug: template.slug,
      name: template.name,
      description: template.description,
      hierarchyLevel: template.hierarchyLevel,
      parentTemplateId: template.parentTemplateId,
      genreSlug: template.genreSlug,
      subgenreSlug: template.subgenreSlug,
      stylePresetId: template.stylePresetId,
      secondaryStylePresetId: template.secondaryStylePresetId,
      hybridBlendRatio: template.hybridBlendRatio,
      maturity: template.maturity,
      lifecycleStatus: template.lifecycleStatus,
      activeVersionId: null,
      latestVersionNumber: 1,
    });
    await db.insert(videoDnaVersions).values({
      id: version.id,
      templateId: version.templateId,
      versionNumber: 1,
      lifecycleStatus: version.lifecycleStatus,
      sixteenLayers: version.sixteenLayers,
      parentVersionId: null,
      changeSummary: version.changeSummary,
      isCandidateRevision: false,
      sourceEvaluationId: null,
      checksumSha256: version.checksumSha256,
    });
    await db.insert(productionRecipes).values({
      templateId: template.id,
      dnaVersionId: version.id,
      workflowMode: layers.generation.params.workflowMode,
      storyboardBlueprint: {
        beats: layers.narrative.params.beatStructure,
        medianShotSec: layers.timeline.params.medianShotDurationSec,
      },
      compilationRules: {
        i2vPromptSubtraction: layers.motion.params.i2vPromptSubtractionEnabled,
        maxChainedShots: layers.editing.params.maxChainedContinuationShots,
      },
      museCompatibilityScore:
        evaluateDnaProviderCompatibility(layers).find((p) => p.providerId === "muse2api")?.score0to100 ?? 80,
    });
  });

  return { template, version };
}

/**
 * Creates an `ANALYZED` 16-layer Video DNA Template directly from a 
 * `ReferenceAnalysisRecord`, linking `video_references` and `video_dna_reference_links`.
 */
export async function createDnaTemplateFromAnalysis(input: {
  analysisId: string;
  name?: string;
  slug?: string;
  stylePresetId?: string | null;
}): Promise<{ template: DnaTemplateRecord; version: DnaVersionRecord }> {
  const analysis = await getReferenceAnalysis(input.analysisId);
  if (!analysis || analysis.status !== "ready") {
    throw new Error("A completed reference analysis is required.");
  }

  const layers = compileAnalysisToSixteenLayerDna(analysis);
  const baseSlug =
    input.slug?.trim() ||
    `${layers.content.params.mainGenreSlug}-${layers.visual.params.visualFamilySlug}-${analysis.id.slice(0, 6)}`;

  const created = await createDnaTemplate({
    slug: baseSlug,
    name: input.name?.trim() || `${analysis.title} — 16-Layer DNA`,
    description: `Extracted from reference analysis ${analysis.title} (IP-sanitized 16-layer structure).`,
    hierarchyLevel: "STYLE",
    genreSlug: layers.content.params.mainGenreSlug,
    subgenreSlug: layers.content.params.subgenreSlug,
    stylePresetId: input.stylePresetId ?? null,
    maturity: "EXPERIMENTAL",
    initialStatus: "ANALYZED",
    sixteenLayers: layers,
    changeSummary: `Extracted from reference analysis (${analysis.shots.length} shots)`,
  });

  // Register video_references & video_dna_reference_links
  const refId = randomUUID();
  const refEntry = {
    id: refId,
    title: analysis.title,
    sha256: analysis.sha256,
    inputSource: analysis.inputSource,
    storageKey: analysis.videoStorageKey,
    sourceUrl: analysis.sourceUrl,
    aspectRatio: analysis.mediaInfo?.aspectRatio ?? "9:16",
    durationSec: analysis.mediaInfo?.durationSec ?? 0,
    analysisId: analysis.id,
  };
  await writeMirror(`dna-library/references/${refId}.json`, refEntry);
  await writeMirror(`dna-library/ref-links/${created.template.id}__${refId}.json`, {
    templateId: created.template.id,
    referenceId: refId,
    dnaVersionId: created.version.id,
    analysisId: analysis.id,
    linkRole: "primary",
    weight: 1.0,
  });

  await tryDb(async () => {
    await db.insert(videoReferences).values(refEntry);
    await db.insert(videoDnaReferenceLinks).values({
      templateId: created.template.id,
      referenceId: refId,
      dnaVersionId: created.version.id,
      analysisId: analysis.id,
      linkRole: "primary",
      weight: 1.0,
    });
  });

  return created;
}

export async function getDnaTemplate(templateId: string): Promise<DnaTemplateRecord | null> {
  const dbRes = await tryDb(async () => {
    const r = await db.query.videoDnaTemplates.findFirst({
      where: eq(videoDnaTemplates.id, templateId),
    });
    return r
      ? {
          id: r.id,
          slug: r.slug,
          name: r.name,
          description: r.description,
          hierarchyLevel: r.hierarchyLevel,
          parentTemplateId: r.parentTemplateId,
          genreSlug: r.genreSlug,
          subgenreSlug: r.subgenreSlug,
          stylePresetId: r.stylePresetId,
          secondaryStylePresetId: r.secondaryStylePresetId,
          hybridBlendRatio: r.hybridBlendRatio,
          maturity: r.maturity,
          lifecycleStatus: r.lifecycleStatus,
          activeVersionId: r.activeVersionId,
          latestVersionNumber: r.latestVersionNumber,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        }
      : null;
  });
  if (dbRes.ok && dbRes.value) return dbRes.value;
  return readMirror<DnaTemplateRecord>(`dna-library/templates/${templateId}.json`);
}

function versionRowToRecord(r: typeof videoDnaVersions.$inferSelect): DnaVersionRecord {
  return {
    id: r.id,
    templateId: r.templateId,
    versionNumber: r.versionNumber,
    lifecycleStatus: r.lifecycleStatus,
    sixteenLayers: r.sixteenLayers,
    parentVersionId: r.parentVersionId,
    changeSummary: r.changeSummary,
    isCandidateRevision: r.isCandidateRevision,
    sourceEvaluationId: r.sourceEvaluationId,
    checksumSha256: r.checksumSha256,
    approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
    approvedBy: r.approvedBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Versions of several templates in one query, newest first, keyed by template id. */
export async function listDnaVersionsForTemplates(templateIds: string[]): Promise<Map<string, DnaVersionRecord[]>> {
  const out = new Map<string, DnaVersionRecord[]>(templateIds.map((id) => [id, []]));
  if (templateIds.length === 0) return out;
  const dbRes = await tryDb(() =>
    db
      .select()
      .from(videoDnaVersions)
      .where(inArray(videoDnaVersions.templateId, templateIds))
      .orderBy(desc(videoDnaVersions.versionNumber)),
  );
  if (dbRes.ok) for (const r of dbRes.value) out.get(r.templateId)?.push(versionRowToRecord(r));

  // Same fallback as listDnaVersionsForTemplate: the file mirror for templates the database lacks.
  const missing = templateIds.filter((id) => out.get(id)!.length === 0);
  if (missing.length > 0) {
    const missingSet = new Set(missing);
    const mirrored = await listMirrorDir<DnaVersionRecord>("dna-library/versions");
    for (const v of mirrored.sort((a, b) => b.versionNumber - a.versionNumber)) {
      if (missingSet.has(v.templateId)) out.get(v.templateId)!.push(v);
    }
  }
  return out;
}

/** Several versions by id in one query; ids that are not found are absent from the map. */
export async function getDnaVersions(versionIds: string[]): Promise<Map<string, DnaVersionRecord>> {
  const out = new Map<string, DnaVersionRecord>();
  const unique = [...new Set(versionIds)];
  if (unique.length === 0) return out;
  const dbRes = await tryDb(() => db.select().from(videoDnaVersions).where(inArray(videoDnaVersions.id, unique)));
  if (dbRes.ok) for (const r of dbRes.value) out.set(r.id, versionRowToRecord(r));
  for (const id of unique) {
    if (out.has(id)) continue;
    // File mirror, used when the database is unavailable; a local read, not a query.
    const mirrored = await readMirror<DnaVersionRecord>(`dna-library/versions/${id}.json`);
    if (mirrored) out.set(id, mirrored);
  }
  return out;
}

/** Reference links of several templates in one query, keyed by template id. */
export async function listTemplateReferenceLinksForTemplates(
  templateIds: string[],
): Promise<Map<string, LinkedReferenceSummary[]>> {
  const out = new Map<string, LinkedReferenceSummary[]>(templateIds.map((id) => [id, []]));
  if (templateIds.length === 0) return out;
  const dbRes = await tryDb(() =>
    db
      .select({
        templateId: videoDnaReferenceLinks.templateId,
        referenceId: videoDnaReferenceLinks.referenceId,
        analysisId: videoDnaReferenceLinks.analysisId,
        linkRole: videoDnaReferenceLinks.linkRole,
        weight: videoDnaReferenceLinks.weight,
        title: videoReferences.title,
        aspectRatio: videoReferences.aspectRatio,
        durationSec: videoReferences.durationSec,
      })
      .from(videoDnaReferenceLinks)
      .innerJoin(videoReferences, eq(videoDnaReferenceLinks.referenceId, videoReferences.id))
      .where(inArray(videoDnaReferenceLinks.templateId, templateIds)),
  );
  if (dbRes.ok) {
    for (const { templateId, ...link } of dbRes.value) out.get(templateId)?.push(link);
  }
  const missing = templateIds.filter((id) => out.get(id)!.length === 0);
  if (missing.length > 0) {
    // File mirror fallback, one directory read for all of them.
    const missingSet = new Set(missing);
    const links = await listMirrorDir<{
      templateId: string;
      referenceId: string;
      analysisId: string | null;
      linkRole: string;
      weight: number;
    }>("dna-library/ref-links");
    for (const lk of links) {
      if (!missingSet.has(lk.templateId)) continue;
      const ref = await readMirror<{ title: string; aspectRatio: string; durationSec: number }>(
        `dna-library/references/${lk.referenceId}.json`,
      );
      if (ref) {
        out.get(lk.templateId)!.push({
          referenceId: lk.referenceId,
          analysisId: lk.analysisId,
          title: ref.title,
          aspectRatio: ref.aspectRatio,
          durationSec: ref.durationSec,
          linkRole: lk.linkRole,
          weight: lk.weight,
        });
      }
    }
  }
  return out;
}

export async function listDnaVersionsForTemplate(templateId: string): Promise<DnaVersionRecord[]> {
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select()
      .from(videoDnaVersions)
      .where(eq(videoDnaVersions.templateId, templateId))
      .orderBy(desc(videoDnaVersions.versionNumber));
    return rows.map((r) => ({
      id: r.id,
      templateId: r.templateId,
      versionNumber: r.versionNumber,
      lifecycleStatus: r.lifecycleStatus,
      sixteenLayers: r.sixteenLayers,
      parentVersionId: r.parentVersionId,
      changeSummary: r.changeSummary,
      isCandidateRevision: r.isCandidateRevision,
      sourceEvaluationId: r.sourceEvaluationId,
      checksumSha256: r.checksumSha256,
      approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
      approvedBy: r.approvedBy,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;

  const all = await listMirrorDir<DnaVersionRecord>("dna-library/versions");
  return all
    .filter((v) => v.templateId === templateId)
    .sort((a, b) => b.versionNumber - a.versionNumber);
}

export async function getDnaVersion(versionId: string): Promise<DnaVersionRecord | null> {
  const dbRes = await tryDb(async () => {
    const r = await db.query.videoDnaVersions.findFirst({
      where: eq(videoDnaVersions.id, versionId),
    });
    return r
      ? {
          id: r.id,
          templateId: r.templateId,
          versionNumber: r.versionNumber,
          lifecycleStatus: r.lifecycleStatus,
          sixteenLayers: r.sixteenLayers,
          parentVersionId: r.parentVersionId,
          changeSummary: r.changeSummary,
          isCandidateRevision: r.isCandidateRevision,
          sourceEvaluationId: r.sourceEvaluationId,
          checksumSha256: r.checksumSha256,
          approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
          approvedBy: r.approvedBy,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        }
      : null;
  });
  if (dbRes.ok && dbRes.value) return dbRes.value;
  return readMirror<DnaVersionRecord>(`dna-library/versions/${versionId}.json`);
}

/**
 * Updates a mutable DRAFT/ANALYZED/PENDING_REVIEW version OR automatically creates
 * a new `versionNumber + 1` when the current version is APPROVED / ACTIVE / DEPRECATED / ARCHIVED!
 * Approved versions are 100% immutable (Section 3).
 */
export async function updateOrCreateNewDnaVersion(input: {
  templateId: string;
  baseVersionId?: string;
  sixteenLayers: SixteenLayerVideoDna;
  changeSummary: string;
  isCandidateRevision?: boolean;
  sourceEvaluationId?: string | null;
  targetInitialStatus?: "DRAFT" | "PENDING_REVIEW";
}): Promise<{ version: DnaVersionRecord; createdNewVersion: boolean }> {
  const tpl = await getDnaTemplate(input.templateId);
  if (!tpl) throw new Error(`Template ${input.templateId} not found`);

  const versions = await listDnaVersionsForTemplate(tpl.id);
  const baseVer =
    (input.baseVersionId ? versions.find((v) => v.id === input.baseVersionId) : versions[0]) ?? versions[0];
  if (!baseVer) throw new Error(`No base version found for template ${tpl.id}`);

  const validated = sixteenLayerVideoDnaSchema.parse(input.sixteenLayers);
  const checksum = computeDnaChecksum(validated);
  const now = new Date().toISOString();

  const mustForkNewVersion =
    Boolean(input.isCandidateRevision) ||
    (["APPROVED", "ACTIVE", "DEPRECATED", "ARCHIVED"] as readonly string[]).includes(baseVer.lifecycleStatus);

  if (!mustForkNewVersion) {
    const updatedVer: DnaVersionRecord = {
      ...baseVer,
      sixteenLayers: validated,
      changeSummary: input.changeSummary,
      checksumSha256: checksum,
      lifecycleStatus: input.targetInitialStatus ?? baseVer.lifecycleStatus,
      updatedAt: now,
    };
    await writeMirror(`dna-library/versions/${updatedVer.id}.json`, updatedVer);
    await tryDb(async () => {
      await db
        .update(videoDnaVersions)
        .set({
          sixteenLayers: validated,
          changeSummary: updatedVer.changeSummary,
          checksumSha256: checksum,
          lifecycleStatus: updatedVer.lifecycleStatus,
          updatedAt: new Date(),
        })
        .where(eq(videoDnaVersions.id, updatedVer.id));
    });
    return { version: updatedVer, createdNewVersion: false };
  }

  // Fork immutable version -> mint versionNumber + 1!
  const nextNum = Math.max(...versions.map((v) => v.versionNumber), tpl.latestVersionNumber) + 1;
  const newStatus: DnaLifecycleStatus = input.isCandidateRevision
    ? "PENDING_REVIEW"
    : (input.targetInitialStatus ?? "DRAFT");

  const newVer: DnaVersionRecord = {
    id: randomUUID(),
    templateId: tpl.id,
    versionNumber: nextNum,
    lifecycleStatus: newStatus,
    sixteenLayers: validated,
    parentVersionId: baseVer.id,
    changeSummary: input.changeSummary,
    isCandidateRevision: Boolean(input.isCandidateRevision),
    sourceEvaluationId: input.sourceEvaluationId ?? null,
    checksumSha256: checksum,
    approvedAt: null,
    approvedBy: null,
    createdAt: now,
    updatedAt: now,
  };

  const nextTpl: DnaTemplateRecord = {
    ...tpl,
    latestVersionNumber: nextNum,
    updatedAt: now,
  };

  await writeMirror(`dna-library/versions/${newVer.id}.json`, newVer);
  await writeMirror(`dna-library/templates/${nextTpl.id}.json`, nextTpl);

  await tryDb(async () => {
    await db.insert(videoDnaVersions).values({
      id: newVer.id,
      templateId: newVer.templateId,
      versionNumber: newVer.versionNumber,
      lifecycleStatus: newVer.lifecycleStatus,
      sixteenLayers: newVer.sixteenLayers,
      parentVersionId: newVer.parentVersionId,
      changeSummary: newVer.changeSummary,
      isCandidateRevision: newVer.isCandidateRevision,
      sourceEvaluationId: newVer.sourceEvaluationId,
      checksumSha256: newVer.checksumSha256,
    });
    await db
      .update(videoDnaTemplates)
      .set({ latestVersionNumber: nextNum, updatedAt: new Date() })
      .where(eq(videoDnaTemplates.id, tpl.id));
  });

  return { version: newVer, createdNewVersion: true };
}

/**
 * Transitions a DNA Version & Template through the 7-stage lifecycle:
 *   DRAFT | ANALYZED -> PENDING_REVIEW -> APPROVED -> ACTIVE -> DEPRECATED -> ARCHIVED
 */
export async function transitionDnaVersionLifecycle(input: {
  templateId: string;
  versionId: string;
  nextStatus: DnaLifecycleStatus;
  actor?: string;
}): Promise<{ template: DnaTemplateRecord; version: DnaVersionRecord }> {
  const tpl = await getDnaTemplate(input.templateId);
  const ver = await getDnaVersion(input.versionId);
  if (!tpl || !ver || ver.templateId !== tpl.id) {
    throw new Error("Template or version not found");
  }

  const now = new Date().toISOString();
  const isApproving = input.nextStatus === "APPROVED" || input.nextStatus === "ACTIVE";
  const approvedAt = ver.approvedAt ?? (isApproving ? now : null);
  const approvedBy = ver.approvedBy ?? (isApproving ? (input.actor ?? "owner") : null);

  const nextVer: DnaVersionRecord = {
    ...ver,
    lifecycleStatus: input.nextStatus,
    approvedAt,
    approvedBy,
    updatedAt: now,
  };

  const nextMaturity: GenreMaturityLevel = isApproving ? "APPROVED_PRODUCTION" : tpl.maturity;
  const nextActiveId =
    input.nextStatus === "ACTIVE"
      ? ver.id
      : input.nextStatus === "APPROVED" && !tpl.activeVersionId
        ? ver.id
        : tpl.activeVersionId;

  const nextTpl: DnaTemplateRecord = {
    ...tpl,
    lifecycleStatus: input.nextStatus,
    maturity: nextMaturity,
    activeVersionId: nextActiveId,
    updatedAt: now,
  };

  await writeMirror(`dna-library/versions/${nextVer.id}.json`, nextVer);
  await writeMirror(`dna-library/templates/${nextTpl.id}.json`, nextTpl);

  if (isApproving) {
    await registerOrPromoteGenreNode({
      slug: tpl.genreSlug,
      labelEn: tpl.genreSlug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      maturity: "APPROVED_PRODUCTION",
    });
  }

  await tryDb(async () => {
    await db
      .update(videoDnaVersions)
      .set({
        lifecycleStatus: input.nextStatus,
        approvedAt: approvedAt ? new Date(approvedAt) : null,
        approvedBy,
        updatedAt: new Date(),
      })
      .where(eq(videoDnaVersions.id, ver.id));

    await db
      .update(videoDnaTemplates)
      .set({
        lifecycleStatus: nextTpl.lifecycleStatus,
        maturity: nextTpl.maturity,
        activeVersionId: nextTpl.activeVersionId,
        updatedAt: new Date(),
      })
      .where(eq(videoDnaTemplates.id, tpl.id));
  });

  return { template: nextTpl, version: nextVer };
}

export async function duplicateDnaTemplate(
  sourceTemplateId: string,
  opts?: { newName?: string; newSlug?: string },
): Promise<{ template: DnaTemplateRecord; version: DnaVersionRecord }> {
  const src = await getDnaTemplate(sourceTemplateId);
  if (!src) throw new Error("Source template not found");
  const versions = await listDnaVersionsForTemplate(src.id);
  const activeOrLatest = versions.find((v) => v.id === src.activeVersionId) ?? versions[0];
  if (!activeOrLatest) throw new Error("Source template has no versions");

  return createDnaTemplate({
    slug: opts?.newSlug ?? `${src.slug}-copy-${randomUUID().slice(0, 4)}`,
    name: opts?.newName ?? `${src.name} (Copy)`,
    description: src.description,
    hierarchyLevel: src.hierarchyLevel,
    parentTemplateId: src.parentTemplateId,
    genreSlug: src.genreSlug,
    subgenreSlug: src.subgenreSlug,
    stylePresetId: src.stylePresetId,
    secondaryStylePresetId: src.secondaryStylePresetId,
    hybridBlendRatio: src.hybridBlendRatio,
    maturity: "EXPERIMENTAL",
    initialStatus: "DRAFT",
    sixteenLayers: structuredClone(activeOrLatest.sixteenLayers),
    changeSummary: `Duplicated from ${src.slug} v${activeOrLatest.versionNumber}`,
  });
}

export async function searchDnaTemplates(filters?: {
  query?: string;
  genreSlug?: string;
  lifecycleStatus?: DnaLifecycleStatus | "ALL";
  maturity?: GenreMaturityLevel | "ALL";
  hierarchyLevel?: TemplateHierarchyLevel | "ALL";
  visualFamilySlug?: string;
  providerId?: string;
}): Promise<DnaTemplateWithLatest[]> {
  await ensureVideoDnaCatalogSeeded();
  let templates: DnaTemplateRecord[] = [];
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select()
      .from(videoDnaTemplates)
      .orderBy(desc(videoDnaTemplates.updatedAt));
    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      description: r.description,
      hierarchyLevel: r.hierarchyLevel,
      parentTemplateId: r.parentTemplateId,
      genreSlug: r.genreSlug,
      subgenreSlug: r.subgenreSlug,
      stylePresetId: r.stylePresetId,
      secondaryStylePresetId: r.secondaryStylePresetId,
      hybridBlendRatio: r.hybridBlendRatio,
      maturity: r.maturity,
      lifecycleStatus: r.lifecycleStatus,
      activeVersionId: r.activeVersionId,
      latestVersionNumber: r.latestVersionNumber,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  });
  templates = dbRes.ok && dbRes.value.length > 0 ? dbRes.value : await listMirrorDir<DnaTemplateRecord>("dna-library/templates");

  const templateIds = templates.map((t) => t.id);
  const [versionsByTemplate, linksByTemplate] = await Promise.all([
    listDnaVersionsForTemplates(templateIds),
    listTemplateReferenceLinksForTemplates(templateIds),
  ]);

  const enriched: DnaTemplateWithLatest[] = [];
  for (const tpl of templates) {
    const versions = versionsByTemplate.get(tpl.id) ?? [];
    const effective = versions.find((v) => v.id === tpl.activeVersionId) ?? versions[0];
    if (!effective) continue;

    const compat = evaluateDnaProviderCompatibility(effective.sixteenLayers);
    const links = linksByTemplate.get(tpl.id) ?? [];

    enriched.push({
      ...tpl,
      effectiveVersion: effective,
      providerCompatibility: compat,
      linkedReferencesCount: links.length,
    });
  }

  return enriched.filter((item) => {
    if (filters?.query?.trim()) {
      const q = filters.query.trim().toLowerCase();
      const hay = `${item.name} ${item.slug} ${item.description} ${item.genreSlug} ${item.effectiveVersion.sixteenLayers.visual.params.visualFamilySlug}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (filters?.genreSlug && filters.genreSlug !== "ALL" && item.genreSlug !== filters.genreSlug) {
      return false;
    }
    if (filters?.lifecycleStatus && filters.lifecycleStatus !== "ALL" && item.lifecycleStatus !== filters.lifecycleStatus) {
      return false;
    }
    if (filters?.maturity && filters.maturity !== "ALL" && item.maturity !== filters.maturity) {
      return false;
    }
    if (filters?.hierarchyLevel && filters.hierarchyLevel !== "ALL" && item.hierarchyLevel !== filters.hierarchyLevel) {
      return false;
    }
    if (
      filters?.visualFamilySlug &&
      filters.visualFamilySlug !== "ALL" &&
      item.effectiveVersion.sixteenLayers.visual.params.visualFamilySlug !== filters.visualFamilySlug
    ) {
      return false;
    }
    if (filters?.providerId && filters.providerId !== "ALL") {
      const p = item.providerCompatibility.find((c) => c.providerId === filters.providerId);
      if (!p || p.status === "incompatible") return false;
    }
    return true;
  });
}

export async function listTemplateReferenceLinks(templateId: string): Promise<LinkedReferenceSummary[]> {
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select({
        referenceId: videoDnaReferenceLinks.referenceId,
        analysisId: videoDnaReferenceLinks.analysisId,
        linkRole: videoDnaReferenceLinks.linkRole,
        weight: videoDnaReferenceLinks.weight,
        title: videoReferences.title,
        aspectRatio: videoReferences.aspectRatio,
        durationSec: videoReferences.durationSec,
      })
      .from(videoDnaReferenceLinks)
      .innerJoin(videoReferences, eq(videoDnaReferenceLinks.referenceId, videoReferences.id))
      .where(eq(videoDnaReferenceLinks.templateId, templateId));
    return rows;
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;

  const links = await listMirrorDir<{
    templateId: string;
    referenceId: string;
    analysisId: string | null;
    linkRole: string;
    weight: number;
  }>("dna-library/ref-links");
  const out: LinkedReferenceSummary[] = [];
  for (const lk of links.filter((l) => l.templateId === templateId)) {
    const ref = await readMirror<{
      id: string;
      title: string;
      aspectRatio: string;
      durationSec: number;
    }>(`dna-library/references/${lk.referenceId}.json`);
    if (ref) {
      out.push({
        referenceId: lk.referenceId,
        analysisId: lk.analysisId,
        title: ref.title,
        aspectRatio: ref.aspectRatio,
        durationSec: ref.durationSec,
        linkRole: lk.linkRole,
        weight: lk.weight,
      });
    }
  }
  return out;
}

export async function getDnaTemplateDetail(templateId: string) {
  const tpl = await getDnaTemplate(templateId);
  if (!tpl) return null;
  const [versions, presets, links] = await Promise.all([
    listDnaVersionsForTemplate(tpl.id),
    listStylePresets(),
    listTemplateReferenceLinks(tpl.id),
  ]);
  const effective = versions.find((v) => v.id === tpl.activeVersionId) ?? versions[0];
  if (!effective) return null;

  const parentTpl = tpl.parentTemplateId ? await getDnaTemplate(tpl.parentTemplateId) : null;
  const parentVers = parentTpl ? await listDnaVersionsForTemplate(parentTpl.id) : [];
  const parentDna = parentVers[0]?.sixteenLayers ?? null;

  const primaryPreset = presets.find((p) => p.id === tpl.stylePresetId)?.payload ?? null;
  const secondaryPreset = presets.find((p) => p.id === tpl.secondaryStylePresetId)?.payload ?? null;

  const resolvedPreview = resolveInheritedVideoDna({
    genreDna: parentTpl?.hierarchyLevel === "GENRE" ? parentDna : null,
    subgenreDna: parentTpl?.hierarchyLevel === "SUBGENRE" ? parentDna : null,
    styleTemplateDna: effective.sixteenLayers,
    primaryStylePreset: primaryPreset,
    secondaryHybridStylePreset: secondaryPreset,
    hybridBlendRatio: tpl.hybridBlendRatio,
    strictRejectConflicts: false,
  });

  const candidateVersions = versions.filter((v) => v.isCandidateRevision || v.lifecycleStatus === "PENDING_REVIEW");
  const mergeComparisons = candidateVersions
    .filter((cv) => cv.id !== effective.id)
    .map((cv) => ({
      candidateVersionId: cv.id,
      candidateVersionNumber: cv.versionNumber,
      changeSummary: cv.changeSummary,
      diff: compareDnaVersions(effective.sixteenLayers, cv.sixteenLayers),
    }));

  return {
    template: tpl,
    effectiveVersion: effective,
    versions,
    linkedReferences: links,
    resolvedInheritancePreview: resolvedPreview,
    providerCompatibility: evaluateDnaProviderCompatibility(resolvedPreview.resolved),
    mergeComparisons,
  };
}

/**
 * Niche Integration (Section 5): Reads or builds a 100% backward-compatible
 * NicheChannelDnaProfile for any existing MoonReel `niches` row.
 */
export async function getNicheDnaProfile(nicheId: string): Promise<NicheChannelDnaProfile> {
  let baseAspect: "9:16" | "16:9" = "9:16";
  let baseLang = "Vietnamese";
  let baseAccent = "#FFC23D";
  let baseBrand = "";

  await tryDb(async () => {
    const nRow = await db.query.niches.findFirst({ where: eq(niches.id, nicheId) });
    if (nRow) {
      baseAspect = nRow.defaultAspectRatio;
      baseLang = nRow.language;
      baseAccent = /^#[0-9A-Fa-f]{6}$/.test(nRow.thumbnailAccent) ? nRow.thumbnailAccent : "#FFC23D";
      baseBrand = nRow.thumbnailBrand;
    }
  });

  const dbRes = await tryDb(async () => {
    return db.query.nicheDnaProfiles.findFirst({ where: eq(nicheDnaProfiles.nicheId, nicheId) });
  });

  if (dbRes.ok && dbRes.value) {
    const r = dbRes.value;
    return nicheChannelDnaProfileSchema.parse({
      nicheId,
      compatibleTemplateIds: r.compatibleTemplateIds ?? [],
      defaultTemplateId: r.defaultTemplateId,
      defaultGenreSlug: r.defaultGenreSlug,
      defaultStylePresetId: r.defaultStylePresetId,
      defaultProductionWorkflow: r.defaultProductionWorkflow,
      defaultAspectRatio: baseAspect,
      defaultLanguage: baseLang,
      brandAssets: r.brandAssets,
      defaultProviderId: r.defaultProviderId,
      customMotionRestrictions: r.customMotionRestrictions,
      defaultQualityThresholds: r.defaultQualityThresholds,
    });
  }

  const mirror = await readMirror<NicheChannelDnaProfile>(`dna-library/niche-profiles/${nicheId}.json`);
  if (mirror) return nicheChannelDnaProfileSchema.parse(mirror);

  return nicheChannelDnaProfileSchema.parse({
    nicheId,
    defaultAspectRatio: baseAspect,
    defaultLanguage: baseLang,
    brandAssets: {
      brandName: baseBrand,
      logoStorageKey: null,
      accentHex: baseAccent,
      secondaryHex: "#141824",
      watermarkPolicy: "none",
    },
  });
}

export async function upsertNicheDnaProfile(input: NicheChannelDnaProfile): Promise<NicheChannelDnaProfile> {
  const parsed = nicheChannelDnaProfileSchema.parse(input);
  await writeMirror(`dna-library/niche-profiles/${parsed.nicheId}.json`, parsed);
  await tryDb(async () => {
    await db
      .insert(nicheDnaProfiles)
      .values({
        nicheId: parsed.nicheId,
        defaultTemplateId: parsed.defaultTemplateId,
        compatibleTemplateIds: parsed.compatibleTemplateIds,
        defaultGenreSlug: parsed.defaultGenreSlug,
        defaultStylePresetId: parsed.defaultStylePresetId,
        defaultProductionWorkflow: parsed.defaultProductionWorkflow,
        brandAssets: parsed.brandAssets,
        defaultProviderId: parsed.defaultProviderId,
        customMotionRestrictions: parsed.customMotionRestrictions,
        defaultQualityThresholds: parsed.defaultQualityThresholds,
      })
      .onConflictDoUpdate({
        target: nicheDnaProfiles.nicheId,
        set: {
          defaultTemplateId: parsed.defaultTemplateId,
          compatibleTemplateIds: parsed.compatibleTemplateIds,
          defaultGenreSlug: parsed.defaultGenreSlug,
          defaultStylePresetId: parsed.defaultStylePresetId,
          defaultProductionWorkflow: parsed.defaultProductionWorkflow,
          brandAssets: parsed.brandAssets,
          defaultProviderId: parsed.defaultProviderId,
          customMotionRestrictions: parsed.customMotionRestrictions,
          defaultQualityThresholds: parsed.defaultQualityThresholds,
          updatedAt: new Date(),
        },
      });
  });
  return parsed;
}

/**
 * Pins an exact immutable `APPROVED` or `ACTIVE` Video DNA version to a MoonReel project (Section 3).
 * Refuses unapproved (`DRAFT` / `ANALYZED` / `PENDING_REVIEW` / `ARCHIVED`) versions!
 */
export async function pinProjectToApprovedDnaVersion(input: {
  projectId: string;
  templateId: string;
  versionId: string;
  nicheId?: string | null;
  projectOverrides?: ProjectDnaOverrides;
}) {
  const tpl = await getDnaTemplate(input.templateId);
  const ver = await getDnaVersion(input.versionId);
  if (!tpl || !ver || ver.templateId !== tpl.id) {
    throw new Error("Video DNA template or version not found.");
  }
  if (!(IMMUTABLE_DNA_STATUSES as readonly string[]).includes(ver.lifecycleStatus)) {
    throw new Error(
      `Projects may only pin APPROVED or ACTIVE Video DNA versions (received ${ver.lifecycleStatus} v${ver.versionNumber}).`,
    );
  }

  const presets = await listStylePresets();
  const primaryPreset = presets.find((p) => p.id === tpl.stylePresetId)?.payload ?? null;
  const secondaryPreset = presets.find((p) => p.id === tpl.secondaryStylePresetId)?.payload ?? null;
  const channelProfile = input.nicheId ? await getNicheDnaProfile(input.nicheId) : null;
  const overrides = projectDnaOverridesSchema.parse(input.projectOverrides ?? {});

  const parentTpl = tpl.parentTemplateId ? await getDnaTemplate(tpl.parentTemplateId) : null;
  const parentVers = parentTpl ? await listDnaVersionsForTemplate(parentTpl.id) : [];
  const parentDna = parentVers.find((v) => v.id === parentTpl?.activeVersionId)?.sixteenLayers ?? parentVers[0]?.sixteenLayers ?? null;

  const { resolved } = resolveInheritedVideoDna({
    genreDna: parentTpl?.hierarchyLevel === "GENRE" ? parentDna : null,
    subgenreDna: parentTpl?.hierarchyLevel === "SUBGENRE" ? parentDna : null,
    styleTemplateDna: ver.sixteenLayers,
    primaryStylePreset: primaryPreset,
    secondaryHybridStylePreset: secondaryPreset,
    hybridBlendRatio: tpl.hybridBlendRatio,
    channelNicheProfile: channelProfile,
    projectOverrides: overrides,
    strictRejectConflicts: true,
  });

  const binding = {
    projectId: input.projectId,
    templateId: tpl.id,
    pinnedVersionId: ver.id,
    pinnedVersionNumber: ver.versionNumber,
    projectOverrides: overrides,
    resolvedDnaSnapshot: resolved,
    createdAt: new Date().toISOString(),
  };

  await writeMirror(`dna-library/project-bindings/${input.projectId}.json`, binding);
  await tryDb(async () => {
    await db
      .insert(projectDnaBindings)
      .values({
        projectId: binding.projectId,
        templateId: binding.templateId,
        pinnedVersionId: binding.pinnedVersionId,
        pinnedVersionNumber: binding.pinnedVersionNumber,
        projectOverrides: binding.projectOverrides,
        resolvedDnaSnapshot: binding.resolvedDnaSnapshot,
      })
      .onConflictDoUpdate({
        target: projectDnaBindings.projectId,
        set: {
          templateId: binding.templateId,
          pinnedVersionId: binding.pinnedVersionId,
          pinnedVersionNumber: binding.pinnedVersionNumber,
          projectOverrides: binding.projectOverrides,
          resolvedDnaSnapshot: binding.resolvedDnaSnapshot,
        },
      });
  });

  return binding;
}

/**
 * Exports a portable, schema-validated Production Template JSON Bundle (strips any secrets).
 */
export async function exportDnaTemplateBundle(
  templateId: string,
  versionId?: string,
): Promise<VideoDnaExportBundle> {
  const tpl = await getDnaTemplate(templateId);
  if (!tpl) throw new Error("Template not found");
  const versions = await listDnaVersionsForTemplate(tpl.id);
  const ver =
    (versionId ? versions.find((v) => v.id === versionId) : undefined) ??
    versions.find((v) => v.id === tpl.activeVersionId) ??
    versions[0];
  if (!ver) throw new Error("Template version not found");

  const presets = await listStylePresets();
  const linkedPreset = presets.find((p) => p.id === tpl.stylePresetId) ?? null;

  return videoDnaExportBundleSchema.parse({
    bundleFormat: "moonreel-video-dna-bundle",
    bundleVersion: "3.0",
    exportedAt: new Date().toISOString(),
    template: {
      slug: tpl.slug,
      name: tpl.name,
      description: tpl.description,
      hierarchyLevel: tpl.hierarchyLevel,
      genreSlug: tpl.genreSlug,
      subgenreSlug: tpl.subgenreSlug,
      maturity: tpl.maturity,
      lifecycleStatus: tpl.lifecycleStatus,
    },
    version: {
      versionNumber: ver.versionNumber,
      changeSummary: ver.changeSummary,
      checksumSha256: ver.checksumSha256,
      sixteenLayers: ver.sixteenLayers,
    },
    stylePreset: linkedPreset
      ? {
          slug: linkedPreset.slug,
          name: linkedPreset.nameEn,
          payload: linkedPreset.payload,
        }
      : null,
  });
}

/**
 * Imports a Production Template Bundle safely:
 * - Validates full 16-layer schema & checksum
 * - NEVER overwrites an existing template (especially APPROVED/ACTIVE): if slug collides,
 *   creates an isolated imported template in DRAFT/EXPERIMENTAL awaiting owner review!
 */
export async function importDnaTemplateBundle(rawBundle: unknown): Promise<{
  template: DnaTemplateRecord;
  version: DnaVersionRecord;
  slugCollisionRenamed: boolean;
}> {
  const bundle = videoDnaExportBundleSchema.parse(rawBundle);
  const all = await searchDnaTemplates();
  const existing = all.find((t) => t.slug === bundle.template.slug);

  let presetId: string | null = null;
  if (bundle.stylePreset) {
    const presets = await listStylePresets();
    const foundPreset = presets.find((p) => p.slug === bundle.stylePreset!.slug);
    if (foundPreset) {
      presetId = foundPreset.id;
    } else {
      const createdPreset = await createStylePreset({
        slug: bundle.stylePreset.slug,
        nameEn: bundle.stylePreset.name,
        nameVi: bundle.stylePreset.name,
        payload: bundle.stylePreset.payload,
      });
      presetId = createdPreset.id;
    }
  }

  const slugCollisionRenamed = Boolean(existing);
  const targetSlug = slugCollisionRenamed
    ? `${bundle.template.slug}-imported-${randomUUID().slice(0, 5)}`
    : bundle.template.slug;

  const created = await createDnaTemplate({
    slug: targetSlug,
    name: slugCollisionRenamed ? `${bundle.template.name} (Imported)` : bundle.template.name,
    description: bundle.template.description,
    hierarchyLevel: bundle.template.hierarchyLevel,
    genreSlug: bundle.template.genreSlug,
    subgenreSlug: bundle.template.subgenreSlug,
    stylePresetId: presetId,
    maturity: "EXPERIMENTAL",
    initialStatus: "DRAFT",
    sixteenLayers: bundle.version.sixteenLayers,
    changeSummary: `Imported from bundle (${bundle.template.slug} v${bundle.version.versionNumber})`,
  });

  return { ...created, slugCollisionRenamed };
}

export async function upsertAssetBible(input: {
  name: string;
  nicheId?: string | null;
  templateId?: string | null;
  characterIds: string[];
  environments?: { tag: string; name: string; descriptor: string; lightingDirection: string }[];
  props?: { tag: string; name: string; descriptor: string; scaleAnchor: string }[];
  brandAssets?: NicheChannelDnaProfile["brandAssets"];
}) {
  const id = randomUUID();
  const record = {
    id,
    name: input.name,
    nicheId: input.nicheId ?? null,
    templateId: input.templateId ?? null,
    characterIds: input.characterIds,
    environments: input.environments ?? [],
    props: input.props ?? [],
    brandAssets: input.brandAssets ?? null,
    createdAt: new Date().toISOString(),
  };
  await writeMirror(`dna-library/asset-bibles/${id}.json`, record);
  await tryDb(async () => {
    await db.insert(assetBibles).values({
      id,
      name: record.name,
      nicheId: record.nicheId,
      templateId: record.templateId,
      characterIds: record.characterIds,
      environments: record.environments,
      props: record.props,
      brandAssets: record.brandAssets,
    });
  });
  return record;
}
