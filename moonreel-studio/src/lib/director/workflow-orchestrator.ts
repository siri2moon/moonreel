/**
 * UNIVERSAL DIRECTOR WORKFLOW ORCHESTRATOR
 * Unifies all structured modules through ONE project & 5-tier timeline model:
 *   Creative brief -> Genre selection -> Video DNA resolution -> Script validation ->
 *   Narrative beats -> Scene breakdown -> Shot planning -> Asset extraction ->
 *   Storyboard -> Prompt compilation -> Production plan -> Review.
 *
 * Supports:
 *   - Inputs from 1-sentence brief (`L1_ONE_LINER`) to outline (`L2_OUTLINE`) to completed script (`L3_COMPLETE_SCRIPT`)
 *   - Cryptographically locked scripts (`isScriptLocked` + `lockedScriptSha256`) that NEVER rewrite source narration
 *   - Audio-timestamp-controlled scene & shot durations for locked narration
 *   - All 5 Production Modes (`FAST_MODE`, `STANDARD_MODE`, `CINEMATIC_MODE`, `REFERENCE_MODE`, `SCRIPT_LOCK_MODE`)
 *   - Individual shot regeneration (surgical single-shot update preserving untouched shots)
 *   - Production approval & direct sync into native MoonReel `projects` + `scenes` tables!
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { desc, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { niches, projects, scenes } from "@/db/schema";
import { directorSessions } from "@/db/schema-director";
import {
  COMFYUI_EXTERNAL_CAPABILITIES,
  MUSE2API_V15_CAPABILITIES,
  type ProviderCapabilities,
} from "@/lib/contracts/universal-studio";
import { resolveKey } from "@/lib/storage";
import {
  BUILTIN_PROVIDER_CAPABILITIES,
  buildStarterSixteenLayerDna,
} from "@/lib/video-dna/defaults";
import {
  getDnaTemplate,
  getNicheDnaProfile,
  listDnaVersionsForTemplate,
  listStylePresets,
  listTemplateReferenceLinks,
  pinProjectToApprovedDnaVersion,
} from "@/lib/video-dna/crud";
import { resolveInheritedVideoDna } from "@/lib/video-dna/inheritance";
import { IMMUTABLE_DNA_STATUSES, type SixteenLayerVideoDna } from "@/lib/video-dna/schema";
import { getReferenceAnalyses } from "@/lib/video-intelligence/store";
import {
  buildAndValidateShotContinuityLedger,
  extractAndRegisterAssetsFromScript,
  injectCanonicalAssetsIntoShotPrompt,
  listConsistencyAssets,
  recordAssetUsageAndLedgerInDb,
} from "./asset-consistency";
import {
  auditAndRepairShotPhysicalRealism,
  buildCinematicFilmPackage,
  compileCinematicShotPrompts,
} from "./cinematic-engine";
import {
  evaluateCodeProductionRouting,
  executeSandboxedCodeShotRender,
} from "./code-sandbox-engine";
import {
  buildHandDrawnDirectorPlan,
  segmentScriptIntoSemanticUnits,
} from "./hand-drawn-engine";
import {
  generateOrExpandScriptWithLlm,
  validateOrExpandScriptSync,
  type ScriptLlmAdapter,
} from "./narrative-script-engine";
import {
  DIRECTOR_WORKFLOW_STAGES,
  codeSceneProductionSpecSchema,
  directorAudioSettingsSchema,
  directorCameraSettingsSchema,
  directorMotionSettingsSchema,
  directorProductionSessionSchema,
  type AudioCueTimestamp,
  type DirectorProductionMode,
  type DirectorProductionSession,
  type DirectorSceneNode,
  type DirectorShotNode,
  type DirectorStyleEngine,
  type DirectorWorkflowStage,
  type NarrativeBeatNode,
  type ScriptInputLevel,
} from "./schema";
import {
  compileStickmanShotPrompts,
  getStickmanStyleByIdOrSlug,
} from "./stickman-engine";
import {
  assembleMultiLevelTimeline,
  validateMultiLevelTimeline,
} from "./timeline-engine";

const execFileAsync = promisify(execFile);

export class LockedScriptMutationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockedScriptMutationError";
  }
}

export function computeScriptSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function getProviderCapabilitiesById(providerId: string): ProviderCapabilities {
  return (
    BUILTIN_PROVIDER_CAPABILITIES.find((p) => p.providerId === providerId) ??
    (providerId === "comfyui-external" ? COMFYUI_EXTERNAL_CAPABILITIES : MUSE2API_V15_CAPABILITIES)
  );
}

export function classifyScriptInputLevel(rawText: string): ScriptInputLevel {
  const trimmed = rawText.trim();
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const sentences = trimmed.split(/[.!?。！？]+/).filter((s) => s.trim().length > 0);
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;

  if (sentences.length <= 1 && lines.length <= 1 && wordCount <= 28) {
    return "L1_ONE_LINER";
  }
  if (sentences.length <= 4 && wordCount <= 75) {
    return "L2_OUTLINE";
  }
  return "L3_COMPLETE_SCRIPT";
}

/**
 * Expands a 1-sentence brief (`L1_ONE_LINER`) or short outline (`L2_OUTLINE`) into a complete
 * multi-beat narration script ONLY when the script is NOT locked!
 */
export function validateOrExpandScript(input: {
  rawText: string;
  inputLevel: ScriptInputLevel;
  isScriptLocked: boolean;
  language: string;
  genreSlug: string;
}): string {
  return validateOrExpandScriptSync(input);
}

export function requiredGatesForProductionMode(mode: DirectorProductionMode): DirectorWorkflowStage[] {
  switch (mode) {
    case "FAST_MODE":
      return ["REVIEW"];
    case "STANDARD_MODE":
      return ["ASSET_EXTRACTION", "STORYBOARD", "REVIEW"];
    case "CINEMATIC_MODE":
      return ["SCRIPT_VALIDATION", "ASSET_EXTRACTION", "STORYBOARD", "PRODUCTION_PLAN", "REVIEW"];
    case "REFERENCE_MODE":
      return ["VIDEO_DNA_RESOLUTION", "STORYBOARD", "REVIEW"];
    case "SCRIPT_LOCK_MODE":
      return ["SCRIPT_VALIDATION", "STORYBOARD", "REVIEW"];
  }
}

async function probeLockedAudioDurationSec(audioStorageKey: string | null): Promise<number | null> {
  if (!audioStorageKey) return null;
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "json",
      resolveKey(audioStorageKey),
    ]);
    const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
    const dur = Number(parsed.format?.duration ?? 0);
    return dur > 0 ? dur : null;
  } catch {
    return null;
  }
}

