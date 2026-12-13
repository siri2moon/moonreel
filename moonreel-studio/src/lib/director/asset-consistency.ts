/**
 * UNIVERSAL ASSET CONSISTENCY SYSTEM
 * Manages persistent recurring Characters, Environments & Props (@char_*, @env_*, @prop_*) with:
 * - Persistent UUID & canonical @tag (linking optionally to MoonReel `characters.id` — zero duplication)
 * - Canonical frozen description injected verbatim into every relevant shot prompt
 * - Reference assets normalized/verified to locked project aspect ratio via `sharp`
 * - Append-only version history, approved visual attributes, allowed & forbidden (`never`) variations
 * - Usage history across sessions, projects, scenes & shots
 * - Per-shot state tracking ledger (costumes, held props, locations, physical conditions & 180° continuity)
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { characters } from "@/db/schema";
import { directorAssetStateLedger, directorConsistencyAssets } from "@/db/schema-director";
import { resolveKey } from "@/lib/storage";
import {
  shotAssetContinuityStateSchema,
  universalConsistencyAssetSchema,
  type ShotAssetContinuityState,
  type UniversalConsistencyAsset,
} from "./schema";

function sanitizeTagSlug(raw: string): string {
  return (
    raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32) || "entity"
  );
}

export function buildCanonicalAssetTag(
  assetType: UniversalConsistencyAsset["assetType"],
  nameOrTag: string,
): string {
  if (/^@(char|env|prop)_[a-z0-9_]+$/.test(nameOrTag.trim())) {
    return nameOrTag.trim();
  }
  const prefix = assetType === "CHARACTER" ? "char" : assetType === "ENVIRONMENT" ? "env" : "prop";
  const clean = sanitizeTagSlug(nameOrTag.replace(/^@(char|env|prop)_/i, ""));
  return `@${prefix}_${clean}`;
}

async function writeAssetMirror(asset: UniversalConsistencyAsset): Promise<void> {
  const p = resolveKey(`director/assets/${asset.id}.json`);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(asset, null, 2), "utf8");
}

/**
 * Normalizes or generates a padded/locked reference sheet PNG via `sharp` matching the exact
 * locked project aspect ratio (`9:16` -> 720x1280, `16:9` -> 1280x720) — enforcing STRICT ASPECT RATIO LOCK!
 */
