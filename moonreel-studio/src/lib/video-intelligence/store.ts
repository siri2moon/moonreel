/**
 * Durable Persistence Layer for Video Intelligence Studio 
 *
 * Writes & reads from PostgreSQL via Drizzle ORM (`vi_reference_analyses`,
 * `vi_multi_reference_studies`, `vi_video_dna_library`, `vi_taxonomy_nodes`)
 * when PostgreSQL is reachable, while keeping an atomic local JSON mirror under
 * `STORAGE_DIR/intelligence/` via `resolveKey()` so CLI tools, tests, and
 * offline studio previews work seamlessly in all environments.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  projects,
  shorts,
  viMultiReferenceStudies,
  viReferenceAnalyses,
  viTaxonomyNodes,
  viVideoDnaLibrary,
} from "@/db/schema";
import type { VideoDna } from "@/lib/contracts/universal-studio";
import { fileUrl, resolveKey } from "@/lib/storage";
import type {
  HierarchicalGenreClassification,
  MultiReferenceStudyRecord,
  ProductionRecipe,
  ProposedTaxonomyNode,
  ReferenceAnalysisRecord,
} from "./schema";
import { ALL_STARTER_TAXONOMY_NODES } from "./taxonomy";

export interface SavedVideoDnaEntry {
  id: string;
  slug: string;
  name: string;
  version: number;
  status: "draft" | "approved" | "archived";
  sourceAnalysisId: string | null;
  sourceStudyId: string | null;
  dnaPayload: VideoDna;
  recipePayload: ProductionRecipe | null;
  classificationPayload: HierarchicalGenreClassification | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExistingMoonReelVideoOption {
  id: string;
  kind: "project" | "short";
  title: string;
  aspectRatio: "9:16" | "16:9";
  videoStorageKey: string;
  videoUrl: string | null;
}

async function tryDb<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  if (!process.env.DATABASE_URL) return { ok: false };
  try {
    const value = await fn();
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

async function writeMirrorJson(relKey: string, payload: unknown): Promise<void> {
  const abs = resolveKey(relKey);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, JSON.stringify(payload, null, 2), "utf-8");
}

async function readMirrorJson<T>(relKey: string): Promise<T | null> {
  try {
    const abs = resolveKey(relKey);
    const txt = await readFile(abs, "utf-8");
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

function rowToAnalysisRecord(row: typeof viReferenceAnalyses.$inferSelect): ReferenceAnalysisRecord {
  return {
    id: row.id,
    title: row.title,
    inputSource: row.inputSource,
    sourceUrl: row.sourceUrl,
    moonreelProjectId: row.moonreelProjectId,
    videoStorageKey: row.videoStorageKey,
    storyboardStorageKey: row.storyboardStorageKey,
    videomdStorageKey: row.videomdStorageKey,
    sha256: row.sha256,
    status: row.status,
    error: row.error,
    processingTimeMs: row.processingTimeMs,
    stages: row.stages ?? [],
    mediaInfo: row.mediaInfo ?? null,
    shots: row.shots ?? [],
    speech: row.speech ?? null,
    audioSummary: row.audioSummary ?? null,
    evidenceLedger: row.evidenceLedger ?? [],
    classification: row.classification ?? null,
    recipe: row.recipe ?? null,
    videomdText: row.videomdText ?? "",
    unsupportedCapabilities: row.unsupportedCapabilities ?? [],
    savedDnaId: row.savedDnaId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function seedStarterTaxonomyNodesIfPossible(): Promise<void> {
  await tryDb(async () => {
    for (const node of ALL_STARTER_TAXONOMY_NODES) {
      await db
        .insert(viTaxonomyNodes)
        .values({
          slug: node.slug,
          axis: node.axis,
          parentSlug: node.parentSlug,
          labelEn: node.labelEn,
          labelVi: node.labelVi,
          isStarter: true,
          isUserConfirmed: false,
        })
        .onConflictDoNothing();
    }
  });
}

export async function saveProposedTaxonomyNode(node: ProposedTaxonomyNode, userConfirmed = true): Promise<void> {
  const entry = {
    slug: node.proposedSlug,
    axis: node.axis,
    parentSlug: node.parentSlug,
    labelEn: node.labelEn,
    labelVi: node.labelVi,
    descriptionEn: node.triggerEvidence,
    descriptionVi: node.triggerEvidence,
    isStarter: false,
    isUserConfirmed: userConfirmed,
  };
  await writeMirrorJson(`intelligence/taxonomy/${node.proposedSlug}.json`, entry);
  await tryDb(async () => {
    await db
      .insert(viTaxonomyNodes)
      .values(entry)
      .onConflictDoUpdate({
        target: viTaxonomyNodes.slug,
        set: {
          labelEn: entry.labelEn,
          labelVi: entry.labelVi,
          isUserConfirmed: userConfirmed,
          updatedAt: new Date(),
        },
      });
  });
}

export async function listCustomTaxonomyNodes(): Promise<
  { slug: string; axis: string; labelEn: string; labelVi: string }[]
> {
  const dbRes = await tryDb(async () => {
    const rows = await db.select().from(viTaxonomyNodes);
    return rows
      .filter((r) => !r.isStarter)
      .map((r) => ({ slug: r.slug, axis: r.axis, labelEn: r.labelEn, labelVi: r.labelVi }));
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;

  try {
    const dir = resolveKey("intelligence/taxonomy");
    const files = await readdir(dir);
    const out: { slug: string; axis: string; labelEn: string; labelVi: string }[] = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const item = await readMirrorJson<{ slug: string; axis: string; labelEn: string; labelVi: string }>(
        `intelligence/taxonomy/${f}`,
      );
      if (item) out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

export async function upsertReferenceAnalysis(record: ReferenceAnalysisRecord): Promise<ReferenceAnalysisRecord> {
  const updated: ReferenceAnalysisRecord = {
    ...record,
    updatedAt: new Date().toISOString(),
  };
  await writeMirrorJson(`intelligence/analyses/${updated.id}/record.json`, updated);

  await tryDb(async () => {
    await db
      .insert(viReferenceAnalyses)
      .values({
        id: updated.id,
        title: updated.title,
        inputSource: updated.inputSource,
        sourceUrl: updated.sourceUrl,
        moonreelProjectId: updated.moonreelProjectId,
        videoStorageKey: updated.videoStorageKey,
        storyboardStorageKey: updated.storyboardStorageKey,
        videomdStorageKey: updated.videomdStorageKey,
        sha256: updated.sha256,
        status: updated.status,
        error: updated.error,
        processingTimeMs: updated.processingTimeMs,
        stages: updated.stages,
        mediaInfo: updated.mediaInfo,
        shots: updated.shots,
        speech: updated.speech,
        audioSummary: updated.audioSummary,
        evidenceLedger: updated.evidenceLedger,
        classification: updated.classification,
        recipe: updated.recipe,
        videomdText: updated.videomdText,
        unsupportedCapabilities: updated.unsupportedCapabilities,
        savedDnaId: updated.savedDnaId,
      })
      .onConflictDoUpdate({
        target: viReferenceAnalyses.id,
        set: {
          title: updated.title,
          status: updated.status,
          error: updated.error,
          processingTimeMs: updated.processingTimeMs,
          storyboardStorageKey: updated.storyboardStorageKey,
          videomdStorageKey: updated.videomdStorageKey,
          stages: updated.stages,
          mediaInfo: updated.mediaInfo,
          shots: updated.shots,
          speech: updated.speech,
          audioSummary: updated.audioSummary,
          evidenceLedger: updated.evidenceLedger,
          classification: updated.classification,
          recipe: updated.recipe,
          videomdText: updated.videomdText,
          unsupportedCapabilities: updated.unsupportedCapabilities,
          savedDnaId: updated.savedDnaId,
          updatedAt: new Date(),
        },
      });
  });

  return updated;
}

/** Several analyses by id in one query; ids that are not found are absent from the map. */
export async function getReferenceAnalyses(ids: string[]): Promise<Map<string, ReferenceAnalysisRecord>> {
  const out = new Map<string, ReferenceAnalysisRecord>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const dbRes = await tryDb(async () =>
    db.select().from(viReferenceAnalyses).where(inArray(viReferenceAnalyses.id, unique)),
  );
  if (dbRes.ok) for (const row of dbRes.value) out.set(row.id, rowToAnalysisRecord(row));
  for (const id of unique) {
    if (out.has(id)) continue;
    // File mirror, used when the database is unavailable; a local read, not a query.
    const mirrored = await readMirrorJson<ReferenceAnalysisRecord>(`intelligence/analyses/${id}/record.json`);
    if (mirrored) out.set(id, mirrored);
  }
  return out;
}

