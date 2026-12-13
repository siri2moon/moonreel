/**
 * EXECUTABLE DNA STORYBOARD, STRICT PREVIEW vs. PRODUCTION
 * SEGREGATION & FEEDBACK LEARNING ENGINE
 *
 * Enforces 
 *   1. Deterministic SVG/Sharp/FFmpeg storyboard animatics are explicitly named and classified as
 *      `PREVIEW_ANIMATIC` (`previewVideoKey`, `previewStatus = "PREVIEW_READY"`).
 *   2. Preview artifacts are NEVER stored as `outputVideoKey`, `finalProductionVideoKey`, or
 *      `projects.finalVideoPath`, and NEVER mark a MoonReel project `done` while scenes are pending!
 *   3. `generateStoryboardFromDna` removes the arbitrary 12-scene limit, preserves 100% of source lines
 *      for locked/multi-line scripts (20-line, 100+ line), uses distinct VI/EN genre narrative grammars
 *      (never emitting English explainer boilerplate for Vietnamese horror/fiction), and exposes
 *      resumable segment partitioning + configurable LLM generation (`generateStoryboardFromDnaWithLlm`).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { desc, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { productionRuns, projects, qualityEvaluations, scenes } from "@/db/schema";
import {
  GENRE_NARRATIVE_GRAMMARS,
  assertScriptLanguageConsistency,
  classifyOrDetectInputLines,
  detectConsistentScriptLanguage,
  extractExactScriptLines,
  generateOrExpandScriptWithLlm,
  partitionIntoResumableSegments,
  resolveGenreGrammarFamily,
  type ResumableProductionSegment,
  type ScriptLlmAdapter,
} from "@/lib/director/narrative-script-engine-helpers";
import { resolveKey } from "@/lib/storage";
import { getReferenceAnalyses } from "@/lib/video-intelligence/store";
import {
  getDnaTemplate,
  getDnaVersion,
  getDnaVersions,
  getNicheDnaProfile,
  listDnaVersionsForTemplate,
  listStylePresets,
  listTemplateReferenceLinks,
  pinProjectToApprovedDnaVersion,
  updateOrCreateNewDnaVersion,
  type DnaVersionRecord,
} from "./crud";
import { resolveInheritedVideoDna } from "./inheritance";
import {
  IMMUTABLE_DNA_STATUSES,
  projectDnaOverridesSchema,
  type ProjectDnaOverrides,
  type SixteenLayerVideoDna,
} from "./schema";

const execFileAsync = promisify(execFile);

export type EvidenceScoreValue = number | "UNKNOWN" | "NOT_EVALUATED";

export interface LayerEvidenceEvaluation {
  layer: string;
  status: "MEASURED" | "EVIDENCE_BACKED" | "UNKNOWN" | "NOT_EVALUATED";
  score: EvidenceScoreValue;
  evidence: string;
  measurementSource: string;
}

export type ArtifactClassification =
  | "NONE"
  | "PREVIEW_ANIMATIC"
  | "PROVIDER_PRODUCTION_MASTER";

export type PreviewLifecycleState =
  | "NONE"
  | "PREVIEW_GENERATING"
  | "PREVIEW_READY"
  | "PREVIEW_FAILED";

export type ProductionLifecycleState =
  | "SCRIPT_READY"
  | "QUEUED"
  | "GENERATING"
  | "QUOTA_PAUSED"
  | "RENDERING"
  | "QC_PENDING"
  | "QC_REJECTED"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface StoryboardBeat {
  sceneIndex: number;
  segmentIndex: number;
  beatRole: string;
  durationSec: number;
  narration: string;
  visualComposition: string;
  cameraMove: string;
  continuesPrevious: boolean;
}

export interface CompiledScenePrompt {
  sceneIndex: number;
  providerId: string;
  keyframePrompt: string;
  motionPrompt: string;
  negativePrompt: string;
  appliedRules: string[];
}

export interface DnaProductionRunRecord {
  id: string;
  projectId: string | null;
  nicheId: string | null;
  templateId: string;
  pinnedVersionId: string;
  pinnedVersionNumber: number;
  providerId: string;
  promptTemplateSlug: string;
  promptVersion: number;
  ideaOrScript: string;
  resolvedDna: SixteenLayerVideoDna;
  storyboard: StoryboardBeat[];
  segments: ResumableProductionSegment<StoryboardBeat>[];
  compiledPrompts: CompiledScenePrompt[];
  artifactClassification: ArtifactClassification;
  previewStatus: PreviewLifecycleState;
  previewVideoKey: string | null;
  productionStatus: ProductionLifecycleState;
  finalProductionVideoKey: string | null;
  /** Strictly aliases `finalProductionVideoKey` (NEVER holds a preview animatic path!). */
  outputVideoKey: string | null;
  status: string;
  createdAt: string;
}