export async function normalizeReferenceImageToLockedAspectRatio(input: {
  assetTag: string;
  role: "turnaround_sheet" | "emotion_sheet" | "angle_3_4_location" | "prop_hero_state" | "prop_variant_state";
  lockedAspectRatio: "9:16" | "16:9";
  sourceImageBuffer?: Buffer | null;
  backgroundHex?: string;
  labelText?: string;
}): Promise<{ storageKey: string; width: number; height: number; aspectRatioVerified: true }> {
  const target = input.lockedAspectRatio === "9:16" ? { w: 720, h: 1280 } : { w: 1280, h: 720 };
  const bgHex = input.backgroundHex ?? "#F8F6EF";
  const cleanName = input.assetTag.replace(/^@/, "");
  const storageKey = `director/reference-sheets/${cleanName}-${input.role}-${input.lockedAspectRatio.replace(":", "x")}.png`;
  const outAbs = resolveKey(storageKey);
  await mkdir(path.dirname(outAbs), { recursive: true });

  if (input.sourceImageBuffer) {
    await sharp(input.sourceImageBuffer)
      .resize(target.w, target.h, {
        fit: "contain",
        background: bgHex,
      })
      .png()
      .toFile(outAbs);
  } else {
    const safeTitle = (input.labelText ?? `${input.assetTag} [${input.role}]`)
      .replace(/[<>&"']/g, "")
      .slice(0, 64);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${target.w}" height="${target.h}" viewBox="0 0 ${target.w} ${target.h}">
      <rect width="100%" height="100%" fill="${bgHex}"/>
      <rect x="28" y="28" width="${target.w - 56}" height="${target.h - 56}" rx="18" fill="none" stroke="#18181B" stroke-width="4" stroke-dasharray="10 8"/>
      <text x="60" y="86" font-family="sans-serif" font-size="28" font-weight="bold" fill="#18181B">${safeTitle}</text>
      <text x="60" y="126" font-family="sans-serif" font-size="20" fill="#52525B">STRICT ASPECT RATIO LOCK: ${input.lockedAspectRatio} (${target.w}x${target.h})</text>
      <circle cx="${Math.round(target.w * 0.3)}" cy="${Math.round(target.h * 0.5)}" r="54" fill="none" stroke="#18181B" stroke-width="6"/>
      <line x1="${Math.round(target.w * 0.3)}" y1="${Math.round(target.h * 0.5) + 54}" x2="${Math.round(target.w * 0.3)}" y2="${Math.round(target.h * 0.5) + 190}" stroke="#18181B" stroke-width="6"/>
      <circle cx="${Math.round(target.w * 0.7)}" cy="${Math.round(target.h * 0.5)}" r="54" fill="none" stroke="#1D4ED8" stroke-width="6"/>
      <line x1="${Math.round(target.w * 0.7)}" y1="${Math.round(target.h * 0.5) + 54}" x2="${Math.round(target.w * 0.7)}" y2="${Math.round(target.h * 0.5) + 190}" stroke="#1D4ED8" stroke-width="6"/>
    </svg>`;
    await sharp(Buffer.from(svg)).png().toFile(outAbs);
  }

  const meta = await sharp(outAbs).metadata();
  if (meta.width !== target.w || meta.height !== target.h) {
    throw new Error(`Aspect ratio lock verification failed for ${storageKey}`);
  }
  return { storageKey, width: target.w, height: target.h, aspectRatioVerified: true };
}

/**
 * Registers a new persistent Universal Consistency Asset or versions an existing one (`versionNumber + 1`).
 */
export async function registerOrUpdateConsistencyAsset(input: {
  id?: string;
  canonicalTag?: string;
  assetType: "CHARACTER" | "ENVIRONMENT" | "PROP";
  linkedMoonReelCharacterId?: string | null;
  name: string;
  canonicalDescription: string;
  approvedVisualAttributes?: string[];
  allowedVariationRules?: string[];
  forbiddenVariationRules?: string[];
  scaleAnchor?: Partial<UniversalConsistencyAsset["scaleAnchor"]>;
  lockedAspectRatio?: "9:16" | "16:9";
  generateReferenceSheets?: boolean;
  changeReason?: string;
}): Promise<UniversalConsistencyAsset> {
  const tag = buildCanonicalAssetTag(input.assetType, input.canonicalTag ?? input.name);
  const existing = await getConsistencyAssetByTagOrId(input.id ?? tag);
  const now = new Date().toISOString();
  const ar = input.lockedAspectRatio ?? "9:16";

  const approvedAttrs = input.approvedVisualAttributes ?? existing?.approvedVisualAttributes ?? [];
  const allowedVars = input.allowedVariationRules ?? existing?.allowedVariationRules ?? ["contextual lighting shift"];
  const forbiddenVars =
    input.forbiddenVariationRules ??
    existing?.forbiddenVariationRules ??
    ["unexpected facial redesign", "unapproved costume color swap"];

  const referenceAssets = [...(existing?.referenceAssets ?? [])];
  if (input.generateReferenceSheets && referenceAssets.filter((r) => r.aspectRatio === ar).length === 0) {
    if (input.assetType === "CHARACTER") {
      const turn = await normalizeReferenceImageToLockedAspectRatio({
        assetTag: tag,
        role: "turnaround_sheet",
        lockedAspectRatio: ar,
        labelText: `${input.name} (${tag}) — 4-View Turnaround`,
      });
      const emo = await normalizeReferenceImageToLockedAspectRatio({
        assetTag: tag,
        role: "emotion_sheet",
        lockedAspectRatio: ar,
        labelText: `${input.name} (${tag}) — Emotion Sheet`,
      });
      referenceAssets.push(
        {
          role: "turnaround_sheet",
          storageKey: turn.storageKey,
          aspectRatio: ar,
          aspectRatioLockedAndVerified: true,
          generationPrompt: `STRICT ASPECT RATIO LOCK (${ar}): 4-view turnaround reference sheet (front, side, 3/4, back) for ${input.canonicalDescription}. Plain neutral background, zero text.`,
        },
        {
          role: "emotion_sheet",
          storageKey: emo.storageKey,
          aspectRatio: ar,
          aspectRatioLockedAndVerified: true,
          generationPrompt: `STRICT ASPECT RATIO LOCK (${ar}): Character emotion close-up sheet (neutral, determined, surprised, worried) for ${input.canonicalDescription}. Exact same hair and outfit.`,
        },
      );
    } else if (input.assetType === "ENVIRONMENT") {
      const loc = await normalizeReferenceImageToLockedAspectRatio({
        assetTag: tag,
        role: "angle_3_4_location",
        lockedAspectRatio: ar,
        labelText: `${input.name} (${tag}) — 3/4 Spatial Anchor`,
      });
      referenceAssets.push({
        role: "angle_3_4_location",
        storageKey: loc.storageKey,
        aspectRatio: ar,
        aspectRatioLockedAndVerified: true,
        generationPrompt: `STRICT ASPECT RATIO LOCK (${ar}): Empty 3/4 establishing spatial layout of ${input.canonicalDescription} with clear foreground/midground/background landmarks and consistent primary light vector.`,
      });
    } else {
      const propHero = await normalizeReferenceImageToLockedAspectRatio({
        assetTag: tag,
        role: "prop_hero_state",
        lockedAspectRatio: ar,
        labelText: `${input.name} (${tag}) — Prop Scale Sheet`,
      });
      referenceAssets.push({
        role: "prop_hero_state",
        storageKey: propHero.storageKey,
        aspectRatio: ar,
        aspectRatioLockedAndVerified: true,
        generationPrompt: `STRICT ASPECT RATIO LOCK (${ar}): Detailed hero prop sheet for ${input.canonicalDescription} showing front/side geometry and human-hand scale reference.`,
      });
    }
  }

  const nextVersion = existing ? existing.versionNumber + 1 : 1;
  const historyEntry = {
    versionNumber: nextVersion,
    canonicalDescription: input.canonicalDescription.trim(),
    approvedVisualAttributes: approvedAttrs,
    allowedVariationRules: allowedVars,
    forbiddenVariationRules: forbiddenVars,
    changeReason: input.changeReason ?? (existing ? "Updated canonical attributes" : "Initial canonical asset lock"),
    createdAt: now,
  };

  const record = universalConsistencyAssetSchema.parse({
    id: existing?.id ?? input.id ?? randomUUID(),
    canonicalTag: tag,
    assetType: input.assetType,
    linkedMoonReelCharacterId:
      input.linkedMoonReelCharacterId !== undefined
        ? input.linkedMoonReelCharacterId
        : (existing?.linkedMoonReelCharacterId ?? null),
    name: input.name.trim(),
    canonicalDescription: input.canonicalDescription.trim(),
    scaleAnchor: {
      actualHeightOrSize: input.scaleAnchor?.actualHeightOrSize ?? existing?.scaleAnchor.actualHeightOrSize ?? "standard human scale",
      everydayComparison: input.scaleAnchor?.everydayComparison ?? existing?.scaleAnchor.everydayComparison ?? "proportional to standard doorway",
      humanReferenceRatio: input.scaleAnchor?.humanReferenceRatio ?? existing?.scaleAnchor.humanReferenceRatio ?? 1,
      isNonStandardScale: input.scaleAnchor?.isNonStandardScale ?? existing?.scaleAnchor.isNonStandardScale ?? false,
    },
    referenceAssets,
    versionNumber: nextVersion,
    versionHistory: [...(existing?.versionHistory ?? []), historyEntry],
    approvedVisualAttributes: approvedAttrs,
    allowedVariationRules: allowedVars,
    forbiddenVariationRules: forbiddenVars,
    usageHistory: existing?.usageHistory ?? [],
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });

  await writeAssetMirror(record);
  try {
    await db
      .insert(directorConsistencyAssets)
      .values({
        id: record.id,
        canonicalTag: record.canonicalTag,
        assetType: record.assetType,
        linkedCharacterId: record.linkedMoonReelCharacterId,
        name: record.name,
        canonicalDescription: record.canonicalDescription,
        versionNumber: record.versionNumber,
        payload: record,
      })
      .onConflictDoUpdate({
        target: directorConsistencyAssets.canonicalTag,
        set: {
          name: record.name,
          canonicalDescription: record.canonicalDescription,
          versionNumber: record.versionNumber,
          linkedCharacterId: record.linkedMoonReelCharacterId,
          payload: record,
          updatedAt: new Date(),
        },
      });
  } catch {
    // Mirror persisted
  }

  return record;
}

export async function listConsistencyAssets(): Promise<UniversalConsistencyAsset[]> {
  try {
    const rows = await db.select().from(directorConsistencyAssets);
    if (rows.length > 0) {
      return rows.map((r) => universalConsistencyAssetSchema.parse(r.payload));
    }
  } catch {
    // Fallback to mirror
  }

  try {
    const dir = resolveKey("director/assets");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
    const out: UniversalConsistencyAsset[] = [];
    for (const f of files) {
      out.push(universalConsistencyAssetSchema.parse(JSON.parse(await readFile(path.join(dir, f), "utf8"))));
    }
    return out;
  } catch {
    return [];
  }
}

export async function getConsistencyAssetByTagOrId(tagOrId: string): Promise<UniversalConsistencyAsset | null> {
  const all = await listConsistencyAssets();
  const norm = tagOrId.trim().toLowerCase();
  return (
    all.find((a) => a.id.toLowerCase() === norm || a.canonicalTag.toLowerCase() === norm) ?? null
  );
}

/**
 * Syncs existing MoonReel `characters` table rows into Universal Consistency Assets without duplicating data!
 */
export async function importExistingMoonReelCharactersIntoRegistry(
  lockedAspectRatio: "9:16" | "16:9" = "9:16",
): Promise<UniversalConsistencyAsset[]> {
  const synced: UniversalConsistencyAsset[] = [];
  try {
    const [nativeChars, registered] = await Promise.all([db.select().from(characters), listConsistencyAssets()]);
    // Look assets up in memory: one read for all characters instead of one per character.
    const byTag = new Map(registered.map((a) => [a.canonicalTag.toLowerCase(), a]));
    for (const ch of nativeChars) {
      const tag = buildCanonicalAssetTag("CHARACTER", ch.name);
      const existing = byTag.get(tag.trim().toLowerCase());
      if (existing) {
        synced.push(existing);
        continue;
      }
      const created = await registerOrUpdateConsistencyAsset({
        canonicalTag: tag,
        assetType: "CHARACTER",
        linkedMoonReelCharacterId: ch.id,
        name: ch.name,
        canonicalDescription: `${ch.name}: ${ch.appearance}. Personality cue: ${ch.personality || "natural expressive presence"}.`,
        approvedVisualAttributes: [ch.appearance],
        allowedVariationRules: ["contextual lighting and posture matching scene emotion"],
        forbiddenVariationRules: ["changing hair color or primary outfit", "adding extra accessories"],
        lockedAspectRatio,
        generateReferenceSheets: false,
        changeReason: "Synced from existing MoonReel characters table",
      });
      synced.push(created);
      byTag.set(created.canonicalTag.toLowerCase(), created);
    }
  } catch {
    // Ignore when DB has no legacy characters yet
  }
  return synced;
}

/**
 * Extracts recurring Characters, Environments, and Props from a script and registers/reuses
 * canonical Universal Consistency Assets.
 */
export async function extractAndRegisterAssetsFromScript(input: {
  scriptText: string;
  genreSlug: string;
  lockedAspectRatio: "9:16" | "16:9";
  generateReferenceSheets?: boolean;
}): Promise<UniversalConsistencyAsset[]> {
  await importExistingMoonReelCharactersIntoRegistry(input.lockedAspectRatio);
  const existing = await listConsistencyAssets();
  const matched: UniversalConsistencyAsset[] = [];

  // 1. Reuse any existing registered asset mentioned by @tag or name in the script
  for (const a of existing) {
    if (
      input.scriptText.toLowerCase().includes(a.canonicalTag.toLowerCase()) ||
      input.scriptText.toLowerCase().includes(a.name.toLowerCase())
    ) {
      matched.push(a);
    }
  }

  // 2. Detect explicit Speaker/Character cues (`Name:` or capitalized proper names) or create lead protagonist
  const speakerMatches = Array.from(input.scriptText.matchAll(/^([A-ZÀ-Ỹ][\p{L}]{1,18})\s*:/gmu)).map(
    (m) => m[1],
  );
  const uniqueSpeakers = Array.from(new Set(speakerMatches)).slice(0, 3);

  if (uniqueSpeakers.length > 0) {
    for (const sp of uniqueSpeakers) {
      if (matched.some((m) => m.name.toLowerCase() === sp.toLowerCase())) continue;
      const charAsset = await registerOrUpdateConsistencyAsset({
        assetType: "CHARACTER",
        name: sp,
        canonicalDescription: `${sp} — recurring lead character with consistent facial proportions, signature silhouette, and locked primary outfit tailored to ${input.genreSlug}.`,
        approvedVisualAttributes: ["locked facial proportions", "consistent primary wardrobe"],
        allowedVariationRules: ["posture, gaze, and contextual weather/lighting state"],
        forbiddenVariationRules: ["unexplained wardrobe swap", "face morphing", "extra limbs"],
        lockedAspectRatio: input.lockedAspectRatio,
        generateReferenceSheets: input.generateReferenceSheets,
      });
      matched.push(charAsset);
    }
  } else if (!matched.some((m) => m.assetType === "CHARACTER")) {
    const defaultLead = await registerOrUpdateConsistencyAsset({
      canonicalTag: `@char_lead_${sanitizeTagSlug(input.genreSlug).slice(0, 12)}`,
      assetType: "CHARACTER",
      name: "Nhân vật Chính (Lead Presenter)",
      canonicalDescription: `Consistent recurring protagonist for ${input.genreSlug}: clean memorable silhouette, locked primary outfit colors, expressive eyes and natural hand gestures.`,
      approvedVisualAttributes: ["signature silhouette", "locked primary outfit"],
      allowedVariationRules: ["gesture, expression, and physical lighting adaptation"],
      forbiddenVariationRules: ["changing outfit mid-video", "random hats or glasses appearing"],
      lockedAspectRatio: input.lockedAspectRatio,
      generateReferenceSheets: input.generateReferenceSheets,
    });
    matched.push(defaultLead);
  }

  // 3. Ensure at least one canonical Environment asset
  if (!matched.some((m) => m.assetType === "ENVIRONMENT")) {
    const envAsset = await registerOrUpdateConsistencyAsset({
      canonicalTag: `@env_stage_${sanitizeTagSlug(input.genreSlug).slice(0, 12)}`,
      assetType: "ENVIRONMENT",
      name: `Bối cảnh Chính (${input.genreSlug})`,
      canonicalDescription: `Primary ${input.genreSlug} stage environment with fixed spatial landmarks (left entry anchor, center focal work area, right background depth anchor) and consistent key light direction.`,
      approvedVisualAttributes: ["fixed spatial landmarks", "consistent primary light direction"],
      allowedVariationRules: ["camera angle shifts along approved 180-degree axis"],
      forbiddenVariationRules: ["mirroring room geography", "random sci-fi clutter"],
      lockedAspectRatio: input.lockedAspectRatio,
      generateReferenceSheets: input.generateReferenceSheets,
    });
    matched.push(envAsset);
  }

  // 4. Ensure at least one canonical Prop asset when tangible prop keywords appear or in Cinematic mode
  const propMatch = input.scriptText.match(
    /\b(đèn lồng|đồng hồ|cuốn sổ|chìa khóa|kính lúp|bức thư|ô dù|lantern|clock|notebook|key|magnifying glass|letter|umbrella)\b/i,
  );
  if (propMatch || input.generateReferenceSheets) {
    const propWord = propMatch ? propMatch[1] : "Key Focal Prop";
    const tag = buildCanonicalAssetTag("PROP", propWord);
    if (!matched.some((m) => m.canonicalTag === tag)) {
      const propAsset = await registerOrUpdateConsistencyAsset({
        canonicalTag: tag,
        assetType: "PROP",
        name: propWord,
        canonicalDescription: `Canonical hero prop (${propWord}): fixed material finish, invariant color accent, and palm-relative scale anchor across every close-up and wide shot.`,
        approvedVisualAttributes: ["invariant material and color", "consistent hand-relative scale"],
        allowedVariationRules: ["active/open/lit functional state when triggered by character contact"],
        forbiddenVariationRules: ["spontaneous size change", "disappearing while held"],
        lockedAspectRatio: input.lockedAspectRatio,
        generateReferenceSheets: input.generateReferenceSheets,
      });
      matched.push(propAsset);
    }
  }

  return matched;
}

/**
 * Injects verbatim canonical descriptors, current state, Scale Law (if applicable), and forbidden
 * variation constraints into an independent shot prompt so stateless video models never drift!
 */
export function injectCanonicalAssetsIntoShotPrompt(input: {
  assets: UniversalConsistencyAsset[];
  continuityStates: ShotAssetContinuityState[];
}): {
  descriptorBlocks: string[];
  forbiddenNegatives: string[];
} {
  const descriptorBlocks: string[] = [];
  const forbiddenNegatives: string[] = [];

  for (const asset of input.assets) {
    const st = input.continuityStates.find((s) => s.assetId === asset.id);
    const stateSuffix = st
      ? ` [Active state: costume=${st.costumeState}, prop=${st.propStateAndHolder}, anchor=${st.locationAnchor}, condition=${st.physicalCondition}, facing=${st.screenDirectionFacing}]`
      : "";

    const scaleClause = asset.scaleAnchor.isNonStandardScale
      ? ` [THE SCALE LAW: ${asset.canonicalTag} measures ${asset.scaleAnchor.actualHeightOrSize} (${asset.scaleAnchor.everydayComparison}), silhouette >=${asset.scaleAnchor.humanReferenceRatio}x adjacent human reference]`
      : "";

    descriptorBlocks.push(
      `${asset.canonicalTag} (${asset.assetType}): ${asset.canonicalDescription}${stateSuffix}${scaleClause}`,
    );
    forbiddenNegatives.push(...asset.forbiddenVariationRules.map((rule) => `no ${rule} on ${asset.canonicalTag}`));
  }

  return {
    descriptorBlocks,
    forbiddenNegatives: Array.from(new Set(forbiddenNegatives)),
  };
}

/**
 * Tracks state continuity (costume, held props, location, physical condition, 180° facing)
 * across sequential shots and validates against forbidden variations or unmotivated state jumps.
 */
export function buildAndValidateShotContinuityLedger(input: {
  shots: Array<{
    id: string;
    shotIndex: number;
    sceneId: string;
    actionSummary: string;
    narrationExcerpt: string;
  }>;
  assets: UniversalConsistencyAsset[];
}): Map<string, ShotAssetContinuityState[]> {
  const perShotMap = new Map<string, ShotAssetContinuityState[]>();
  const lastStateByAsset = new Map<string, ShotAssetContinuityState>();
  const primaryEnv = input.assets.find((a) => a.assetType === "ENVIRONMENT");

  for (const shot of input.shots) {
    const text = `${shot.actionSummary} ${shot.narrationExcerpt}`.toLowerCase();
    const shotStates: ShotAssetContinuityState[] = [];

    for (const asset of input.assets) {
      const prev = lastStateByAsset.get(asset.id);
      const isWetCue = /\b(mưa|ướt|bão|rain|wet|storm)\b/i.test(text);
      const isLitOrOpenCue = /\b(thắp|mở|bật sáng|light|lit|open|unlock)\b/i.test(text);

      const physicalCondition = isWetCue
        ? "rain_dampened"
        : prev?.physicalCondition === "rain_dampened"
          ? "rain_dampened"
          : "intact_dry";

      const propStateAndHolder =
        asset.assetType === "PROP"
          ? isLitOrOpenCue
            ? "activated_in_hand"
            : prev?.propStateAndHolder ?? "carried_closed"
          : isLitOrOpenCue
            ? "interacting_with_focal_prop"
            : prev?.propStateAndHolder ?? "hands_visible";

      const costumeState = prev?.costumeState ?? "canonical_locked_outfit";
      const locationAnchor = primaryEnv?.canonicalTag ?? prev?.locationAnchor ?? "primary_stage";
      const screenDirectionFacing: ShotAssetContinuityState["screenDirectionFacing"] =
        prev?.screenDirectionFacing ?? (shot.shotIndex % 2 === 0 ? "three_quarter" : "frontal");

      // Check if shot text accidentally triggers any forbiddenVariationRules
      const violatedForbidden = asset.forbiddenVariationRules.filter((rule) =>
        text.includes(rule.toLowerCase()),
      );
      const notes: string[] = [];
      if (violatedForbidden.length > 0) {
        notes.push(
          `Blocked forbidden variation [${violatedForbidden.join(", ")}] on ${asset.canonicalTag}; enforcing canonical descriptor.`,
        );
      } else if (prev) {
        notes.push(`Carried continuity from shot #${shot.shotIndex}: ${physicalCondition}, ${costumeState}.`);
      } else {
        notes.push(`Initialized canonical state for ${asset.canonicalTag}.`);
      }

      const state = shotAssetContinuityStateSchema.parse({
        assetId: asset.id,
        canonicalTag: asset.canonicalTag,
        assetType: asset.assetType,
        costumeState,
        propStateAndHolder,
        locationAnchor,
        physicalCondition,
        screenDirectionFacing,
        continuityValid: violatedForbidden.length === 0,
        continuityNotes: notes,
      });

      lastStateByAsset.set(asset.id, state);
      shotStates.push(state);
    }

    perShotMap.set(shot.id, shotStates);
  }

  return perShotMap;
}