export async function getReferenceAnalysis(id: string): Promise<ReferenceAnalysisRecord | null> {
  const dbRes = await tryDb(async () => {
    const row = await db.query.viReferenceAnalyses.findFirst({
      where: eq(viReferenceAnalyses.id, id),
    });
    return row ? rowToAnalysisRecord(row) : null;
  });
  if (dbRes.ok && dbRes.value) return dbRes.value;
  return readMirrorJson<ReferenceAnalysisRecord>(`intelligence/analyses/${id}/record.json`);
}

export async function listReferenceAnalyses(): Promise<ReferenceAnalysisRecord[]> {
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select()
      .from(viReferenceAnalyses)
      .orderBy(desc(viReferenceAnalyses.createdAt))
      .limit(100);
    return rows.map(rowToAnalysisRecord);
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;

  try {
    const dir = resolveKey("intelligence/analyses");
    const entries = await readdir(dir, { withFileTypes: true });
    const records: ReferenceAnalysisRecord[] = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const rec = await readMirrorJson<ReferenceAnalysisRecord>(`intelligence/analyses/${ent.name}/record.json`);
      if (rec) records.push(rec);
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function saveMultiReferenceStudy(study: MultiReferenceStudyRecord): Promise<MultiReferenceStudyRecord> {
  await writeMirrorJson(`intelligence/studies/${study.id}.json`, study);
  await tryDb(async () => {
    await db
      .insert(viMultiReferenceStudies)
      .values({
        id: study.id,
        title: study.title,
        referenceIds: study.referenceIds,
        payload: study,
      })
      .onConflictDoUpdate({
        target: viMultiReferenceStudies.id,
        set: { title: study.title, payload: study, updatedAt: new Date() },
      });
  });
  return study;
}

export async function listMultiReferenceStudies(): Promise<MultiReferenceStudyRecord[]> {
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select()
      .from(viMultiReferenceStudies)
      .orderBy(desc(viMultiReferenceStudies.createdAt))
      .limit(30);
    return rows.map((r) => r.payload);
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;

  try {
    const dir = resolveKey("intelligence/studies");
    const files = await readdir(dir);
    const out: MultiReferenceStudyRecord[] = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const item = await readMirrorJson<MultiReferenceStudyRecord>(`intelligence/studies/${f}`);
      if (item) out.push(item);
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

/**
 * Saves an IP-sanitized Video DNA record into the persistent library.
 * HARD RULE (Section 7): Never overwrite an approved template automatically!
 * If `requestedSlug` belongs to an `approved` DNA/template, a new versioned draft
 * (`<slug>-v<N>`) is created instead while leaving the approved record intact.
 */
export async function saveVideoDnaToLibrary(input: {
  requestedSlug: string;
  name: string;
  dnaPayload: VideoDna;
  recipePayload: ProductionRecipe | null;
  classificationPayload: HierarchicalGenreClassification | null;
  sourceAnalysisId?: string | null;
  sourceStudyId?: string | null;
  approveImmediately?: boolean;
}): Promise<{ entry: SavedVideoDnaEntry; protectedApprovedSlugPreserved: boolean }> {
  const existingList = await listSavedVideoDna();
  const baseSlug = input.requestedSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "video-dna";

  const exactMatch = existingList.find((e) => e.slug === baseSlug);
  let targetSlug = baseSlug;
  let version = 1;
  let targetId = exactMatch?.id ?? randomUUID();
  let protectedApprovedSlugPreserved = false;

  if (exactMatch) {
    if (exactMatch.status === "approved") {
      // NEVER overwrite an approved template! Mint a new versioned draft slug.
      protectedApprovedSlugPreserved = true;
      const samePrefix = existingList.filter((e) => e.slug === baseSlug || e.slug.startsWith(`${baseSlug}-v`));
      version = Math.max(...samePrefix.map((e) => e.version), 1) + 1;
      targetSlug = `${baseSlug}-v${version}`;
      targetId = randomUUID();
    } else {
      version = exactMatch.version;
    }
  }

  const now = new Date().toISOString();
  const status: "draft" | "approved" =
    input.approveImmediately && !protectedApprovedSlugPreserved ? "approved" : "draft";
  const approvedAt = status === "approved" ? now : null;

  const entry: SavedVideoDnaEntry = {
    id: targetId,
    slug: targetSlug,
    name: protectedApprovedSlugPreserved ? `${input.name} (Draft v${version})` : input.name,
    version,
    status,
    sourceAnalysisId: input.sourceAnalysisId ?? null,
    sourceStudyId: input.sourceStudyId ?? null,
    dnaPayload: input.dnaPayload,
    recipePayload: input.recipePayload,
    classificationPayload: input.classificationPayload,
    approvedAt,
    createdAt: exactMatch && !protectedApprovedSlugPreserved ? exactMatch.createdAt : now,
    updatedAt: now,
  };

  await writeMirrorJson(`intelligence/dna/${entry.id}.json`, entry);
  await tryDb(async () => {
    await db
      .insert(viVideoDnaLibrary)
      .values({
        id: entry.id,
        slug: entry.slug,
        name: entry.name,
        version: entry.version,
        status: entry.status,
        sourceAnalysisId: entry.sourceAnalysisId,
        sourceStudyId: entry.sourceStudyId,
        dnaPayload: entry.dnaPayload,
        recipePayload: entry.recipePayload,
        classificationPayload: entry.classificationPayload,
        sanitizationVerified: true,
        approvedAt: approvedAt ? new Date(approvedAt) : null,
      })
      .onConflictDoUpdate({
        target: viVideoDnaLibrary.id,
        set: {
          name: entry.name,
          dnaPayload: entry.dnaPayload,
          recipePayload: entry.recipePayload,
          classificationPayload: entry.classificationPayload,
          status: entry.status,
          approvedAt: approvedAt ? new Date(approvedAt) : null,
          updatedAt: new Date(),
        },
      });
  });

  return { entry, protectedApprovedSlugPreserved };
}

export async function listSavedVideoDna(): Promise<SavedVideoDnaEntry[]> {
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select()
      .from(viVideoDnaLibrary)
      .orderBy(desc(viVideoDnaLibrary.createdAt))
      .limit(100);
    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      version: r.version,
      status: r.status,
      sourceAnalysisId: r.sourceAnalysisId,
      sourceStudyId: r.sourceStudyId,
      dnaPayload: r.dnaPayload,
      recipePayload: r.recipePayload ?? null,
      classificationPayload: r.classificationPayload ?? null,
      approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  });
  if (dbRes.ok && dbRes.value.length > 0) return dbRes.value;

  try {
    const dir = resolveKey("intelligence/dna");
    const files = await readdir(dir);
    const out: SavedVideoDnaEntry[] = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const item = await readMirrorJson<SavedVideoDnaEntry>(`intelligence/dna/${f}`);
      if (item) out.push(item);
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function listExistingMoonReelVideos(): Promise<ExistingMoonReelVideoOption[]> {
  const dbRes = await tryDb(async () => {
    const projRows = await db.select().from(projects).orderBy(desc(projects.updatedAt)).limit(40);
    const shortRows = await db.select().from(shorts).orderBy(desc(shorts.updatedAt)).limit(40);
    const items: ExistingMoonReelVideoOption[] = [];
    for (const p of projRows) {
      if (p.finalVideoPath) {
        items.push({
          id: p.id,
          kind: "project",
          title: p.title,
          aspectRatio: p.aspectRatio,
          videoStorageKey: p.finalVideoPath,
          videoUrl: fileUrl(p.finalVideoPath, p.updatedAt),
        });
      }
    }
    for (const s of shortRows) {
      if (s.videoPath) {
        items.push({
          id: s.id,
          kind: "short",
          title: `Short #${s.index + 1}: ${s.title}`,
          aspectRatio: "9:16",
          videoStorageKey: s.videoPath,
          videoUrl: fileUrl(s.videoPath, s.updatedAt),
        });
      }
    }
    return items;
  });
  return dbRes.ok ? dbRes.value : [];
}