export interface DnaQualityEvaluationRecord {
  id: string;
  productionRunId: string;
  templateId: string;
  templateVersionId: string;
  templateVersionNumber: number;
  providerId: string;
  promptVersion: number;
  verdict: "ACCEPTED" | "REJECTED" | "NEEDS_REVISION";
  failureType: string | null;
  overallDnaAlignmentScore: number;
  antiCloneOriginalityPassed: boolean;
  layerScores: Record<string, EvidenceScoreValue>;
  qualityMeasurements: Record<string, unknown>;
  ownerFeedback: string;
  proposedImprovements: string[];
  candidateRevisionVersionId: string | null;
  createdAt: string;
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

function buildStoryboardBeatsFromLines(params: {
  lines: string[];
  dna: SixteenLayerVideoDna;
  language: "vi" | "en";
  maxShotsPerSegment?: number;
}): StoryboardBeat[] {
  const { lines, dna, language } = params;
  const maxPerSeg = Math.max(1, params.maxShotsPerSegment ?? 10);
  const genreFamily = resolveGenreGrammarFamily(dna.content.params.mainGenreSlug);
  const grammar = GENRE_NARRATIVE_GRAMMARS[genreFamily];
  const beats = dna.narrative.params.beatStructure.length > 0
    ? dna.narrative.params.beatStructure
    : grammar.beatRoles;

  const medianDur = dna.timeline.params.medianShotDurationSec;
  const [minDur, maxDur] = dna.timeline.params.shotDurationRangeSec;
  const allowedMoves = dna.camera.params.lockedTripodOnly
    ? ["static"]
    : dna.camera.params.allowedCameraMoves.length > 0
      ? dna.camera.params.allowedCameraMoves
      : ["static"];
  const maxChain = dna.editing.params.maxChainedContinuationShots;

  const count = lines.length;
  const storyboard: StoryboardBeat[] = [];
  let currentChain = 0;

  for (let i = 0; i < count; i++) {
    const lineText = lines[i]!;
    const beatRole =
      i === 0
        ? (grammar.beatRoles[0] ?? "golden_hook")
        : i === count - 1
          ? (grammar.beatRoles[grammar.beatRoles.length - 1] ?? "clean_close")
          : i === Math.max(1, count - 2)
            ? "hero_payoff"
            : (beats[i % beats.length] ?? "core_mechanism");

    const rawDur =
      i === 0
        ? Math.min(dna.narrative.params.hookDeadlineSec, medianDur)
        : beatRole === "hero_payoff"
          ? Math.min(maxDur, Number((medianDur * 1.15).toFixed(1)))
          : medianDur;
    const durationSec = Number(Math.max(minDur, Math.min(maxDur, rawDur)).toFixed(2));

    const cameraMove = allowedMoves[i % allowedMoves.length] ?? "static";
    const canChain = i > 0 && maxChain > 0 && currentChain < maxChain && i % 2 === 1;
    const continuesPrevious = canChain;
    currentChain = continuesPrevious ? currentChain + 1 : 0;

    const shotSize =
      dna.camera.params.allowedShotSizes[i % Math.max(1, dna.camera.params.allowedShotSizes.length)] ??
      "medium";
    const bgClause = dna.visual.params.fixedCanvasHex
      ? `on locked ${dna.visual.params.fixedCanvasHex} canvas`
      : `in ${dna.world.params.settingArchetype.replace(/_/g, " ")} setting`;
    const actionLead =
      language === "vi" ? grammar.visualActionVerbVi : grammar.visualActionVerbEn;

    storyboard.push({
      sceneIndex: i + 1,
      segmentIndex: Math.floor(i / maxPerSeg),
      beatRole,
      durationSec,
      narration: dna.voice.params.voiceEnabled ? lineText : "",
      visualComposition: `${shotSize.replace(/_/g, " ")} shot ${bgClause} — ${actionLead}: "${lineText.slice(0, 140)}" (${dna.visual.params.mediumDescriptor})`,
      cameraMove,
      continuesPrevious,
    });
  }

  return storyboard;
}

/**
 * Generates an original storyboard from a new topic/idea or multi-line script
 * governed strictly by the 16-layer resolved Video DNA.
 *
 * Guarantees:
 * - NO arbitrary 12-scene production limit: 20-line and 100+ line scripts retain 100% of lines.
 * - Locked scripts (`isScriptLocked: true`) NEVER rewrite or drop any source line.
 * - Language & genre consistency: Vietnamese horror never emits English explainer boilerplate.
 */
export function generateStoryboardFromDna(input: {
  ideaOrScript: string;
  dna: SixteenLayerVideoDna;
  requestedSceneCount?: number;
  isScriptLocked?: boolean;
  language?: string;
  maxShotsPerSegment?: number;
}): StoryboardBeat[] {
  const { ideaOrScript, dna } = input;
  const lang = detectConsistentScriptLanguage(
    ideaOrScript,
    input.language ?? dna.voice.params.defaultLanguage,
  );
  const rawLines = extractExactScriptLines(ideaOrScript);

  if (input.isScriptLocked) {
    const lockedLines = rawLines.length > 0 ? rawLines : [ideaOrScript];
    return buildStoryboardBeatsFromLines({
      lines: lockedLines,
      dna,
      language: lang,
      maxShotsPerSegment: input.maxShotsPerSegment,
    });
  }

  // Multi-line complete script supplied by user: preserve all lines unless a larger expansion count was requested
  if (rawLines.length >= 2 && (!input.requestedSceneCount || rawLines.length >= input.requestedSceneCount)) {
    return buildStoryboardBeatsFromLines({
      lines: rawLines,
      dna,
      language: lang,
      maxShotsPerSegment: input.maxShotsPerSegment,
    });
  }

  const targetCount = Math.max(
    2,
    input.requestedSceneCount ?? Math.max(rawLines.length, dna.narrative.params.beatStructure.length || 4),
  );
  const genreFamily = resolveGenreGrammarFamily(dna.content.params.mainGenreSlug);
  const grammar = GENRE_NARRATIVE_GRAMMARS[genreFamily];
  const seed = rawLines[0] ?? ideaOrScript.trim();
  const composedLines =
    lang === "vi"
      ? grammar.composeStructuredBeatsVi(seed, targetCount)
      : grammar.composeStructuredBeatsEn(seed, targetCount);

  assertScriptLanguageConsistency(composedLines, lang);
  return buildStoryboardBeatsFromLines({
    lines: composedLines,
    dna,
    language: lang,
    maxShotsPerSegment: input.maxShotsPerSegment,
  });
}

/**
 * Async LLM-assisted variant of `generateStoryboardFromDna` supporting real configured LLMs
 * (`gatewayChat`, `provider.chat`, or injected `ScriptLlmAdapter`) while preserving 100%
 * verbatim locked scripts and unlimited scene segmentation.
 */
export async function generateStoryboardFromDnaWithLlm(input: {
  ideaOrScript: string;
  dna: SixteenLayerVideoDna;
  requestedSceneCount?: number;
  isScriptLocked?: boolean;
  language?: string;
  maxShotsPerSegment?: number;
  llmAdapter?: ScriptLlmAdapter | null;
  allowLiveProviderChat?: boolean;
}): Promise<{
  storyboard: StoryboardBeat[];
  segments: ResumableProductionSegment<StoryboardBeat>[];
  generationSource: string;
  language: "vi" | "en";
}> {
  const inputLevel = classifyOrDetectInputLines(input.ideaOrScript);
  const expanded = await generateOrExpandScriptWithLlm({
    rawText: input.ideaOrScript,
    inputLevel,
    isScriptLocked: Boolean(input.isScriptLocked),
    language: input.language ?? input.dna.voice.params.defaultLanguage ?? "vi",
    genreSlug: input.dna.content.params.mainGenreSlug,
    dna: input.dna,
    targetBeatCount: input.requestedSceneCount,
    llmAdapter: input.llmAdapter,
    allowLiveProviderChat: input.allowLiveProviderChat,
  });

  const storyboard = buildStoryboardBeatsFromLines({
    lines: expanded.lines,
    dna: input.dna,
    language: expanded.language,
    maxShotsPerSegment: input.maxShotsPerSegment,
  });
  const segments = partitionIntoResumableSegments(
    storyboard,
    input.maxShotsPerSegment ?? 10,
    (sb) => `${sb.sceneIndex}|${sb.narration}`,
  );

  return {
    storyboard,
    segments,
    generationSource: expanded.generationSource,
    language: expanded.language,
  };
}

/**
 * Compiles provider-compatible keyframe & motion prompts honoring provider limitations
 * (e.g., Muse's 1-First-Frame Keyframe-First rule + I2V static appearance subtraction!).
 */
export function compileProviderPromptsFromDna(input: {
  storyboard: StoryboardBeat[];
  dna: SixteenLayerVideoDna;
  providerId?: string;
}): CompiledScenePrompt[] {
  const { storyboard, dna } = input;
  const providerId = input.providerId ?? dna.generation.params.defaultProviderId;
  const aspectRatio = dna.visual.params.aspectRatio;
  const paletteStr = dna.colorAndLighting.params.paletteHexAnchors.join(", ");
  const safeZonePct = Math.round(dna.typography.params.bottomSafeZoneRatio * 100);

  const negativeList = Array.from(
    new Set([
      ...dna.visual.prohibitedCharacteristics,
      ...dna.character.prohibitedCharacteristics,
      ...dna.typography.prohibitedCharacteristics,
      ...dna.camera.prohibitedCharacteristics,
      ...dna.motion.prohibitedCharacteristics,
      "watermarks",
      "third-party logos",
    ]),
  );

  return storyboard.map((beat) => {
    const appliedRules = [
      `aspect_lock:${aspectRatio}`,
      `medium:${dna.visual.params.visualFamilySlug}`,
      `safe_bottom:${safeZonePct}%`,
      `provider:${providerId}`,
      `camera:${beat.cameraMove}`,
    ];
    if (dna.visual.params.fixedCanvasHex) {
      appliedRules.push(`fixed_canvas:${dna.visual.params.fixedCanvasHex}`);
    }
    if (dna.camera.params.lockedTripodOnly) {
      appliedRules.push("locked_tripod_only");
    }
    if (dna.motion.params.i2vPromptSubtractionEnabled) {
      appliedRules.push("i2v_prompt_subtraction");
    }

    const keyframePrompt = [
      `[${aspectRatio} STRICT ASPECT LOCK]`,
      dna.visual.params.mediumDescriptor,
      dna.visual.params.fixedCanvasHex ? `Solid background hex ${dna.visual.params.fixedCanvasHex}.` : "",
      `Lighting: ${dna.colorAndLighting.params.lightingSetup} (${dna.colorAndLighting.params.colorTemperature}).`,
      paletteStr ? `Color anchors: ${paletteStr}.` : "",
      `Composition: ${beat.visualComposition}.`,
      safeZonePct > 0 ? `Keep bottom ${safeZonePct}% completely clean negative space for captions.` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const motionPrompt = dna.motion.params.i2vPromptSubtractionEnabled
      ? `Camera: ${beat.cameraMove}. Motion regime: ${dna.motion.params.motionRegime.replace(/_/g, " ")}. Subject performs clear physical action for beat '${beat.beatRole}' over ${beat.durationSec}s while maintaining spatial axis and background stability.`
      : `${keyframePrompt} Camera: ${beat.cameraMove} over ${beat.durationSec}s.`;

    return {
      sceneIndex: beat.sceneIndex,
      providerId,
      keyframePrompt,
      motionPrompt,
      negativePrompt: negativeList.join(", "),
      appliedRules,
    };
  });
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * EXPLICIT PREVIEW RENDERER:
 * Renders a deterministic low-cost SVG/Sharp/FFmpeg **Storyboard Animatic Preview** (`preview_animatic.mp4`)
 * labeled visually with `[PREVIEW ANIMATIC — NOT PRODUCTION MASTER]`.
 *
 * HARD RULE : The returned path MUST ONLY be stored in `previewVideoKey` (`PREVIEW_ANIMATIC`) —
 * NEVER in `outputVideoKey`, `finalProductionVideoKey`, or `projects.finalVideoPath`!
 */
export async function renderDeterministicStoryboardAnimaticPreview(input: {
  runId: string;
  dna: SixteenLayerVideoDna;
  storyboard: StoryboardBeat[];
}): Promise<string> {
  const { runId, dna, storyboard } = input;
  const isVertical = dna.visual.params.aspectRatio === "9:16";
  const width = isVertical ? 540 : 960;
  const height = isVertical ? 960 : 540;

  const bgHex =
    dna.visual.params.fixedCanvasHex ??
    dna.colorAndLighting.params.paletteHexAnchors[0] ??
    (dna.colorAndLighting.params.contrastProfile === "low_key" ? "#0E131F" : "#182032");
  const accentHex =
    dna.colorAndLighting.params.paletteHexAnchors.find((h) => h.toLowerCase() !== bgHex.toLowerCase()) ??
    "#D6B783";
  const isLightBg =
    bgHex.toUpperCase() === "#F8F6EF" ||
    bgHex.toUpperCase() === "#FDFDFC" ||
    bgHex.toUpperCase() === "#F7F7F7" ||
    dna.colorAndLighting.params.contrastProfile === "high_key";
  const inkHex = isLightBg ? "#18191C" : "#F8FAFC";

  const runDirKey = `dna-library/runs/${runId}`;
  const absRunDir = resolveKey(runDirKey);
  await mkdir(absRunDir, { recursive: true });

  const segPaths: string[] = [];
  for (const beat of storyboard) {
    const safeY = Math.round(height * (1 - Math.max(0.12, dna.typography.params.bottomSafeZoneRatio)));
    const headline = escapeXml((beat.narration || beat.beatRole).slice(0, 44));
    const subline = escapeXml(
      `[PREVIEW ANIMATIC] ${beat.beatRole.toUpperCase()} · ${beat.cameraMove} · ${beat.durationSec}s`,
    );

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="${width}" height="${height}" fill="${bgHex}" />
      <circle cx="${Math.round(width * 0.5)}" cy="${Math.round(height * 0.36)}" r="${Math.round(Math.min(width, height) * 0.16)}" fill="${accentHex}" opacity="0.88" />
      <rect x="${Math.round(width * 0.12)}" y="${Math.round(height * 0.56)}" width="${Math.round(width * 0.76)}" height="6" rx="3" fill="${inkHex}" opacity="0.35" />
      <text x="${Math.round(width * 0.5)}" y="${Math.round(height * 0.64)}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="22" font-weight="700" fill="${inkHex}">${headline}</text>
      <text x="${Math.round(width * 0.5)}" y="${Math.round(height * 0.70)}" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="14" fill="${inkHex}" opacity="0.75">${subline}</text>
      <line x1="0" y1="${safeY}" x2="${width}" y2="${safeY}" stroke="${accentHex}" stroke-dasharray="6,6" stroke-width="1" opacity="0.35" />
    </svg>`;

    const pngPath = path.join(
      absRunDir,
      `preview_scene_${String(beat.sceneIndex).padStart(3, "0")}.png`,
    );
    await sharp(Buffer.from(svg)).png().toFile(pngPath);

    const segMp4 = path.join(
      absRunDir,
      `preview_seg_${String(beat.sceneIndex).padStart(3, "0")}.mp4`,
    );
    const renderDur = Math.max(0.8, Math.min(2.5, beat.durationSec));
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-loop",
      "1",
      "-i",
      pngPath,
      "-t",
      String(renderDur),
      "-r",
      "24",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      segMp4,
    ]);
    segPaths.push(segMp4);
  }

  const concatTxt = path.join(absRunDir, "preview_concat.txt");
  await writeFile(
    concatTxt,
    segPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"),
    "utf-8",
  );

  const previewRelKey = `${runDirKey}/preview_animatic.mp4`;
  const absOutMp4 = resolveKey(previewRelKey);
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    concatTxt,
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=44100:cl=stereo",
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-shortest",
    absOutMp4,
  ]);

  return previewRelKey;
}

/**
 * Evaluates a produced run against all 16 layers of the selected Video DNA AND verifies
 * Anti-Clone Originality against any linked reference analysis literals (Section 7).
 */
export async function evaluateProductionRunAgainstDna(input: {
  dna: SixteenLayerVideoDna;
  ideaOrScript: string;
  storyboard: StoryboardBeat[];
  compiledPrompts: CompiledScenePrompt[];
  videoArtifactKeyForInspection: string | null;
  artifactClassification?: ArtifactClassification;
  quarantinedReferenceTokens?: string[];
  srtStorageKey?: string | null;
  measuredShotTelemetry?: {
    characterIdentityScores?: number[];
    worldEnvironmentScores?: number[];
    cameraStillnessScores?: number[];
    motionAdherenceScores?: number[];
    emotionalArcVariance?: number;
    completedProviderJobRatio?: number;
  };
}): Promise<{
  overallDnaAlignmentScore: number;
  antiCloneOriginalityPassed: boolean;
  layerScores: Record<string, EvidenceScoreValue>;
  layerEvaluations: Record<string, LayerEvidenceEvaluation>;
  evaluatedLayerCount: number;
  notEvaluatedLayers: string[];
  unknownLayers: string[];
  qualityMeasurements: Record<string, unknown>;
  notes: string[];
}> {
  const { dna, ideaOrScript, storyboard, compiledPrompts, videoArtifactKeyForInspection } = input;
  const classification = input.artifactClassification ?? "NONE";
  const notes: string[] = [];

  const quarantined = (input.quarantinedReferenceTokens ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 12);
  const lowerCorpus = `${ideaOrScript} ${storyboard.map((s) => s.narration).join(" ")}`.toLowerCase();
  const leakedTokens = quarantined.filter((tok) => lowerCorpus.includes(tok));
  const antiCloneOriginalityPassed = leakedTokens.length === 0;
  if (!antiCloneOriginalityPassed) {
    notes.push(`Anti-Clone violation: detected verbatim overlap with reference token "${leakedTokens[0]}".`);
  }

  // Probe actual video, audio, and pixel signals ONLY when a real media file exists on disk!
  let mediaProbed = false;
  let actualAspectMatches: boolean | null = null;
  let actualVideoDurationSec: number | null = null;
  let hasAudioStream = false;
  let measuredIntegratedLufs: number | null = null;
  let measuredTruePeakDbtp: number | null = null;
  let activeAudioRatio: number | null = null;
  let measuredPeripheryCanvasDist: number | null = null;
  let measuredFrameLumaStd: number | null = null;
  let measuredTemporalLumaDynamic: number | null = null;
  let measuredBottomSafeZoneClearRatio: number | null = null;

  if (videoArtifactKeyForInspection) {
    const absMedia = resolveKey(videoArtifactKeyForInspection);
    try {
      const { stdout } = await execFileAsync("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,width,height:format=duration",
        "-of",
        "json",
        absMedia,
      ]);
      const parsed = JSON.parse(stdout) as {
        streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
        format?: { duration?: string };
      };
      const vStream = parsed.streams?.find((s) => s.codec_type === "video");
      hasAudioStream = Boolean(parsed.streams?.some((s) => s.codec_type === "audio"));
      const w = Number(vStream?.width ?? 0);
      const h = Number(vStream?.height ?? 0);
      actualVideoDurationSec = Number(parsed.format?.duration ?? 0);
      if (w > 0 && h > 0 && actualVideoDurationSec > 0) {
        mediaProbed = true;
        const actualAr = Math.abs(w - h) <= 16 ? "1:1" : h > w ? "9:16" : "16:9";
        actualAspectMatches = actualAr === dna.visual.params.aspectRatio;
      }

      // Sample 3 frames via ffmpeg + sharp to measure actual canvas periphery RGB, contrast & safe-zone clarity
      if (mediaProbed && actualVideoDurationSec && actualVideoDurationSec > 0.2) {
        const fracs = [0.15, 0.5, 0.85];
        const lumaMeans: number[] = [];
        const lumaStds: number[] = [];
        const perDists: number[] = [];
        const safeClears: number[] = [];

        const targetRgb = dna.visual.params.fixedCanvasHex
          ? (() => {
              const hx = dna.visual.params.fixedCanvasHex!.replace("#", "");
              const n = Number.parseInt(hx.length === 3 ? hx.replace(/(.)/g, "$1$1") : hx, 16);
              return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as [number, number, number];
            })()
          : null;

        for (const fr of fracs) {
          const ts = Math.max(0, Math.min(actualVideoDurationSec - 0.1, actualVideoDurationSec * fr));
          const { stdout: rawPng } = await execFileAsync(
            "ffmpeg",
            [
              "-v",
              "error",
              "-ss",
              ts.toFixed(3),
              "-i",
              absMedia,
              "-frames:v",
              "1",
              "-f",
              "image2pipe",
              "-vcodec",
              "png",
              "-",
            ],
            { encoding: "buffer", maxBuffer: 12 * 1024 * 1024 },
          );
          if (rawPng && rawPng.length > 64) {
            const GW = 96;
            const GH = 96;
            const raw = await sharp(rawPng).resize(GW, GH, { fit: "fill" }).removeAlpha().raw().toBuffer();
            let lSum = 0;
            let pR = 0, pG = 0, pB = 0, pN = 0;
            const lumArr = new Float32Array(GW * GH);
            for (let y = 0; y < GH; y++) {
              for (let x = 0; x < GW; x++) {
                const idx = (y * GW + x) * 3;
                const r = raw[idx] ?? 0;
                const g = raw[idx + 1] ?? 0;
                const b = raw[idx + 2] ?? 0;
                const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                lumArr[y * GW + x] = lum;
                lSum += lum;
                if (x < 14 || x >= GW - 14 || y < 12 || y >= GH - 12) {
                  pR += r;
                  pG += g;
                  pB += b;
                  pN += 1;
                }
              }
            }
            const meanL = lSum / (GW * GH);
            lumaMeans.push(meanL);
            let vSum = 0;
            for (let i = 0; i < lumArr.length; i++) {
              const d = (lumArr[i] ?? 0) - meanL;
              vSum += d * d;
            }
            lumaStds.push(Math.sqrt(vSum / lumArr.length));

            if (targetRgb && pN > 0) {
              const dist = Math.hypot(pR / pN - targetRgb[0], pG / pN - targetRgb[1], pB / pN - targetRgb[2]);
              perDists.push(dist);
            }

            const safeStartRow = Math.floor(GH * (1 - Math.max(0.12, dna.typography.params.bottomSafeZoneRatio)));
            let safeHighGrad = 0;
            let safeTotal = 0;
            for (let y = Math.max(1, safeStartRow); y < GH - 1; y++) {
              for (let x = 1; x < GW - 1; x++) {
                const gx = Math.abs((lumArr[y * GW + x + 1] ?? 0) - (lumArr[y * GW + x - 1] ?? 0));
                const gy = Math.abs((lumArr[(y + 1) * GW + x] ?? 0) - (lumArr[(y - 1) * GW + x] ?? 0));
                if (gx + gy > 95) safeHighGrad += 1;
                safeTotal += 1;
              }
            }
            safeClears.push(1 - safeHighGrad / Math.max(1, safeTotal));
          }
        }

        if (lumaStds.length > 0) {
          measuredFrameLumaStd = lumaStds.reduce((a, b) => a + b, 0) / lumaStds.length;
        }
        if (lumaMeans.length >= 2) {
          const avgM = lumaMeans.reduce((a, b) => a + b, 0) / lumaMeans.length;
          measuredTemporalLumaDynamic = Math.sqrt(
            lumaMeans.reduce((acc, v) => acc + (v - avgM) ** 2, 0) / lumaMeans.length,
          );
        }
        if (perDists.length > 0) {
          measuredPeripheryCanvasDist = perDists.reduce((a, b) => a + b, 0) / perDists.length;
        }
        if (safeClears.length > 0) {
          measuredBottomSafeZoneClearRatio = safeClears.reduce((a, b) => a + b, 0) / safeClears.length;
        }
      }

      if (hasAudioStream && classification === "PROVIDER_PRODUCTION_MASTER") {
        const { measureAudioLoudnessEbur128 } = await import("@/lib/postproduction/audio-engine");
        const loud = await measureAudioLoudnessEbur128(absMedia);
        measuredIntegratedLufs = loud.integratedLufs;
        measuredTruePeakDbtp = loud.truePeakDbtp;
        if (actualVideoDurationSec && actualVideoDurationSec > 0) {
          const silDur = loud.detectedSilences.reduce((acc, s) => acc + s.durationSec, 0);
          activeAudioRatio = Math.max(0, Math.min(1, 1 - silDur / actualVideoDurationSec));
        }
      }
    } catch {
      mediaProbed = false;
      actualAspectMatches = false;
    }
  }

  const clampScore = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
  const layerEvaluations: Record<string, LayerEvidenceEvaluation> = {};
  const setLayer = (
    layer: string,
    status: LayerEvidenceEvaluation["status"],
    score: EvidenceScoreValue,
    evidence: string,
    measurementSource: string,
  ) => {
    layerEvaluations[layer] = { layer, status, score, evidence, measurementSource };
  };

  // 1. Content DNA (measured from Anti-Clone token audit + non-empty original script structure)
  const nonEmptyNarrationCount = storyboard.filter((s) => s.narration.trim().length > 0).length;
  const contentRatio = !antiCloneOriginalityPassed
    ? 0.15
    : storyboard.length === 0
      ? 0.25
      : dna.voice.params.voiceEnabled
        ? 0.5 + 0.5 * (nonEmptyNarrationCount / storyboard.length)
        : 1.0;
  setLayer(
    "content",
    "EVIDENCE_BACKED",
    clampScore(contentRatio * 100),
    `antiClonePassed=${antiCloneOriginalityPassed}, leakedTokens=${leakedTokens.length}, beats=${storyboard.length}`,
    "anti_clone_token_audit+storyboard_corpus",
  );

  // 2. Narrative DNA (measured from opening hook deadline compliance + distinct beat role coverage)
  const firstBeatDur = storyboard[0]?.durationSec ?? Number.POSITIVE_INFINITY;
  const hookSlack = Math.max(0, firstBeatDur - (dna.narrative.params.hookDeadlineSec + 0.5));
  const hookRatio = storyboard.length === 0 ? 0 : Math.max(0.35, 1 - hookSlack * 0.15);
  const expectedRoleCount = Math.min(storyboard.length, Math.max(1, dna.narrative.params.beatStructure.length));
  const distinctRoles = new Set(storyboard.map((s) => s.beatRole)).size;
  const roleRatio = expectedRoleCount > 0 ? Math.min(1, distinctRoles / expectedRoleCount) : 0;
  setLayer(
    "narrative",
    "EVIDENCE_BACKED",
    clampScore((0.6 * hookRatio + 0.4 * roleRatio) * 100),
    `openingHook=${Number.isFinite(firstBeatDur) ? firstBeatDur.toFixed(2) : "N/A"}s (deadline ${dna.narrative.params.hookDeadlineSec}s), distinctRoles=${distinctRoles}/${expectedRoleCount}`,
    "storyboard_beat_topology",
  );

  // 3. Emotion DNA (NEVER hardcoded! Measured ONLY when real emotional dynamic telemetry or production master audio/visual dynamics exist)
  if (typeof input.measuredShotTelemetry?.emotionalArcVariance === "number") {
    const ev = input.measuredShotTelemetry.emotionalArcVariance;
    setLayer(
      "emotion",
      "MEASURED",
      clampScore(Math.min(1, 0.7 + Math.min(0.3, ev)) * 100),
      `measuredEmotionalArcVariance=${ev.toFixed(3)}`,
      "shot_emotional_arc_telemetry",
    );
  } else if (
    classification === "PROVIDER_PRODUCTION_MASTER" &&
    mediaProbed &&
    measuredTemporalLumaDynamic !== null &&
    measuredIntegratedLufs !== null &&
    measuredIntegratedLufs > -60
  ) {
    const dynScore = clampScore(75 + Math.min(25, measuredTemporalLumaDynamic * 1.5 + (activeAudioRatio ?? 0.5) * 18));
    setLayer(
      "emotion",
      "MEASURED",
      dynScore,
      `temporalLumaStd=${measuredTemporalLumaDynamic.toFixed(2)}, activeAudioRatio=${(activeAudioRatio ?? 0).toFixed(2)}`,
      "ffprobe+ebur128+temporal_luma_arc",
    );
  } else if (!videoArtifactKeyForInspection || classification === "PREVIEW_ANIMATIC") {
    setLayer(
      "emotion",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "No real production performance/audio artifact rendered yet; refusing to manufacture a static emotion score.",
      "none",
    );
  } else {
    setLayer(
      "emotion",
      "UNKNOWN",
      "UNKNOWN",
      "Insufficient audiovisual emotional dynamic signal to assess emotion fidelity.",
      "insufficient_signal",
    );
  }

  // 4. Visual DNA (measured from actual ffprobe aspect ratio + sharp sampled canvas periphery RGB distance when media exists; NOT_EVALUATED otherwise)
  if (!mediaProbed || actualAspectMatches === null) {
    setLayer(
      "visual",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "No video artifact inspected on disk; visual aspect & pixel canvas not yet rendered.",
      "none",
    );
  } else {
    const arPart = actualAspectMatches ? 1.0 : 0.2;
    const canvasPart =
      dna.visual.params.fixedCanvasHex && measuredPeripheryCanvasDist !== null
        ? Math.max(0, 1 - Math.max(0, measuredPeripheryCanvasDist - 12) / 120)
        : 1.0;
    setLayer(
      "visual",
      "MEASURED",
      clampScore((0.55 * arPart + 0.45 * canvasPart) * 100),
      `aspectMatches=${actualAspectMatches}, peripheryCanvasDist=${measuredPeripheryCanvasDist !== null ? measuredPeripheryCanvasDist.toFixed(1) : "unconstrained"}`,
      "ffprobe+sharp_periphery_rgb",
    );
  }

  // 5. Character DNA (NEVER hardcoded! Measured ONLY from actual character inspection telemetry; NOT_EVALUATED/UNKNOWN otherwise)
  const charScores = input.measuredShotTelemetry?.characterIdentityScores;
  if (charScores && charScores.length > 0) {
    const avgChar = charScores.reduce((a, b) => a + b, 0) / charScores.length;
    setLayer(
      "character",
      "MEASURED",
      clampScore(avgChar * 100),
      `meanCharacterIdentityScore=${avgChar.toFixed(3)} across ${charScores.length} shot(s)`,
      "visual_semantic_character_qa",
    );
  } else if (!videoArtifactKeyForInspection || classification === "PREVIEW_ANIMATIC") {
    setLayer(
      "character",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "Character visual identity has not been rendered by a production provider yet.",
      "none",
    );
  } else {
    setLayer(
      "character",
      "UNKNOWN",
      "UNKNOWN",
      "No canonical character reference / visual-semantic character assessment supplied for this video.",
      "missing_character_assessment",
    );
  }

  // 6. World DNA (NEVER hardcoded! Measured ONLY from actual environment inspection telemetry; NOT_EVALUATED/UNKNOWN otherwise)
  const worldScores = input.measuredShotTelemetry?.worldEnvironmentScores;
  if (worldScores && worldScores.length > 0) {
    const avgWorld = worldScores.reduce((a, b) => a + b, 0) / worldScores.length;
    setLayer(
      "world",
      "MEASURED",
      clampScore(avgWorld * 100),
      `meanEnvironmentScore=${avgWorld.toFixed(3)} across ${worldScores.length} shot(s)`,
      "shot_environment_qa",
    );
  } else if (!videoArtifactKeyForInspection || classification === "PREVIEW_ANIMATIC") {
    setLayer(
      "world",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "Production environment visuals have not been rendered by a provider yet.",
      "none",
    );
  } else {
    setLayer(
      "world",
      "UNKNOWN",
      "UNKNOWN",
      "Environment spatial consistency not assessed without shot-level semantic inspection.",
      "missing_world_assessment",
    );
  }

  // 7. Color and Lighting DNA (measured from actual sharp frame luma/canvas metrics when media exists; NOT_EVALUATED otherwise)
  if (!mediaProbed || measuredFrameLumaStd === null) {
    setLayer(
      "colorAndLighting",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "No rendered video frames available to measure luminance contrast or palette adherence.",
      "none",
    );
  } else {
    const nonBlankContrast = measuredFrameLumaStd >= 1.5 ? 1.0 : 0.65;
    const paletteAdherence =
      dna.visual.params.fixedCanvasHex && measuredPeripheryCanvasDist !== null
        ? Math.max(0.2, 1 - Math.max(0, measuredPeripheryCanvasDist - 12) / 120)
        : 0.95;
    setLayer(
      "colorAndLighting",
      "MEASURED",
      clampScore((0.45 * nonBlankContrast + 0.55 * paletteAdherence) * 100),
      `frameLumaStd=${measuredFrameLumaStd.toFixed(2)}, canvasPaletteDist=${measuredPeripheryCanvasDist !== null ? measuredPeripheryCanvasDist.toFixed(1) : "N/A"}`,
      "sharp_frame_luminance_and_palette",
    );
  }

  // 8. Camera DNA (measured from FFmpeg SSIM telemetry when available, or storyboard camera contract compliance)
  const camTelemetry = input.measuredShotTelemetry?.cameraStillnessScores;
  if (camTelemetry && camTelemetry.length > 0) {
    const avgCam = camTelemetry.reduce((a, b) => a + b, 0) / camTelemetry.length;
    setLayer(
      "camera",
      "MEASURED",
      clampScore(avgCam * 100),
      `meanCameraStillnessRatio=${avgCam.toFixed(3)} across ${camTelemetry.length} shot(s)`,
      "ffmpeg_ssim_camera_qa",
    );
  } else if (storyboard.length > 0) {
    const cameraAllowed = new Set(
      dna.camera.params.lockedTripodOnly ? ["static"] : dna.camera.params.allowedCameraMoves,
    );
    const validCamCount = storyboard.filter((s) => cameraAllowed.has(s.cameraMove)).length;
    setLayer(
      "camera",
      "EVIDENCE_BACKED",
      clampScore((validCamCount / storyboard.length) * 100),
      `${validCamCount}/${storyboard.length} storyboard shots comply with allowed camera moves`,
      "storyboard_camera_contract",
    );
  } else {
    setLayer("camera", "NOT_EVALUATED", "NOT_EVALUATED", "Empty storyboard.", "none");
  }

  // 9. Motion DNA (measured from inter-frame motion QA telemetry or compiled motion rule verification)
  const motTelemetry = input.measuredShotTelemetry?.motionAdherenceScores;
  if (motTelemetry && motTelemetry.length > 0) {
    const avgMot = motTelemetry.reduce((a, b) => a + b, 0) / motTelemetry.length;
    setLayer(
      "motion",
      "MEASURED",
      clampScore(avgMot * 100),
      `meanMotionAdherence=${avgMot.toFixed(3)} across ${motTelemetry.length} shot(s)`,
      "inter_frame_motion_qa",
    );
  } else if (compiledPrompts.length > 0) {
    const expectedSub = dna.motion.params.i2vPromptSubtractionEnabled;
    const compliantPrompts = compiledPrompts.filter((p) =>
      expectedSub ? p.appliedRules.includes("i2v_prompt_subtraction") : p.motionPrompt.length > 10,
    ).length;
    setLayer(
      "motion",
      "EVIDENCE_BACKED",
      clampScore((compliantPrompts / compiledPrompts.length) * 100),
      `${compliantPrompts}/${compiledPrompts.length} compiled motion packets honor I2V subtraction=${expectedSub}`,
      "compiled_motion_packet_audit",
    );
  } else {
    setLayer("motion", "NOT_EVALUATED", "NOT_EVALUATED", "No motion packets compiled.", "none");
  }

  // 10. Timeline DNA (measured from shot duration bounds compliance)
  const [minShot, maxShot] = dna.timeline.params.shotDurationRangeSec;
  if (storyboard.length === 0) {
    setLayer("timeline", "NOT_EVALUATED", "NOT_EVALUATED", "Empty storyboard.", "none");
  } else {
    const inWindowShots = storyboard.filter((s) => s.durationSec >= minShot && s.durationSec <= maxShot).length;
    setLayer(
      "timeline",
      "EVIDENCE_BACKED",
      clampScore((inWindowShots / storyboard.length) * 100),
      `${inWindowShots}/${storyboard.length} shots within [${minShot}..${maxShot}]s window`,
      "timeline_bounds_audit",
    );
  }

  // 11. Editing DNA (measured from consecutive continuation chain limit compliance)
  if (storyboard.length === 0) {
    setLayer("editing", "NOT_EVALUATED", "NOT_EVALUATED", "Empty storyboard.", "none");
  } else {
    let maxConsecutiveChain = 0;
    let curChain = 0;
    for (const s of storyboard) {
      curChain = s.continuesPrevious ? curChain + 1 : 0;
      if (curChain > maxConsecutiveChain) maxConsecutiveChain = curChain;
    }
    const excessChain = Math.max(0, maxConsecutiveChain - dna.editing.params.maxChainedContinuationShots);
    setLayer(
      "editing",
      "EVIDENCE_BACKED",
      clampScore(100 - excessChain * 25),
      `maxConsecutiveChain=${maxConsecutiveChain} (allowed <= ${dna.editing.params.maxChainedContinuationShots})`,
      "continuation_chain_audit",
    );
  }

  // 12. Voice DNA (NEVER hardcoded! Measured ONLY from real non-silent audio stream or verified wordless silence)
  if (!mediaProbed || classification === "PREVIEW_ANIMATIC") {
    setLayer(
      "voice",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "Voiceover/narration audio has not been rendered into a production master yet.",
      "none",
    );
  } else if (!dna.voice.params.voiceEnabled) {
    const isSilent = measuredIntegratedLufs === null || measuredIntegratedLufs <= -55;
    setLayer(
      "voice",
      "MEASURED",
      isSilent ? 100 : 30,
      `voiceEnabled=false, measuredIntegratedLufs=${measuredIntegratedLufs ?? "silent"}`,
      "ebur128_silence_verification",
    );
  } else if (measuredIntegratedLufs !== null && measuredIntegratedLufs > -55 && activeAudioRatio !== null) {
    setLayer(
      "voice",
      "MEASURED",
      clampScore(Math.min(1, 0.35 + activeAudioRatio * 0.85) * 100),
      `measuredIntegratedLufs=${measuredIntegratedLufs} LUFS, activeAudioRatio=${activeAudioRatio.toFixed(2)}`,
      "ebur128_voice_activity",
    );
  } else {
    setLayer(
      "voice",
      "UNKNOWN",
      "UNKNOWN",
      "Production video has no measurable speech track above -55 LUFS.",
      "ebur128_probe",
    );
  }

  // 13. Sound DNA (NEVER hardcoded! Measured ONLY from real EBU R128 loudness & true-peak dBTP on production audio)
  if (!mediaProbed || classification === "PREVIEW_ANIMATIC") {
    setLayer(
      "sound",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "Production sound mix has not been rendered yet (preview animatic uses silent placeholder).",
      "none",
    );
  } else if (measuredIntegratedLufs !== null && measuredIntegratedLufs > -60) {
    const lufsDiff = Math.abs(measuredIntegratedLufs - dna.sound.params.targetIntegratedLufs);
    const peakPenalty =
      measuredTruePeakDbtp !== null && measuredTruePeakDbtp > dna.sound.params.maxTruePeakDbtp + 0.5 ? 35 : 0;
    const soundScore = clampScore(100 - Math.max(0, lufsDiff - 1.5) * 7 - peakPenalty);
    setLayer(
      "sound",
      "MEASURED",
      soundScore,
      `integrated=${measuredIntegratedLufs} LUFS (target ${dna.sound.params.targetIntegratedLufs}), truePeak=${measuredTruePeakDbtp ?? "N/A"} dBTP`,
      "ffmpeg_ebur128_loudness",
    );
  } else {
    setLayer(
      "sound",
      "UNKNOWN",
      "UNKNOWN",
      "No active audio mix signal above -60 LUFS available to score sound design.",
      "ffmpeg_ebur128_loudness",
    );
  }

  // 14. Typography DNA (NEVER hardcoded! Measured from actual frame bottom safe-zone clearance and/or SRT readability)
  if (!mediaProbed || measuredBottomSafeZoneClearRatio === null) {
    setLayer(
      "typography",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "No rendered video frames or caption sidecar inspected for typography & safe-zone margin.",
      "none",
    );
  } else if (classification === "PREVIEW_ANIMATIC" && !input.srtStorageKey) {
    setLayer(
      "typography",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "Production captions/SRT have not been rendered yet (animatic preview only).",
      "none",
    );
  } else {
    setLayer(
      "typography",
      "MEASURED",
      clampScore(measuredBottomSafeZoneClearRatio * 100),
      `bottomSafeZoneClearRatio=${measuredBottomSafeZoneClearRatio.toFixed(3)}`,
      "sharp_bottom_safe_zone_probe",
    );
  }

  // 15. Generation DNA (NEVER hardcoded! Measured ONLY when actual provider job completion telemetry exists)
  if (typeof input.measuredShotTelemetry?.completedProviderJobRatio === "number") {
    const ratio = input.measuredShotTelemetry.completedProviderJobRatio;
    setLayer(
      "generation",
      "MEASURED",
      clampScore(ratio * 100),
      `completedProviderJobRatio=${ratio.toFixed(3)}`,
      "generation_jobs_ledger",
    );
  } else if (classification !== "PROVIDER_PRODUCTION_MASTER") {
    setLayer(
      "generation",
      "NOT_EVALUATED",
      "NOT_EVALUATED",
      "No provider generation jobs executed yet; refusing to fabricate a provider generation score.",
      "none",
    );
  } else {
    setLayer(
      "generation",
      "UNKNOWN",
      "UNKNOWN",
      "Provider job completion ledger not attached to this inspection call.",
      "missing_job_ledger",
    );
  }

  // 16. Quality DNA (measured strictly from antiCloneOriginality + verified media aspect/canvas over evaluated layers; NOT_EVALUATED when no media)
  const layerScores: Record<string, EvidenceScoreValue> = {};
  const numericScores: number[] = [];
  const notEvaluatedLayers: string[] = [];
  const unknownLayers: string[] = [];

  for (const [k, ev] of Object.entries(layerEvaluations)) {
    layerScores[k] = ev.score;
    if (typeof ev.score === "number") numericScores.push(ev.score);
    else if (ev.score === "NOT_EVALUATED") notEvaluatedLayers.push(k);
    else unknownLayers.push(k);
  }

  if (!mediaProbed) {
    setLayer(
      "quality",
      antiCloneOriginalityPassed ? "NOT_EVALUATED" : "EVIDENCE_BACKED",
      antiCloneOriginalityPassed ? "NOT_EVALUATED" : 15,
      antiCloneOriginalityPassed
        ? "Final media artifact not yet rendered; quality gate awaits rendered video."
        : "Anti-Clone originality violation detected prior to render.",
      antiCloneOriginalityPassed ? "none" : "anti_clone_token_audit",
    );
  } else {
    const prelimMean =
      numericScores.length > 0
        ? numericScores.reduce((a, b) => a + b, 0) / numericScores.length
        : 0;
    const qScore =
      !antiCloneOriginalityPassed || actualAspectMatches === false
        ? Math.min(40, clampScore(prelimMean * 0.45))
        : clampScore(prelimMean);
    setLayer(
      "quality",
      "MEASURED",
      qScore,
      `antiClonePassed=${antiCloneOriginalityPassed}, actualAspectMatches=${actualAspectMatches}, evaluatedNumericLayers=${numericScores.length}`,
      "composite_measured_evidence",
    );
  }

  // Sync layer 16 into summaries
  const qEv = layerEvaluations.quality!;
  layerScores.quality = qEv.score;
  if (typeof qEv.score === "number") numericScores.push(qEv.score);
  else if (qEv.score === "NOT_EVALUATED") notEvaluatedLayers.push("quality");
  else unknownLayers.push("quality");

  const overallDnaAlignmentScore =
    numericScores.length > 0
      ? Number((numericScores.reduce((a, b) => a + b, 0) / numericScores.length).toFixed(2))
      : 0;

  let maxConsecutiveChain = 0;
  let curChain = 0;
  for (const s of storyboard) {
    curChain = s.continuesPrevious ? curChain + 1 : 0;
    if (curChain > maxConsecutiveChain) maxConsecutiveChain = curChain;
  }

  return {
    overallDnaAlignmentScore,
    antiCloneOriginalityPassed,
    layerScores,
    layerEvaluations,
    evaluatedLayerCount: numericScores.length,
    notEvaluatedLayers,
    unknownLayers,
    qualityMeasurements: {
      artifactClassification: classification,
      mediaProbed,
      storyboardSceneCount: storyboard.length,
      maxConsecutiveChainedShots: maxConsecutiveChain,
      actualAspectMatches,
      actualVideoDurationSec,
      measuredPeripheryCanvasDist,
      measuredFrameLumaStd,
      measuredIntegratedLufs,
      measuredTruePeakDbtp,
      evaluatedLayerCount: numericScores.length,
      notEvaluatedLayers,
      unknownLayers,
      leakedReferenceTokens: leakedTokens.length,
    },
    notes,
  };
}

/**
 * Executes DNA Storyboard Planning & Optional Storyboard Animatic Preview.
 *
 * GUARANTEES:
 * - When `renderPreviewVideo` is true, renders `preview_animatic.mp4` classified strictly as
 *   `PREVIEW_ANIMATIC` (`previewStatus = "PREVIEW_READY"`, `previewVideoKey = ...`).
 * - NEVER writes the preview animatic into `outputVideoKey`, `finalProductionVideoKey`, or
 *   `projects.finalVideoPath`!
 * - NEVER marks a MoonReel `projects` row `done` when its `scenes` are `pending` — `projects.status`
 *   stays `"script_ready"` and `run.productionStatus` stays `"SCRIPT_READY"` (`run.status = "preview_ready"`
 *   or `"script_ready"`) until actual provider-generated assets are produced by the Canonical Pipeline!
 */
export async function executeDnaProductionReuse(input: {
  templateId: string;
  versionId?: string;
  ideaOrScript: string;
  nicheId?: string | null;
  projectOverrides?: ProjectDnaOverrides;
  requestedSceneCount?: number;
  isScriptLocked?: boolean;
  language?: string;
  maxShotsPerSegment?: number;
  llmAdapter?: ScriptLlmAdapter | null;
  createMoonReelProject?: boolean;
  renderPreviewVideo?: boolean;
}) {
  const tpl = await getDnaTemplate(input.templateId);
  if (!tpl) throw new Error("Video DNA template not found.");

  const versions = await listDnaVersionsForTemplate(tpl.id);
  const ver =
    (input.versionId ? versions.find((v) => v.id === input.versionId) : undefined) ??
    versions.find((v) => v.id === tpl.activeVersionId) ??
    versions.find((v) => (IMMUTABLE_DNA_STATUSES as readonly string[]).includes(v.lifecycleStatus));

  if (!ver || !(IMMUTABLE_DNA_STATUSES as readonly string[]).includes(ver.lifecycleStatus)) {
    throw new Error(
      "Production reuse requires an APPROVED or ACTIVE Video DNA version. Approve the template version first.",
    );
  }

  const presets = await listStylePresets();
  const primaryPreset = presets.find((p) => p.id === tpl.stylePresetId)?.payload ?? null;
  const secondaryPreset = presets.find((p) => p.id === tpl.secondaryStylePresetId)?.payload ?? null;
  const channelProfile = input.nicheId ? await getNicheDnaProfile(input.nicheId) : null;
  const overrides = projectDnaOverridesSchema.parse(input.projectOverrides ?? {});

  const parentTpl = tpl.parentTemplateId ? await getDnaTemplate(tpl.parentTemplateId) : null;
  const parentVers = parentTpl ? await listDnaVersionsForTemplate(parentTpl.id) : [];
  const parentDna =
    parentVers.find((v) => v.id === parentTpl?.activeVersionId)?.sixteenLayers ??
    parentVers[0]?.sixteenLayers ??
    null;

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

  const links = await listTemplateReferenceLinks(tpl.id);
  const quarantinedTokens: string[] = [];
  const analyses = await getReferenceAnalyses(links.flatMap((lk) => (lk.analysisId ? [lk.analysisId] : [])));
  for (const lk of links) {
    if (!lk.analysisId) continue;
    const analysis = analyses.get(lk.analysisId);
    if (analysis?.recipe?.quarantinedReferenceSpecificContent) {
      quarantinedTokens.push(
        ...analysis.recipe.quarantinedReferenceSpecificContent.detectedOnScreenTextLiterals,
        ...analysis.recipe.quarantinedReferenceSpecificContent.detectedTranscriptSnippets,
      );
    }
  }

  const { storyboard, segments } = await generateStoryboardFromDnaWithLlm({
    ideaOrScript: input.ideaOrScript,
    dna: resolved,
    requestedSceneCount: input.requestedSceneCount,
    isScriptLocked: input.isScriptLocked,
    language: input.language,
    maxShotsPerSegment: input.maxShotsPerSegment,
    llmAdapter: input.llmAdapter,
  });

  const providerId = resolved.generation.params.defaultProviderId;
  const compiledPrompts = compileProviderPromptsFromDna({
    storyboard,
    dna: resolved,
    providerId,
  });

  const comparisonPrecheck = await evaluateProductionRunAgainstDna({
    dna: resolved,
    ideaOrScript: input.ideaOrScript,
    storyboard,
    compiledPrompts,
    videoArtifactKeyForInspection: null,
    artifactClassification: "NONE",
    quarantinedReferenceTokens: quarantinedTokens,
  });
  if (!comparisonPrecheck.antiCloneOriginalityPassed) {
    throw new Error(
      `Anti-Clone Originality check failed: ${comparisonPrecheck.notes.join(" ")}. New script must not copy original reference content.`,
    );
  }

  const runId = randomUUID();
  const previewVideoKey =
    input.renderPreviewVideo !== false
      ? await renderDeterministicStoryboardAnimaticPreview({
          runId,
          dna: resolved,
          storyboard,
        })
      : null;

  const previewStatus: PreviewLifecycleState = previewVideoKey ? "PREVIEW_READY" : "NONE";
  const artifactClassification: ArtifactClassification = previewVideoKey ? "PREVIEW_ANIMATIC" : "NONE";

  // Materialize & pin a native MoonReel project + scenes in PostgreSQL:
  // status MUST remain 'script_ready' and finalVideoPath MUST remain null
  // because all scenes are 'pending' and no real provider assets have been produced yet!
  let createdProjectId: string | null = null;
  if (input.createMoonReelProject && input.nicheId) {
    const dbProj = await tryDb(async () => {
      const [p] = await db
        .insert(projects)
        .values({
          title: input.ideaOrScript.split("\n")[0]!.slice(0, 80),
          topic: input.ideaOrScript,
          nicheId: input.nicheId!,
          aspectRatio: resolved.visual.params.aspectRatio,
          status: "script_ready",
          finalVideoPath: null,
          sceneCount: storyboard.length,
        })
        .returning({ id: projects.id });

      await db.insert(scenes).values(
        storyboard.map((sb, idx) => ({
          projectId: p.id,
          index: idx,
          narration: sb.narration || sb.beatRole,
          visualPrompt: compiledPrompts[idx]!.keyframePrompt,
          camera: sb.cameraMove,
          continuesPrevious: sb.continuesPrevious,
          status: "pending" as const,
        })),
      );
      return p.id;
    });
    if (dbProj.ok) {
      createdProjectId = dbProj.value;
      await pinProjectToApprovedDnaVersion({
        projectId: createdProjectId,
        templateId: tpl.id,
        versionId: ver.id,
        nicheId: input.nicheId,
        projectOverrides: overrides,
      });
    }
  }

  const comparison = await evaluateProductionRunAgainstDna({
    dna: resolved,
    ideaOrScript: input.ideaOrScript,
    storyboard,
    compiledPrompts,
    videoArtifactKeyForInspection: previewVideoKey,
    artifactClassification,
    quarantinedReferenceTokens: quarantinedTokens,
  });

  const now = new Date().toISOString();
  const promptTemplateSlug =
    providerId === "code-motion" ? "code-motion-deterministic" : "muse-keyframe-i2v";

  const runRecord: DnaProductionRunRecord = {
    id: runId,
    projectId: createdProjectId,
    nicheId: input.nicheId ?? null,
    templateId: tpl.id,
    pinnedVersionId: ver.id,
    pinnedVersionNumber: ver.versionNumber,
    providerId,
    promptTemplateSlug,
    promptVersion: 1,
    ideaOrScript: input.ideaOrScript,
    resolvedDna: resolved,
    storyboard,
    segments,
    compiledPrompts,
    artifactClassification,
    previewStatus,
    previewVideoKey,
    productionStatus: "SCRIPT_READY",
    finalProductionVideoKey: null,
    outputVideoKey: null,
    status: previewVideoKey ? "preview_ready" : "planned",
    createdAt: now,
  };

  await writeMirror(`dna-library/runs/${runId}/record.json`, runRecord);
  await tryDb(async () => {
    await db.insert(productionRuns).values({
      id: runRecord.id,
      projectId: runRecord.projectId,
      nicheId: runRecord.nicheId,
      templateId: runRecord.templateId,
      pinnedVersionId: runRecord.pinnedVersionId,
      providerId: runRecord.providerId,
      promptTemplateSlug: runRecord.promptTemplateSlug,
      promptVersion: runRecord.promptVersion,
      ideaOrScript: runRecord.ideaOrScript,
      resolvedDna: runRecord.resolvedDna,
      storyboard: runRecord.storyboard,
      compiledPrompts: runRecord.compiledPrompts,
      outputVideoKey: null, // NEVER store preview animatic as final production output_video_key!
      status: runRecord.status,
    });
  });

  return {
    run: runRecord,
    comparison,
  };
}

/**
 * Section 8 — Learning from Production Feedback:
 * Records accepted/rejected generations with failureType, provider, promptVersion,
 * templateVersion, qualityMeasurements, ownerFeedback, and proposedImprovements.
 * NEVER modifies active/approved production templates automatically — instead generates
 * an approval-gated Candidate Revision (`PENDING_REVIEW`, `isCandidateRevision = true`)!
 */
export async function recordProductionFeedback(input: {
  productionRunId: string;
  verdict: "ACCEPTED" | "REJECTED" | "NEEDS_REVISION";
  failureType?:
    | "CHARACTER_DRIFT"
    | "PACING_TOO_SLOW"
    | "BACKGROUND_FLICKER"
    | "TEXT_LEGIBILITY_LOW"
    | "CAMERA_MOTION_UNSTABLE"
    | "AUDIO_LOUDNESS_MISMATCH"
    | null;
  ownerFeedback: string;
  qualityMeasurements?: Record<string, unknown>;
  generateCandidateRevision?: boolean;
}): Promise<{
  evaluation: DnaQualityEvaluationRecord;
  candidateRevision: DnaVersionRecord | null;
}> {
  let runRec: DnaProductionRunRecord | null = null;
  const dbRun = await tryDb(async () => {
    const r = await db.query.productionRuns.findFirst({
      where: eq(productionRuns.id, input.productionRunId),
    });
    if (!r) return null;
    const ver = await getDnaVersion(r.pinnedVersionId);
    const sb = (r.storyboard ?? []).map((s, idx) => ({
      ...s,
      segmentIndex: Math.floor(idx / 10),
    }));
    const isRealProd = Boolean(r.outputVideoKey && !/preview|animatic/i.test(r.outputVideoKey));
    return {
      id: r.id,
      projectId: r.projectId,
      nicheId: r.nicheId,
      templateId: r.templateId,
      pinnedVersionId: r.pinnedVersionId,
      pinnedVersionNumber: ver?.versionNumber ?? 1,
      providerId: r.providerId,
      promptTemplateSlug: r.promptTemplateSlug,
      promptVersion: r.promptVersion,
      ideaOrScript: r.ideaOrScript,
      resolvedDna: r.resolvedDna,
      storyboard: sb,
      segments: partitionIntoResumableSegments(sb, 10, (x) => `${x.sceneIndex}|${x.narration}`),
      compiledPrompts: r.compiledPrompts,
      artifactClassification: isRealProd
        ? "PROVIDER_PRODUCTION_MASTER"
        : r.status === "preview_ready"
          ? "PREVIEW_ANIMATIC"
          : "NONE",
      previewStatus: r.status === "preview_ready" ? "PREVIEW_READY" : "NONE",
      previewVideoKey: r.status === "preview_ready" ? `dna-library/runs/${r.id}/preview_animatic.mp4` : null,
      productionStatus: isRealProd ? "COMPLETED" : "SCRIPT_READY",
      finalProductionVideoKey: isRealProd ? r.outputVideoKey : null,
      outputVideoKey: isRealProd ? r.outputVideoKey : null,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
    } satisfies DnaProductionRunRecord;
  });

  if (dbRun.ok && dbRun.value) {
    runRec = dbRun.value;
  } else {
    try {
      const { readFile } = await import("node:fs/promises");
      runRec = JSON.parse(
        await readFile(resolveKey(`dna-library/runs/${input.productionRunId}/record.json`), "utf-8"),
      ) as DnaProductionRunRecord;
    } catch {
      runRec = null;
    }
  }
  if (!runRec) throw new Error(`Production run ${input.productionRunId} not found`);

  const pinnedVer = await getDnaVersion(runRec.pinnedVersionId);
  if (!pinnedVer) throw new Error("Pinned DNA version not found");

  const comp = await evaluateProductionRunAgainstDna({
    dna: runRec.resolvedDna,
    ideaOrScript: runRec.ideaOrScript,
    storyboard: runRec.storyboard,
    compiledPrompts: runRec.compiledPrompts,
    videoArtifactKeyForInspection: runRec.finalProductionVideoKey ?? runRec.previewVideoKey,
    artifactClassification: runRec.artifactClassification,
  });

  const proposedImprovements: string[] = [];
  const candidateLayers = structuredClone(pinnedVer.sixteenLayers);

  if (input.verdict !== "ACCEPTED") {
    switch (input.failureType) {
      case "CHARACTER_DRIFT":
        proposedImprovements.push(
          "Reduce editing.maxChainedContinuationShots from current value to 1 to force fresh Keyframe anchors.",
        );
        candidateLayers.editing.params.maxChainedContinuationShots = 1;
        break;
      case "PACING_TOO_SLOW":
        proposedImprovements.push(
          "Tighten timeline.medianShotDurationSec by 20% and reduce hookDeadlineSec to <= 2.5s.",
        );
        candidateLayers.timeline.params.medianShotDurationSec = Number(
          Math.max(1.5, candidateLayers.timeline.params.medianShotDurationSec * 0.8).toFixed(2),
        );
        candidateLayers.narrative.params.hookDeadlineSec = Math.min(
          2.5,
          candidateLayers.narrative.params.hookDeadlineSec,
        );
        break;
      case "BACKGROUND_FLICKER":
        proposedImprovements.push(
          "Lock camera.lockedTripodOnly = true and enforce solid canvas anchor in visual layer.",
        );
        candidateLayers.camera.params.lockedTripodOnly = true;
        candidateLayers.camera.params.allowedCameraMoves = ["static"];
        break;
      case "TEXT_LEGIBILITY_LOW":
        proposedImprovements.push(
          "Raise typography.minHookFontPx1080 to 92px and minContrastRatio to 8.5:1 with burned Satori captions.",
        );
        candidateLayers.typography.params.minHookFontPx1080 = Math.max(
          92,
          candidateLayers.typography.params.minHookFontPx1080,
        );
        candidateLayers.typography.params.minContrastRatio = Math.max(
          8.5,
          candidateLayers.typography.params.minContrastRatio,
        );
        candidateLayers.typography.params.captionPolicy = "burned_satori_captions";
        break;
      case "CAMERA_MOTION_UNSTABLE":
        proposedImprovements.push("Restrict camera moves to static and slow_push_in only.");
        candidateLayers.camera.params.allowedCameraMoves = ["static", "slow_push_in"];
        break;
      default:
        proposedImprovements.push(
          "Increase quality.minDnaAlignmentScore floor by +3 points based on owner review feedback.",
        );
        candidateLayers.quality.params.minDnaAlignmentScore = Math.min(
          95,
          candidateLayers.quality.params.minDnaAlignmentScore + 3,
        );
        break;
    }
  }

  const evalId = randomUUID();
  let candidateRevision: DnaVersionRecord | null = null;

  if (input.verdict !== "ACCEPTED" && (input.generateCandidateRevision ?? true)) {
    const forked = await updateOrCreateNewDnaVersion({
      templateId: runRec.templateId,
      baseVersionId: pinnedVer.id,
      sixteenLayers: candidateLayers,
      changeSummary: `Candidate revision from feedback (${input.failureType ?? "OWNER_FEEDBACK"}): ${proposedImprovements[0] ?? input.ownerFeedback}`,
      isCandidateRevision: true,
      sourceEvaluationId: evalId,
      targetInitialStatus: "PENDING_REVIEW",
    });
    candidateRevision = forked.version;
  }

  const evaluation: DnaQualityEvaluationRecord = {
    id: evalId,
    productionRunId: runRec.id,
    templateId: runRec.templateId,
    templateVersionId: pinnedVer.id,
    templateVersionNumber: pinnedVer.versionNumber,
    providerId: runRec.providerId,
    promptVersion: runRec.promptVersion,
    verdict: input.verdict,
    failureType: input.failureType ?? null,
    overallDnaAlignmentScore: comp.overallDnaAlignmentScore,
    antiCloneOriginalityPassed: comp.antiCloneOriginalityPassed,
    layerScores: comp.layerScores,
    qualityMeasurements: { ...comp.qualityMeasurements, ...(input.qualityMeasurements ?? {}) },
    ownerFeedback: input.ownerFeedback,
    proposedImprovements,
    candidateRevisionVersionId: candidateRevision?.id ?? null,
    createdAt: new Date().toISOString(),
  };

  await writeMirror(`dna-library/evaluations/${evalId}.json`, evaluation);
  await tryDb(async () => {
    await db.insert(qualityEvaluations).values({
      id: evaluation.id,
      productionRunId: evaluation.productionRunId,
      templateId: evaluation.templateId,
      templateVersionId: evaluation.templateVersionId,
      templateVersionNumber: evaluation.templateVersionNumber,
      providerId: evaluation.providerId,
      promptVersion: evaluation.promptVersion,
      verdict: evaluation.verdict,
      failureType: evaluation.failureType,
      overallDnaAlignmentScore: evaluation.overallDnaAlignmentScore,
      antiCloneOriginalityPassed: evaluation.antiCloneOriginalityPassed,
      layerScores: evaluation.layerScores,
      qualityMeasurements: evaluation.qualityMeasurements,
      ownerFeedback: evaluation.ownerFeedback,
      proposedImprovements: evaluation.proposedImprovements,
      candidateRevisionVersionId: evaluation.candidateRevisionVersionId,
    });
    await db
      .update(productionRuns)
      .set({
        status: input.verdict === "ACCEPTED" ? "accepted" : "rejected",
        updatedAt: new Date(),
      })
      .where(eq(productionRuns.id, runRec.id));
  });

  return { evaluation, candidateRevision };
}

export async function listProductionRunsForTemplate(templateId: string): Promise<DnaProductionRunRecord[]> {
  const dbRes = await tryDb(async () => {
    const rows = await db
      .select()
      .from(productionRuns)
      .where(eq(productionRuns.templateId, templateId))
      .orderBy(desc(productionRuns.createdAt))
      .limit(20);
    const versions = await getDnaVersions(rows.map((r) => r.pinnedVersionId));
    return Promise.all(
      rows.map(async (r) => {
        const ver = versions.get(r.pinnedVersionId) ?? null;
        const sb = (r.storyboard ?? []).map((s, idx) => ({
          ...s,
          segmentIndex: Math.floor(idx / 10),
        }));
        const isRealProd = Boolean(r.outputVideoKey && !/preview|animatic/i.test(r.outputVideoKey));
        return {
          id: r.id,
          projectId: r.projectId,
          nicheId: r.nicheId,
          templateId: r.templateId,
          pinnedVersionId: r.pinnedVersionId,
          pinnedVersionNumber: ver?.versionNumber ?? 1,
          providerId: r.providerId,
          promptTemplateSlug: r.promptTemplateSlug,
          promptVersion: r.promptVersion,
          ideaOrScript: r.ideaOrScript,
          resolvedDna: r.resolvedDna,
          storyboard: sb,
          segments: partitionIntoResumableSegments(sb, 10, (x) => `${x.sceneIndex}|${x.narration}`),
          compiledPrompts: r.compiledPrompts,
          artifactClassification: (isRealProd
            ? "PROVIDER_PRODUCTION_MASTER"
            : r.status === "preview_ready"
              ? "PREVIEW_ANIMATIC"
              : "NONE") as ArtifactClassification,
          previewStatus: (r.status === "preview_ready" ? "PREVIEW_READY" : "NONE") as PreviewLifecycleState,
          previewVideoKey:
            r.status === "preview_ready" ? `dna-library/runs/${r.id}/preview_animatic.mp4` : null,
          productionStatus: (isRealProd ? "COMPLETED" : "SCRIPT_READY") as ProductionLifecycleState,
          finalProductionVideoKey: isRealProd ? r.outputVideoKey : null,
          outputVideoKey: isRealProd ? r.outputVideoKey : null,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        };
      }),
    );
  });
  return dbRes.ok ? dbRes.value : [];
}