export async function recordAssetUsageAndLedgerInDb(input: {
  sessionId: string;
  projectId: string | null;
  assets: UniversalConsistencyAsset[];
  shots: Array<{
    id: string;
    shotIndex: number;
    sceneId: string;
    assetContinuityStates: ShotAssetContinuityState[];
  }>;
}): Promise<void> {
  const now = new Date().toISOString();

  // 1. Append usage history on each asset (computed in memory, then one UPDATE for all of them)
  const updatedAssets: UniversalConsistencyAsset[] = [];
  for (const asset of input.assets) {
    const newUsages = input.shots
      .filter((sh) => sh.assetContinuityStates.some((st) => st.assetId === asset.id))
      .map((sh) => {
        const st = sh.assetContinuityStates.find((s) => s.assetId === asset.id)!;
        return {
          sessionId: input.sessionId,
          projectId: input.projectId,
          sceneId: sh.sceneId,
          shotId: sh.id,
          appliedStateSummary: `${st.costumeState} | ${st.propStateAndHolder} | ${st.physicalCondition}`,
          usedAt: now,
        };
      });
    if (newUsages.length === 0) continue;
    updatedAssets.push(
      universalConsistencyAssetSchema.parse({
        ...asset,
        usageHistory: [...asset.usageHistory.slice(-40), ...newUsages],
        updatedAt: now,
      }),
    );
  }
  // JSON mirrors on disk: independent file writes, not queries.
  await Promise.all(updatedAssets.map((a) => writeAssetMirror(a)));
  if (updatedAssets.length > 0) {
    try {
      const values = sql.join(
        updatedAssets.map((a) => sql`(${a.id}::uuid, ${JSON.stringify(a)}::jsonb)`),
        sql`, `,
      );
      await db.execute(
        sql`UPDATE director_consistency_assets AS t SET payload = v.payload, updated_at = now() FROM (VALUES ${values}) AS v(id, payload) WHERE t.id = v.id`,
      );
    } catch {
      // Mirror saved
    }
  }

  // 2. Persist per-shot continuity ledger rows: replace the session's rows with one multi-row insert.
  const ledgerRows = input.shots.flatMap((sh) =>
    sh.assetContinuityStates.map((st) => ({
      sessionId: input.sessionId,
      shotId: sh.id,
      shotIndex: sh.shotIndex,
      assetId: st.assetId,
      canonicalTag: st.canonicalTag,
      stateSnapshot: st,
      continuityValid: st.continuityValid,
    })),
  );
  try {
    await db.delete(directorAssetStateLedger).where(eq(directorAssetStateLedger.sessionId, input.sessionId));
    // Rows carry 7 parameters each; chunks keep long videos under Postgres' 65535-parameter limit.
    for (let i = 0; i < ledgerRows.length; i += 1000) {
      await db.insert(directorAssetStateLedger).values(ledgerRows.slice(i, i + 1000));
    }
  } catch {
    // Offline fallback OK
  }
}