async function renderStoryboardFramePng(input: {
  sessionId: string;
  shotId: string;
  shotNumber: number;
  aspectRatio: "9:16" | "16:9";
  bgHex: string;
  inkHex: string;
  accentHex: string;
  framingLabel: string;
  cameraMove: string;
  actionSummary: string;
  narrationExcerpt: string;
}): Promise<string> {
  const dim = input.aspectRatio === "9:16" ? { w: 540, h: 960 } : { w: 960, h: 540 };
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");

  const key = `director/sessions/${input.sessionId}/storyboard/${input.shotId}.png`;
  const abs = resolveKey(key);
  await mkdir(path.dirname(abs), { recursive: true });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${dim.w}" height="${dim.h}" viewBox="0 0 ${dim.w} ${dim.h}">
    <rect width="100%" height="100%" fill="${input.bgHex}"/>
    <rect x="18" y="18" width="${dim.w - 36}" height="${Math.round(dim.h * 0.84) - 18}" rx="14" fill="none" stroke="${input.inkHex}" stroke-opacity="0.28" stroke-width="3"/>
    <rect x="34" y="34" width="150" height="38" rx="8" fill="${input.accentHex}"/>
    <text x="109" y="59" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="bold" fill="#FFFFFF">SHOT #${String(input.shotNumber).padStart(2, "0")}</text>
    <text x="200" y="60" font-family="sans-serif" font-size="17" font-weight="600" fill="${input.inkHex}">${esc(`${input.framingLabel} · ${input.cameraMove}`.slice(0, 42))}</text>
    <circle cx="${Math.round(dim.w * 0.5)}" cy="${Math.round(dim.h * 0.42)}" r="46" fill="none" stroke="${input.inkHex}" stroke-width="6"/>
    <line x1="${Math.round(dim.w * 0.5)}" y1="${Math.round(dim.h * 0.42) + 46}" x2="${Math.round(dim.w * 0.5)}" y2="${Math.round(dim.h * 0.42) + 150}" stroke="${input.inkHex}" stroke-width="6"/>
    <line x1="${Math.round(dim.w * 0.5) - 52}" y1="${Math.round(dim.h * 0.42) + 84}" x2="${Math.round(dim.w * 0.5) + 56}" y2="${Math.round(dim.h * 0.42) + 66}" stroke="${input.accentHex}" stroke-width="6"/>
    <text x="${Math.round(dim.w * 0.5)}" y="${Math.round(dim.h * 0.74)}" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="600" fill="${input.inkHex}">${esc(input.actionSummary.slice(0, 56))}</text>
    <text x="${Math.round(dim.w * 0.5)}" y="${Math.round(dim.h * 0.91)}" text-anchor="middle" font-family="sans-serif" font-size="17" fill="${input.inkHex}" fill-opacity="0.82">${esc(input.narrationExcerpt.slice(0, 62))}</text>
  </svg>`;

  await sharp(Buffer.from(svg)).png().toFile(abs);
  return key;
}

async function writeSessionMirror(session: DirectorProductionSession): Promise<void> {
  const p = resolveKey(`director/sessions/${session.id}/session.json`);
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(session, null, 2), "utf8");
}

async function persistDirectorSession(session: DirectorProductionSession): Promise<void> {
  await writeSessionMirror(session);
  try {
    await db
      .insert(directorSessions)
      .values({
        id: session.id,
        title: session.title,
        projectId: session.projectId,
        nicheId: session.nicheId,
        genreSlug: session.genreSlug,
        dnaTemplateId: session.dnaTemplateId,
        pinnedDnaVersionId: session.pinnedDnaVersionId,
        productionMode: session.productionMode,
        styleEngine: session.styleEngine,
        selectedStickmanStyleId: session.selectedStickmanStyleId,
        providerId: session.providerId,
        scriptInputLevel: session.scriptInputLevel,
        creativeBriefInput: session.creativeBriefInput,
        validatedScriptText: session.validatedScriptText,
        isScriptLocked: session.isScriptLocked,
        lockedScriptSha256: session.lockedScriptSha256,
        audioCueTimestamps: session.audioCueTimestamps,
        currentStage: session.currentStage,
        productionApproved: session.productionApproved,
        cinematicPackage: session.cinematicPackage,
        handDrawnShots: session.handDrawnShots,
        timeline: session.timeline,
        sessionPayload: session,
        masterPreviewVideoKey: session.masterPreviewVideoKey,
      })
      .onConflictDoUpdate({
        target: directorSessions.id,
        set: {
          title: session.title,
          projectId: session.projectId,
          genreSlug: session.genreSlug,
          productionMode: session.productionMode,
          styleEngine: session.styleEngine,
          selectedStickmanStyleId: session.selectedStickmanStyleId,
          providerId: session.providerId,
          validatedScriptText: session.validatedScriptText,
          isScriptLocked: session.isScriptLocked,
          lockedScriptSha256: session.lockedScriptSha256,
          audioCueTimestamps: session.audioCueTimestamps,
          currentStage: session.currentStage,
          productionApproved: session.productionApproved,
          cinematicPackage: session.cinematicPackage,
          handDrawnShots: session.handDrawnShots,
          timeline: session.timeline,
          sessionPayload: session,
          masterPreviewVideoKey: session.masterPreviewVideoKey,
          updatedAt: new Date(),
        },
      });
  } catch (err) {
    // Re-throw PostgreSQL locked-script trigger exceptions so security enforcement is never swallowed!
    if (err instanceof Error && /Locked script in Director session/i.test(err.message)) {
      throw new LockedScriptMutationError(err.message);
    }
  }
}

/**
 * Executes the complete 12-Stage Universal Director Workflow and returns a unified
 * `DirectorProductionSession` persisted in PostgreSQL + storage mirror!
 */
export async function createDirectorProductionSession(input: {
  title?: string;
  creativeBriefOrScript: string;
  genreSlug?: string;
  nicheId?: string | null;
  dnaTemplateId?: string | null;
  dnaVersionId?: string | null;
  productionMode?: DirectorProductionMode;
  styleEngine?: DirectorStyleEngine;
  selectedStickmanStyleId?: string | null;
  providerId?: string;
  aspectRatio?: "9:16" | "16:9";
  language?: string;
  lockScript?: boolean;
  audioCueTimestamps?: AudioCueTimestamp[];
  lockedNarrationAudioKey?: string | null;
  allowMultiShotClipPacking?: boolean;
  llmAdapter?: ScriptLlmAdapter | null;
  allowLiveProviderChat?: boolean;
}): Promise<DirectorProductionSession> {
  const sessionId = randomUUID();
  const now = new Date().toISOString();
  const productionMode: DirectorProductionMode = input.productionMode ?? "STANDARD_MODE";
  const styleEngine: DirectorStyleEngine = input.styleEngine ?? "STICKMAN_ENGINE";
  const isScriptLocked = Boolean(input.lockScript || productionMode === "SCRIPT_LOCK_MODE");

  // Stage 1 & 2: Creative Brief & Genre Selection
  const inputLevel = classifyScriptInputLevel(input.creativeBriefOrScript);
  const nicheProfile = input.nicheId ? await getNicheDnaProfile(input.nicheId).catch(() => null) : null;
  const genreSlug = input.genreSlug ?? nicheProfile?.defaultGenreSlug ?? "education";

  // Stage 3: Video DNA Resolution (strictly pinned when dnaTemplateId provided or in REFERENCE_MODE)
  let resolvedDna: SixteenLayerVideoDna = buildStarterSixteenLayerDna({
    mainGenreSlug: genreSlug,
    aspectRatio: input.aspectRatio ?? nicheProfile?.defaultAspectRatio ?? "9:16",
  });
  let pinnedDnaVersionId: string | null = null;
  const effectiveTemplateId = input.dnaTemplateId ?? nicheProfile?.defaultTemplateId ?? null;
  const quarantinedReferenceTokens: string[] = [];

  if (effectiveTemplateId) {
    const tpl = await getDnaTemplate(effectiveTemplateId);
    if (!tpl && productionMode === "REFERENCE_MODE") {
      throw new Error("REFERENCE_MODE requires a valid approved Video DNA template.");
    }
    if (tpl) {
      const versions = await listDnaVersionsForTemplate(tpl.id);
      const targetVer =
        (input.dnaVersionId ? versions.find((v) => v.id === input.dnaVersionId) : undefined) ??
        versions.find((v) => v.id === tpl.activeVersionId) ??
        versions.find((v) => (IMMUTABLE_DNA_STATUSES as readonly string[]).includes(v.lifecycleStatus));

      if (!targetVer || !(IMMUTABLE_DNA_STATUSES as readonly string[]).includes(targetVer.lifecycleStatus)) {
        if (productionMode === "REFERENCE_MODE") {
          throw new Error("REFERENCE_MODE strictly requires an APPROVED or ACTIVE Video DNA version.");
        }
      } else {
        pinnedDnaVersionId = targetVer.id;
        const presets = await listStylePresets();
        const p1 = presets.find((p) => p.id === tpl.stylePresetId)?.payload ?? null;
        const p2 = presets.find((p) => p.id === tpl.secondaryStylePresetId)?.payload ?? null;
        const inherited = resolveInheritedVideoDna({
          styleTemplateDna: targetVer.sixteenLayers,
          primaryStylePreset: p1,
          secondaryHybridStylePreset: p2,
          hybridBlendRatio: tpl.hybridBlendRatio,
          channelNicheProfile: nicheProfile,
          projectOverrides: input.aspectRatio
            ? { aspectRatioOverride: input.aspectRatio, customProhibitedCharacteristics: [] }
            : undefined,
          strictRejectConflicts: true,
        });
        resolvedDna = inherited.resolved;

        const refLinks = await listTemplateReferenceLinks(tpl.id);
        const analyses = await getReferenceAnalyses(refLinks.flatMap((lk) => (lk.analysisId ? [lk.analysisId] : [])));
        for (const lk of refLinks) {
          if (!lk.analysisId) continue;
          const ana = analyses.get(lk.analysisId);
          if (ana?.recipe?.quarantinedReferenceSpecificContent) {
            quarantinedReferenceTokens.push(
              ...ana.recipe.quarantinedReferenceSpecificContent.detectedOnScreenTextLiterals,
              ...ana.recipe.quarantinedReferenceSpecificContent.detectedTranscriptSnippets,
            );
          }
        }
      }
    }
  } else if (productionMode === "REFERENCE_MODE") {
    throw new Error("REFERENCE_MODE requires selecting an APPROVED or ACTIVE Video DNA template.");
  }

  const aspectRatio = input.aspectRatio ?? resolvedDna.visual.params.aspectRatio;
  const language = input.language ?? resolvedDna.voice.params.defaultLanguage ?? "vi";
  const providerId = input.providerId ?? resolvedDna.generation.params.defaultProviderId ?? "muse2api";
  const providerCapabilities = getProviderCapabilitiesById(providerId);

  // Stage 4: Script Validation, Real Configurable LLM / Genre Grammar Expansion & Lock Enforcement
  const expandedScriptRes = await generateOrExpandScriptWithLlm({
    rawText: input.creativeBriefOrScript,
    inputLevel,
    isScriptLocked,
    language,
    genreSlug,
    dna: resolvedDna,
    llmAdapter: input.llmAdapter,
    allowLiveProviderChat: input.allowLiveProviderChat,
  });
  const validatedScriptText = expandedScriptRes.scriptText;

  if (quarantinedReferenceTokens.length > 0) {
    const lower = validatedScriptText.toLowerCase();
    const leaked = quarantinedReferenceTokens
      .map((t) => t.trim().toLowerCase())
      .find((t) => t.length >= 12 && lower.includes(t));
    if (leaked) {
      throw new Error(
        `Anti-Clone Originality violation in Director Engine: script contains quarantined reference content "${leaked}".`,
      );
    }
  }

  const lockedScriptSha256 = isScriptLocked ? computeScriptSha256(validatedScriptText) : null;

  // Resolve audio cue timestamps when supplied or when locked audio file is attached
  const probedAudioSec = await probeLockedAudioDurationSec(input.lockedNarrationAudioKey ?? null);
  let audioCues: AudioCueTimestamp[] = input.audioCueTimestamps ? [...input.audioCueTimestamps] : [];

  const semanticUnits = segmentScriptIntoSemanticUnits(
    validatedScriptText,
    resolvedDna.timeline.params.medianShotDurationSec,
    resolvedDna.voice.params.targetWordsPerMinute,
    { preserveExactLines: isScriptLocked },
  );

  if (audioCues.length === 0 && probedAudioSec !== null) {
    // Proportionally distribute probed locked audio duration across semantic units by word weight
    const weights = semanticUnits.map((u) => Math.max(1, u.narration.length));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    let cursor = 0;
    audioCues = semanticUnits.map((u, idx) => {
      const share = (weights[idx] / totalWeight) * probedAudioSec;
      const startSec = Number(cursor.toFixed(3));
      const endSec =
        idx === semanticUnits.length - 1 ? Number(probedAudioSec.toFixed(3)) : Number((cursor + share).toFixed(3));
      cursor = endSec;
      return { cueIndex: idx, startSec, endSec, text: u.narration };
    });
  }

  // Stage 5 & 6: Narrative Beats & Scene Breakdown
  const sceneCount = audioCues.length > 0 ? audioCues.length : semanticUnits.length;
  const rawScenes: Omit<DirectorSceneNode, "shotIds">[] = [];
  let narrativeCursor = 0;

  for (let i = 0; i < sceneCount; i++) {
    const cue = audioCues[i];
    const unit = semanticUnits[Math.min(i, semanticUnits.length - 1)];
    const startSec = cue ? cue.startSec : Number(narrativeCursor.toFixed(3));
    const dur = cue ? Math.max(0.5, cue.endSec - cue.startSec) : unit.durationSec;
    const endSec = cue ? cue.endSec : Number((startSec + dur).toFixed(3));
    narrativeCursor = endSec;

    rawScenes.push({
      id: `scene_${String(i + 1).padStart(2, "0")}`,
      sceneIndex: i,
      beatId: "", // Assigned below
      title: `Scene ${i + 1}`,
      locationTag: `@env_stage_1`,
      timeOfDay: i % 3 === 2 ? "golden_hour" : "day",
      narrationText: cue ? cue.text : unit.narration,
      audioCueStartSec: startSec,
      audioCueEndSec: endSec,
    });
  }

  const beatRoles: NarrativeBeatNode["role"][] =
    rawScenes.length === 1
      ? ["golden_hook"]
      : rawScenes.length === 2
        ? ["golden_hook", "payoff_resolution"]
        : ["golden_hook", "escalation_mechanism", "payoff_resolution"];

  const narrativeBeats: NarrativeBeatNode[] = beatRoles.map((role, bIdx) => {
    const startSceneIdx = Math.floor((bIdx * rawScenes.length) / beatRoles.length);
    const endSceneIdx = Math.max(
      startSceneIdx,
      Math.floor(((bIdx + 1) * rawScenes.length) / beatRoles.length) - 1,
    );
    const beatId = `beat_${String(bIdx + 1).padStart(2, "0")}`;
    for (let s = startSceneIdx; s <= endSceneIdx; s++) {
      rawScenes[s].beatId = beatId;
    }
    return {
      id: beatId,
      beatIndex: bIdx,
      role,
      summary: rawScenes
        .slice(startSceneIdx, endSceneIdx + 1)
        .map((s) => s.narrationText)
        .join(" ")
        .slice(0, 160),
      narrativeStartSec: rawScenes[startSceneIdx].audioCueStartSec,
      narrativeEndSec: rawScenes[endSceneIdx].audioCueEndSec,
    };
  });
  for (const sc of rawScenes) {
    if (!sc.beatId) sc.beatId = narrativeBeats[narrativeBeats.length - 1].id;
  }

  // Stage 8: Universal Asset Extraction & Reference Sheet Locking
  const extractedAssets = await extractAndRegisterAssetsFromScript({
    scriptText: validatedScriptText,
    genreSlug,
    lockedAspectRatio: aspectRatio,
    generateReferenceSheets: productionMode === "CINEMATIC_MODE" || styleEngine === "CINEMATIC_FILM_ENGINE",
  });
  const primaryEnvTag =
    extractedAssets.find((a) => a.assetType === "ENVIRONMENT")?.canonicalTag ?? "@env_stage_1";
  for (const sc of rawScenes) {
    sc.locationTag = primaryEnvTag;
  }

  // Stage 7, 9, 10: Shot Planning (1 scene -> 1..N shots!), Storyboard & Prompt Compilation
  const stickmanStyle = await getStickmanStyleByIdOrSlug(input.selectedStickmanStyleId ?? "B1");
  const handDrawnShots =
    styleEngine === "HAND_DRAWN_ENGINE"
      ? buildHandDrawnDirectorPlan({
          scriptText: validatedScriptText,
          language,
          aspectRatio,
          fixedCanvasHex: resolvedDna.visual.params.fixedCanvasHex ?? "#F8F6EF",
          wpm: resolvedDna.voice.params.targetWordsPerMinute,
          providerCapabilities,
        })
      : [];

  const allowedMoves =
    resolvedDna.camera.params.lockedTripodOnly || stickmanStyle.motionRestrictions.lockedCameraRequired
      ? ["static"]
      : resolvedDna.camera.params.allowedCameraMoves.length > 0
        ? resolvedDna.camera.params.allowedCameraMoves
        : ["static", "slow_push_in", "gentle_pan"];

  const draftShots: Array<{
    id: string;
    shotIndex: number;
    sceneId: string;
    plannedDurationSec: number;
    framing: DirectorShotNode["framing"];
    cameraMove: string;
    actionSummary: string;
    narrationExcerpt: string;
    matchCutWithNext: boolean;
  }> = [];

  for (const sc of rawScenes) {
    const sceneDuration = Math.max(1.2, Number((sc.audioCueEndSec - sc.audioCueStartSec).toFixed(3)));
    // Split scene into 2 planned shots in CINEMATIC_MODE or whenever sceneDuration > 5.8s
    // (demonstrating 1 Narrative Scene -> Multiple Planned Shots!)
    const shouldSplitIntoTwoShots =
      !isScriptLocked &&
      ((productionMode === "CINEMATIC_MODE" && sceneDuration >= 3.6) || sceneDuration > 5.8);

    if (shouldSplitIntoTwoShots) {
      const d1 = Number((sceneDuration * 0.55).toFixed(3));
      const d2 = Number(Math.max(0.8, sceneDuration - d1).toFixed(3));
      const words = sc.narrationText.split(/\s+/);
      const midWord = Math.max(1, Math.ceil(words.length * 0.55));
      const partA = words.slice(0, midWord).join(" ");
      const partB = words.slice(midWord).join(" ") || partA;

      const idxA = draftShots.length;
      draftShots.push({
        id: `shot_${String(idxA + 1).padStart(3, "0")}`,
        shotIndex: idxA,
        sceneId: sc.id,
        plannedDurationSec: d1,
        framing: sc.sceneIndex === 0 ? "medium" : "wide_establishing",
        cameraMove: allowedMoves[idxA % allowedMoves.length],
        actionSummary: `Establish scene action & spatial contact: ${partA}`,
        narrationExcerpt: partA,
        matchCutWithNext: true,
      });

      const idxB = draftShots.length;
      draftShots.push({
        id: `shot_${String(idxB + 1).padStart(3, "0")}`,
        shotIndex: idxB,
        sceneId: sc.id,
        plannedDurationSec: d2,
        framing: "closeup_insert",
        cameraMove: allowedMoves[idxB % allowedMoves.length],
        actionSummary: `Close-up causal detail & emotional reaction: ${partB}`,
        narrationExcerpt: partB,
        matchCutWithNext: false,
      });
    } else {
      const idx = draftShots.length;
      draftShots.push({
        id: `shot_${String(idx + 1).padStart(3, "0")}`,
        shotIndex: idx,
        sceneId: sc.id,
        plannedDurationSec: sceneDuration,
        framing: idx === 0 ? "medium" : idx % 3 === 1 ? "wide_establishing" : "medium_closeup",
        cameraMove: allowedMoves[idx % allowedMoves.length],
        actionSummary: sc.narrationText,
        narrationExcerpt: sc.narrationText,
        matchCutWithNext: false,
      });
    }
  }

  // Physical realism audit & repair across all shots
  const physicalAudits = [];
  for (const dsh of draftShots) {
    const audited = auditAndRepairShotPhysicalRealism({
      shotId: dsh.id,
      actionSummary: dsh.actionSummary,
    });
    dsh.actionSummary = audited.repairedActionSummary;
    physicalAudits.push(audited.audit);
  }

  // Per-shot Universal Asset Continuity State Tracking
  const continuityMap = buildAndValidateShotContinuityLedger({
    shots: draftShots,
    assets: extractedAssets,
  });

  // Compile prompts & render storyboard preview frames
  const compiledShots: DirectorShotNode[] = [];
  for (let i = 0; i < draftShots.length; i++) {
    const dsh = draftShots[i];
    const states = continuityMap.get(dsh.id) ?? [];
    const injected = injectCanonicalAssetsIntoShotPrompt({
      assets: extractedAssets,
      continuityStates: states,
    });

    const codeRoute = evaluateCodeProductionRouting({
      narrationOrAction: dsh.narrationExcerpt,
      styleEngine,
      stickmanEngineGroup: styleEngine === "STICKMAN_ENGINE" ? stickmanStyle.engineGroup : null,
      stickmanStyleId: styleEngine === "STICKMAN_ENGINE" ? stickmanStyle.styleId : null,
    });

    let keyframePrompt = "";
    let motionPrompt = "";
    let negativePrompt = "";
    let codeSpec = null;
    let previewKey: string | null = null;

    if (styleEngine === "HAND_DRAWN_ENGINE") {
      const hd = handDrawnShots[Math.min(i, handDrawnShots.length - 1)];
      keyframePrompt = `${hd.imagePrompt} Active Canonical Cast/Props: ${injected.descriptorBlocks.join(" | ")}.`;
      motionPrompt = hd.motionPrompt;
      negativePrompt = [
        "black background, beige gradient, sticky notes, rounded text cards, photorealism, 3D CGI",
        ...injected.forbiddenNegatives,
      ].join(", ");
    } else if (styleEngine === "CINEMATIC_FILM_ENGINE" || productionMode === "CINEMATIC_MODE") {
      const compiled = compileCinematicShotPrompts({
        aspectRatio,
        framing: dsh.framing,
        cameraMove: dsh.cameraMove,
        cameraAngle: "eye_level",
        actionSummary: dsh.actionSummary,
        plannedDurationSec: dsh.plannedDurationSec,
        geoLayoutSummary: `${primaryEnvTag}: 45° key light camera-left, locked 180° South axis`,
        injectedAssetDescriptors: injected.descriptorBlocks,
        forbiddenNegatives: injected.forbiddenNegatives,
        i2vStaticSubtraction: true,
        providerCapabilities,
      });
      keyframePrompt = compiled.keyframePrompt;
      motionPrompt = compiled.motionPrompt;
      negativePrompt = compiled.negativePrompt;
    } else {
      const compiled = compileStickmanShotPrompts({
        style: stickmanStyle,
        aspectRatio,
        actionSummary: dsh.actionSummary,
        cameraMove: dsh.cameraMove,
        framing: dsh.framing,
        injectedAssetDescriptors: injected.descriptorBlocks,
        plannedDurationSec: dsh.plannedDurationSec,
      });
      keyframePrompt = compiled.keyframePrompt;
      motionPrompt = compiled.motionPrompt;
      negativePrompt = [compiled.negativePrompt, ...injected.forbiddenNegatives].filter(Boolean).join(", ");
    }

    if (codeRoute.shouldUseCodeEngine) {
      const dim = aspectRatio === "9:16" ? { w: 720, h: 1280 } : { w: 1280, h: 720 };
      const bgHex =
        styleEngine === "STICKMAN_ENGINE"
          ? stickmanStyle.colorScheme.backgroundHex
          : (resolvedDna.visual.params.fixedCanvasHex ?? "#F8F6EF");
      const inkHex =
        styleEngine === "STICKMAN_ENGINE" ? stickmanStyle.colorScheme.primaryInkHex : "#18181B";

      codeSpec = codeSceneProductionSpecSchema.parse({
        technology: codeRoute.recommendedTechnology,
        provenance: "trusted_builtin",
        routingReason: codeRoute.reason,
        fps: 24,
        width: dim.w,
        height: dim.h,
        durationSec: dsh.plannedDurationSec,
        seed: 100 + i,
        declarativePayload: {
          backgroundHex: bgHex,
          primaryInkHex: inkHex,
          accentHex: "#E63946",
          headline: `Shot ${i + 1}: ${dsh.narrationExcerpt.split(/\s+/).slice(0, 5).join(" ")}`,
          subheadline: dsh.narrationExcerpt.slice(0, 78),
          diagramNodes: dsh.narrationExcerpt
            .split(/[,;—-]/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 3),
          dataSeries: [],
          stickmanPose: i % 2 === 0 ? "explain" : "point_chart",
          crtScanlines: stickmanStyle.styleId === "B3",
          singlePenProgressiveDraw: stickmanStyle.styleId === "B9",
        },
        customRenderExpressionJs: null,
      });

      const renderedCode = await executeSandboxedCodeShotRender({
        sessionId,
        shotId: dsh.id,
        spec: codeSpec,
        encodeMp4: false,
      });
      previewKey = renderedCode.previewPngKey;
    } else {
      previewKey = await renderStoryboardFramePng({
        sessionId,
        shotId: dsh.id,
        shotNumber: i + 1,
        aspectRatio,
        bgHex:
          styleEngine === "HAND_DRAWN_ENGINE"
            ? (resolvedDna.visual.params.fixedCanvasHex ?? "#F8F6EF")
            : styleEngine === "STICKMAN_ENGINE"
              ? stickmanStyle.colorScheme.backgroundHex
              : "#141824",
        inkHex:
          styleEngine === "CINEMATIC_FILM_ENGINE" || productionMode === "CINEMATIC_MODE"
            ? "#F8FAFC"
            : styleEngine === "STICKMAN_ENGINE"
              ? stickmanStyle.colorScheme.primaryInkHex
              : "#18181B",
        accentHex: "#E63946",
        framingLabel: dsh.framing,
        cameraMove: dsh.cameraMove,
        actionSummary: dsh.actionSummary,
        narrationExcerpt: dsh.narrationExcerpt,
      });
    }

    compiledShots.push({
      id: dsh.id,
      shotIndex: i,
      sceneId: dsh.sceneId,
      plannedDurationSec: dsh.plannedDurationSec,
      framing: dsh.framing,
      cameraMove: dsh.cameraMove,
      cameraAngle: "eye_level",
      motionIntensity: styleEngine === "HAND_DRAWN_ENGINE" ? "micro_cutout" : "restrained",
      renderRoute: codeRoute.shouldUseCodeEngine ? "CODE_SANDBOX" : "PROVIDER_VIDEO_MODEL",
      providerId: codeRoute.shouldUseCodeEngine ? "code-motion" : providerId,
      actionSummary: dsh.actionSummary,
      narrationExcerpt: dsh.narrationExcerpt,
      activeAssetTags: extractedAssets.map((a) => a.canonicalTag),
      assetContinuityStates: states,
      firstFramePlan: `Locked ${aspectRatio} Keyframe K_${i + 1}`,
      lastFramePlan: providerCapabilities.supportsLastFrame
        ? `Locked ${aspectRatio} boundary Keyframe K_${i + 2}`
        : "Capability-adapted single First Frame + clean tail hold",
      matchCutWithNext: dsh.matchCutWithNext,
      compiledKeyframePrompt: keyframePrompt,
      compiledMotionPrompt: motionPrompt,
      compiledNegativePrompt: negativePrompt,
      codeProductionSpec: codeSpec,
      storyboardPreviewKey: previewKey,
      revisionCount: 1,
    });
  }

  // Stage 11: Assemble Unified 5-Tier Multi-Level Timeline & Cinematic Package
  const timeline = assembleMultiLevelTimeline({
    clockMode: resolvedDna.editing.params.beatSyncCutting ? "music_grid" : "voice",
    aspectRatio,
    fps: 24,
    beats: narrativeBeats,
    scenes: rawScenes,
    shots: compiledShots,
    providerCapabilities,
    allowMultiShotSingleClipPacking: input.allowMultiShotClipPacking ?? true,
  });

  const timelineCheck = validateMultiLevelTimeline(
    timeline,
    isScriptLocked && audioCues.length > 0 ? audioCues : undefined,
  );
  if (!timelineCheck.valid) {
    throw new Error(`Multi-Level Timeline integrity error: ${timelineCheck.errors.join("; ")}`);
  }

  const cinematicPackage =
    styleEngine === "CINEMATIC_FILM_ENGINE" || productionMode === "CINEMATIC_MODE"
      ? buildCinematicFilmPackage({
          title: input.title?.trim() || validatedScriptText.slice(0, 64),
          validatedScriptText,
          genreSlug,
          language,
          lockedAspectRatio: aspectRatio,
          targetDurationSec: timeline.totalDurationSec,
          assets: extractedAssets,
          shots: compiledShots,
          providerCapabilities,
          physicalRealismAudits: physicalAudits,
        })
      : null;

  const session = directorProductionSessionSchema.parse({
    id: sessionId,
    title: input.title?.trim() || validatedScriptText.split(/[.!?\n]/)[0].slice(0, 72) || "Untitled Director Film",
    projectId: null,
    nicheId: input.nicheId ?? null,
    genreSlug,
    dnaTemplateId: effectiveTemplateId,
    pinnedDnaVersionId,
    productionMode,
    styleEngine,
    selectedStickmanStyleId: styleEngine === "STICKMAN_ENGINE" ? stickmanStyle.styleId : null,
    providerId,
    scriptInputLevel: inputLevel,
    creativeBriefInput: input.creativeBriefOrScript,
    validatedScriptText,
    isScriptLocked,
    lockedScriptSha256,
    audioCueTimestamps: audioCues,
    currentStage: "REVIEW",
    completedStages: [...DIRECTOR_WORKFLOW_STAGES],
    requiredApprovalGates: requiredGatesForProductionMode(productionMode),
    approvedGates: [],
    productionApproved: false,
    cameraSettings: directorCameraSettingsSchema.parse({
      aspectRatio,
      strictAspectRatioLock: true,
      lockedTripodOnly: resolvedDna.camera.params.lockedTripodOnly,
      defaultOpeningFraming: "medium",
      allowedCameraMoves: allowedMoves,
      enforce180DegreeAxis: true,
    }),
    motionSettings: directorMotionSettingsSchema.parse({
      maxOpticalFlow: resolvedDna.motion.params.targetOpticalFlowRange[1],
      i2vStaticPromptSubtraction: resolvedDna.motion.params.i2vPromptSubtractionEnabled,
      paperStopMotionFps: styleEngine === "HAND_DRAWN_ENGINE" ? 12 : null,
      maxChainedContinuationShots: resolvedDna.editing.params.maxChainedContinuationShots,
      forbidLiquidMorphing: true,
    }),
    audioSettings: directorAudioSettingsSchema.parse({
      clockMode: timeline.clockMode,
      language,
      targetWpm: resolvedDna.voice.params.targetWordsPerMinute,
      targetIntegratedLufs: resolvedDna.sound.params.targetIntegratedLufs,
      maxTruePeakDbtp: resolvedDna.sound.params.maxTruePeakDbtp,
      bgmDuckUnderVoiceLinear: resolvedDna.sound.params.bgmDuckLinearUnderVoice,
      lockedNarrationAudioKey: input.lockedNarrationAudioKey ?? null,
    }),
    assetIds: extractedAssets.map((a) => a.id),
    handDrawnShots,
    cinematicPackage,
    timeline,
    regenerationHistory: [],
    masterPreviewVideoKey: null,
    createdAt: now,
    updatedAt: now,
  });

  await persistDirectorSession(session);
  await recordAssetUsageAndLedgerInDb({
    sessionId: session.id,
    projectId: null,
    assets: extractedAssets,
    shots: compiledShots,
  });

  return session;
}

export async function getDirectorSession(sessionId: string): Promise<DirectorProductionSession | null> {
  try {
    const row = await db.query.directorSessions.findFirst({
      where: eq(directorSessions.id, sessionId),
    });
    if (row) {
      return directorProductionSessionSchema.parse(row.sessionPayload);
    }
  } catch {
    // Fallback to mirror
  }

  try {
    const raw = await readFile(resolveKey(`director/sessions/${sessionId}/session.json`), "utf8");
    return directorProductionSessionSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function listDirectorSessions(): Promise<DirectorProductionSession[]> {
  try {
    const rows = await db.select().from(directorSessions).orderBy(desc(directorSessions.updatedAt));
    if (rows.length > 0) {
      return rows.map((r) => directorProductionSessionSchema.parse(r.sessionPayload));
    }
  } catch {
    // Mirror fallback
  }

  try {
    const dir = resolveKey("director/sessions");
    const entries = await readdir(dir, { withFileTypes: true });
    const out: DirectorProductionSession[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      try {
        const raw = await readFile(path.join(dir, e.name, "session.json"), "utf8");
        out.push(directorProductionSessionSchema.parse(JSON.parse(raw)));
      } catch {
        // Ignore partial dir
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

/**
 * Updates a Director Session's script ONLY when unlocked, or when explicit `unlockAuthorization = true`
 * is provided by the owner!
 */
export async function updateDirectorSessionScript(input: {
  sessionId: string;
  newScriptText: string;
  unlockAuthorization?: boolean;
}): Promise<DirectorProductionSession> {
  const session = await getDirectorSession(input.sessionId);
  if (!session) throw new Error("Director session not found.");

  if (session.isScriptLocked && !input.unlockAuthorization) {
    const incomingHash = computeScriptSha256(input.newScriptText);
    if (incomingHash !== session.lockedScriptSha256) {
      throw new LockedScriptMutationError(
        `Script is locked (SHA-256 ${session.lockedScriptSha256?.slice(0, 12)}...). Rewriting a locked script without explicit unlockAuthorization is prohibited.`,
      );
    }
    return session;
  }

  // If explicitly unlocked, temporarily flip DB lock flag off before rebuilding
  if (session.isScriptLocked && input.unlockAuthorization) {
    const unlocked = directorProductionSessionSchema.parse({
      ...session,
      isScriptLocked: false,
      lockedScriptSha256: null,
      updatedAt: new Date().toISOString(),
    });
    await persistDirectorSession(unlocked);
  }

  return createDirectorProductionSession({
    title: session.title,
    creativeBriefOrScript: input.newScriptText,
    genreSlug: session.genreSlug,
    nicheId: session.nicheId,
    dnaTemplateId: session.dnaTemplateId,
    dnaVersionId: session.pinnedDnaVersionId,
    productionMode: session.productionMode === "SCRIPT_LOCK_MODE" ? "STANDARD_MODE" : session.productionMode,
    styleEngine: session.styleEngine,
    selectedStickmanStyleId: session.selectedStickmanStyleId,
    providerId: session.providerId,
    aspectRatio: session.cameraSettings.aspectRatio,
    language: session.audioSettings.language,
    lockScript: false,
  });
}

/**
 * Updates Camera, Motion, or Audio settings on an existing session without losing assets or locked script!
 */
export async function updateDirectorSessionSettings(input: {
  sessionId: string;
  cameraSettings?: Partial<DirectorProductionSession["cameraSettings"]>;
  motionSettings?: Partial<DirectorProductionSession["motionSettings"]>;
  audioSettings?: Partial<DirectorProductionSession["audioSettings"]>;
}): Promise<DirectorProductionSession> {
  const session = await getDirectorSession(input.sessionId);
  if (!session) throw new Error("Director session not found.");

  const updated = directorProductionSessionSchema.parse({
    ...session,
    cameraSettings: directorCameraSettingsSchema.parse({
      ...session.cameraSettings,
      ...(input.cameraSettings ?? {}),
    }),
    motionSettings: directorMotionSettingsSchema.parse({
      ...session.motionSettings,
      ...(input.motionSettings ?? {}),
    }),
    audioSettings: directorAudioSettingsSchema.parse({
      ...session.audioSettings,
      ...(input.audioSettings ?? {}),
    }),
    updatedAt: new Date().toISOString(),
  });

  await persistDirectorSession(updated);
  return updated;
}

/**
 * Section 9 — Individual Shot Regeneration:
 * Surgically regenerates ONLY `shotId` (updating its framing, camera move, action, compiled prompt,
 * and preview frame/sandbox render) while keeping all sibling shots 100% untouched!
 */
export async function regenerateSingleDirectorShot(input: {
  sessionId: string;
  shotId: string;
  overrideActionSummary?: string;
  overrideCameraMove?: string;
  overrideFraming?: DirectorShotNode["framing"];
  overrideDurationSec?: number;
  reason?: string;
}): Promise<DirectorProductionSession> {
  const session = await getDirectorSession(input.sessionId);
  if (!session) throw new Error("Director session not found.");

  const targetIdx = session.timeline.shots.findIndex((s) => s.id === input.shotId);
  if (targetIdx === -1) throw new Error(`Shot ${input.shotId} not found in session timeline.`);

  const oldShot = session.timeline.shots[targetIdx];
  const allAssets = await listConsistencyAssets();
  const sessionAssets = allAssets.filter((a) => session.assetIds.includes(a.id));
  const injected = injectCanonicalAssetsIntoShotPrompt({
    assets: sessionAssets,
    continuityStates: oldShot.assetContinuityStates,
  });

  const nextActionRaw = input.overrideActionSummary?.trim() || oldShot.actionSummary;
  const audited = auditAndRepairShotPhysicalRealism({
    shotId: oldShot.id,
    actionSummary: nextActionRaw,
  });
  const nextAction = audited.repairedActionSummary;
  const nextCam = input.overrideCameraMove?.trim() || oldShot.cameraMove;
  const nextFraming = input.overrideFraming ?? oldShot.framing;
  const nextDuration =
    input.overrideDurationSec && !session.isScriptLocked
      ? input.overrideDurationSec
      : oldShot.plannedDurationSec;

  const stickmanStyle = await getStickmanStyleByIdOrSlug(session.selectedStickmanStyleId ?? "B1");
  const providerCapabilities = getProviderCapabilitiesById(session.providerId);

  let compiledKeyframePrompt = oldShot.compiledKeyframePrompt;
  let compiledMotionPrompt = oldShot.compiledMotionPrompt;
  let compiledNegativePrompt = oldShot.compiledNegativePrompt;

  if (session.styleEngine === "CINEMATIC_FILM_ENGINE" || session.productionMode === "CINEMATIC_MODE") {
    const c = compileCinematicShotPrompts({
      aspectRatio: session.cameraSettings.aspectRatio,
      framing: nextFraming,
      cameraMove: nextCam,
      cameraAngle: oldShot.cameraAngle,
      actionSummary: nextAction,
      plannedDurationSec: nextDuration,
      geoLayoutSummary: "Locked 180° South axis & canonical spatial anchors",
      injectedAssetDescriptors: injected.descriptorBlocks,
      forbiddenNegatives: injected.forbiddenNegatives,
      i2vStaticSubtraction: session.motionSettings.i2vStaticPromptSubtraction,
      providerCapabilities,
    });
    compiledKeyframePrompt = c.keyframePrompt;
    compiledMotionPrompt = c.motionPrompt;
    compiledNegativePrompt = c.negativePrompt;
  } else {
    const c = compileStickmanShotPrompts({
      style: stickmanStyle,
      aspectRatio: session.cameraSettings.aspectRatio,
      actionSummary: nextAction,
      cameraMove: nextCam,
      framing: nextFraming,
      injectedAssetDescriptors: injected.descriptorBlocks,
      plannedDurationSec: nextDuration,
    });
    compiledKeyframePrompt = c.keyframePrompt;
    compiledMotionPrompt = c.motionPrompt;
    compiledNegativePrompt = [c.negativePrompt, ...injected.forbiddenNegatives].filter(Boolean).join(", ");
  }

  const nextRevision = oldShot.revisionCount + 1;
  let nextPreviewKey = oldShot.storyboardPreviewKey;
  let nextCodeSpec = oldShot.codeProductionSpec;

  if (oldShot.renderRoute === "CODE_SANDBOX" && oldShot.codeProductionSpec) {
    nextCodeSpec = codeSceneProductionSpecSchema.parse({
      ...oldShot.codeProductionSpec,
      durationSec: nextDuration,
      seed: oldShot.codeProductionSpec.seed + nextRevision,
      declarativePayload: {
        ...oldShot.codeProductionSpec.declarativePayload,
        subheadline: nextAction.slice(0, 78),
      },
    });
    const rendered = await executeSandboxedCodeShotRender({
      sessionId: session.id,
      shotId: `${oldShot.id}-r${nextRevision}`,
      spec: nextCodeSpec,
      encodeMp4: false,
    });
    nextPreviewKey = rendered.previewPngKey;
  } else {
    nextPreviewKey = await renderStoryboardFramePng({
      sessionId: session.id,
      shotId: `${oldShot.id}-r${nextRevision}`,
      shotNumber: oldShot.shotIndex + 1,
      aspectRatio: session.cameraSettings.aspectRatio,
      bgHex: stickmanStyle.colorScheme.backgroundHex,
      inkHex: stickmanStyle.colorScheme.primaryInkHex,
      accentHex: "#2563EB",
      framingLabel: `${nextFraming} (r${nextRevision})`,
      cameraMove: nextCam,
      actionSummary: nextAction,
      narrationExcerpt: oldShot.narrationExcerpt,
    });
  }

  const updatedShot: DirectorShotNode = {
    ...oldShot,
    plannedDurationSec: nextDuration,
    framing: nextFraming,
    cameraMove: nextCam,
    actionSummary: nextAction,
    compiledKeyframePrompt,
    compiledMotionPrompt,
    compiledNegativePrompt,
    codeProductionSpec: nextCodeSpec,
    storyboardPreviewKey: nextPreviewKey,
    revisionCount: nextRevision,
  };

  const nextShots = session.timeline.shots.map((s, idx) => (idx === targetIdx ? updatedShot : s));
  const strippedScenes = session.timeline.scenes.map(({ shotIds: _unused, ...rest }) => {
    void _unused;
    return rest;
  });

  const rebuiltTimeline = assembleMultiLevelTimeline({
    clockMode: session.timeline.clockMode,
    aspectRatio: session.timeline.aspectRatio,
    fps: session.timeline.fps,
    beats: session.timeline.narrativeBeats,
    scenes: strippedScenes,
    shots: nextShots,
    providerCapabilities,
    allowMultiShotSingleClipPacking: true,
  });

  const now = new Date().toISOString();
  const updatedSession = directorProductionSessionSchema.parse({
    ...session,
    timeline: rebuiltTimeline,
    regenerationHistory: [
      ...session.regenerationHistory,
      {
        shotId: oldShot.id,
        previousRevision: oldShot.revisionCount,
        newRevision: nextRevision,
        reason: input.reason ?? "Surgical single-shot regeneration from Director Studio",
        regeneratedAt: now,
      },
    ],
    updatedAt: now,
  });

  await persistDirectorSession(updatedSession);
  return updatedSession;
}

/**
 * Approves workflow checkpoint gates and/or final Production Approval:
 * - Renders deterministic trimmed Master Preview MP4 cutting exact `FinalEditSegment` ranges (`[sourceTrimInSec..sourceTrimOutSec]`)
 * - Syncs unified session into MoonReel's native `projects` and `scenes` tables (zero duplicate project managers!)
 */
export async function approveDirectorProductionAndSync(input: {
  sessionId: string;
  stageToApprove?: DirectorWorkflowStage | "ALL_GATES";
  approvedBy?: string;
  note?: string;
  renderMasterPreviewMp4?: boolean;
  syncToMoonReelProject?: boolean;
}): Promise<DirectorProductionSession> {
  const session = await getDirectorSession(input.sessionId);
  if (!session) throw new Error("Director session not found.");

  const now = new Date().toISOString();
  const actor = input.approvedBy ?? "studio-owner";
  const approvedSet = new Map(session.approvedGates.map((g) => [g.stage, g]));

  if (input.stageToApprove === "ALL_GATES" || !input.stageToApprove) {
    for (const gate of session.requiredApprovalGates) {
      if (!approvedSet.has(gate)) {
        approvedSet.set(gate, {
          stage: gate,
          approvedBy: actor,
          approvedAt: now,
          note: input.note ?? "Approved in Director Studio",
        });
      }
    }
  } else {
    approvedSet.set(input.stageToApprove, {
      stage: input.stageToApprove,
      approvedBy: actor,
      approvedAt: now,
      note: input.note ?? `Approved checkpoint ${input.stageToApprove}`,
    });
  }

  const allRequiredSatisfied = session.requiredApprovalGates.every((g) => approvedSet.has(g));
  let masterPreviewVideoKey = session.masterPreviewVideoKey;

  if (allRequiredSatisfied && input.renderMasterPreviewMp4 !== false) {
    // Render raw generation clips locally (consuming 0 external Muse quota), then trim exact
    // [sourceTrimInSec .. sourceTrimOutSec] segments per FinalEditSegment via FFmpeg!
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "moonreel-dir-master-"));
    try {
      const clipFiles = new Map<string, string>();
      for (const clip of session.timeline.providerGenerationClips) {
        const firstShot =
          session.timeline.shots.find((s) => s.id === clip.coveredShotIds[0]) ?? session.timeline.shots[0];
        let stillAbs = firstShot.storyboardPreviewKey ? resolveKey(firstShot.storyboardPreviewKey) : "";
        if (!stillAbs) {
          const fallbackKey = await renderStoryboardFramePng({
            sessionId: session.id,
            shotId: firstShot.id,
            shotNumber: firstShot.shotIndex + 1,
            aspectRatio: session.timeline.aspectRatio,
            bgHex: "#F8F6EF",
            inkHex: "#18181B",
            accentHex: "#E63946",
            framingLabel: firstShot.framing,
            cameraMove: firstShot.cameraMove,
            actionSummary: firstShot.actionSummary,
            narrationExcerpt: firstShot.narrationExcerpt,
          });
          stillAbs = resolveKey(fallbackKey);
        }

        const rawClipPath = path.join(tmpDir, `${clip.id}_raw.mp4`);
        await execFileAsync("ffmpeg", [
          "-y",
          "-loop",
          "1",
          "-i",
          stillAbs,
          "-f",
          "lavfi",
          "-i",
          `anullsrc=channel_layout=stereo:sample_rate=44100:d=${clip.rawGeneratedDurationSec.toFixed(2)}`,
          "-t",
          clip.rawGeneratedDurationSec.toFixed(2),
          "-r",
          String(session.timeline.fps),
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-shortest",
          rawClipPath,
        ]);
        clipFiles.set(clip.id, rawClipPath);
      }

      const trimmedPaths: string[] = [];
      for (const seg of session.timeline.finalEditSegments) {
        const rawPath = clipFiles.get(seg.generationClipId)!;
        const segDur = Math.max(0.2, seg.sourceTrimOutSec - seg.sourceTrimInSec);
        const segOutPath = path.join(tmpDir, `${seg.id}_trimmed.mp4`);
        await execFileAsync("ffmpeg", [
          "-y",
          "-ss",
          seg.sourceTrimInSec.toFixed(3),
          "-t",
          segDur.toFixed(3),
          "-i",
          rawPath,
          "-r",
          String(session.timeline.fps),
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          segOutPath,
        ]);
        trimmedPaths.push(segOutPath);
      }

      const concatList = path.join(tmpDir, "concat.txt");
      await writeFile(concatList, trimmedPaths.map((p) => `file '${p}'`).join("\n"), "utf8");

      masterPreviewVideoKey = `director/sessions/${session.id}/master-preview.mp4`;
      const masterAbs = resolveKey(masterPreviewVideoKey);
      await mkdir(path.dirname(masterAbs), { recursive: true });

      await execFileAsync("ffmpeg", [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatList,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        masterAbs,
      ]);
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Sync unified session into native MoonReel `projects` & `scenes` tables when requested
  let linkedProjectId = session.projectId;
  if (allRequiredSatisfied && input.syncToMoonReelProject !== false) {
    try {
      let targetNicheId = session.nicheId;
      if (!targetNicheId) {
        const firstNiche = await db.query.niches.findFirst();
        if (firstNiche) {
          targetNicheId = firstNiche.id;
        } else {
          const [createdNiche] = await db
            .insert(niches)
            .values({
              slug: `director-default-${Date.now()}`,
              name: "Director Studio Default Channel",
              description: "Auto-provisioned channel for Universal Film Director Studio",
              scriptInstructions: "Structured multi-shot director production",
              tone: "Clear, engaging",
              visualStyle: session.styleEngine,
              defaultAspectRatio: session.cameraSettings.aspectRatio,
              language: session.audioSettings.language,
            })
            .returning({ id: niches.id });
          targetNicheId = createdNiche.id;
        }
      }

      if (!linkedProjectId && targetNicheId) {
        const [proj] = await db
          .insert(projects)
          .values({
            title: session.title,
            topic: session.creativeBriefInput,
            nicheId: targetNicheId,
            aspectRatio: session.cameraSettings.aspectRatio,
            status: "script_ready",
            finalVideoPath: null,
            sceneCount: session.timeline.shots.length,
          })
          .returning({ id: projects.id });
        linkedProjectId = proj.id;

        await db.insert(scenes).values(
          session.timeline.shots.map((sh, idx) => ({
            projectId: proj.id,
            index: idx,
            narration: sh.narrationExcerpt || sh.actionSummary,
            visualPrompt: sh.compiledKeyframePrompt,
            camera: sh.cameraMove,
            continuesPrevious: idx > 0 && session.timeline.shots[idx - 1].matchCutWithNext,
            status: "pending" as const,
          })),
        );

        if (session.dnaTemplateId && session.pinnedDnaVersionId) {
          await pinProjectToApprovedDnaVersion({
            projectId: proj.id,
            templateId: session.dnaTemplateId,
            versionId: session.pinnedDnaVersionId,
            nicheId: targetNicheId,
            projectOverrides: {
              aspectRatioOverride: session.cameraSettings.aspectRatio,
              customProhibitedCharacteristics: [],
            },
          }).catch(() => {});
        }
      }
    } catch {
      // Offline mirror mode OK
    }
  }

  const updated = directorProductionSessionSchema.parse({
    ...session,
    projectId: linkedProjectId,
    approvedGates: Array.from(approvedSet.values()),
    productionApproved: allRequiredSatisfied,
    masterPreviewVideoKey,
    updatedAt: now,
  });

  await persistDirectorSession(updated);
  return updated;
}
