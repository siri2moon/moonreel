import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { promisify } from "node:util";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { qaGenreFidelityEvaluations } from "@/db/schema-qa";
import { resolveKey } from "@/lib/storage";
import { analyzeVideoWithDeepIntelligence } from "@/lib/video-intelligence/deep-dna-extractor";
import type { MultimodalTranscriptCue } from "@/lib/video-intelligence/multimodal-adapter";
import {
  evaluateStrictGenreCompatibility,
  resolveCanonicalTaxonomyNode,
} from "@/lib/video-intelligence/strict-taxonomy";
import {
  genreFidelityEvaluationSchema,
  genreFidelityRubricWeightsSchema,
  type GenreFidelityEvaluation,
  type GenreFidelityRubricWeights,
  type HardRejectionFinding,
  type ProjectQualityInspection,
  type ShotQualityInspection,
} from "./schema";

const execFileAsync = promisify(execFile);

/**
 * STRICT TAXONOMY BLIND GENRE FIDELITY EVALUATOR
 *
 * Enforces Hard Invariants:
 *   1. ZERO substring matching (`.includes()`) and ZERO broad synonym groups (`genreFamilyMatches` removed).
 *   2. Strict taxonomy compatibility via `evaluateStrictGenreCompatibility`:
 *      - Expected Horror + classified Education + title "Cinematic Horror" -> HARD_REJECTED (`WRONG_PRIMARY_GENRE`)
 *      - Expected Horror + classified Unknown + title "Horror Reference" -> MANUAL_REVIEW_REQUIRED (`UNKNOWN_OUTPUT_GENRE_CLASSIFICATION`)
 *      - Expected Horror + classified Drama (without approved compatibility) -> HARD_REJECTED (`WRONG_PRIMARY_GENRE`)
 *      - Expected Finance + classified Stickman -> HARD_REJECTED (`WRONG_PRIMARY_GENRE`)
 *   3. `UNKNOWN` ALWAYS triggers `MANUAL_REVIEW_REQUIRED` (never auto-passes!).
 *   4. NEVER falls back to `expectedDna.primaryGenreSlug` when analysis fails, throws, or abstains!
 *   5. ZERO test-only override parameters (`forcedWrongPrimaryGenreOverride`, `forcedConfidenceOverride`,
 *      or `runClosedLoopVideoIntelligence: false` removed) — production callers can never override
 *      observed classification or epistemic confidence.
 *   6. Inspects ONLY actual signals physically embedded inside `completedVideoStorageKey` (frames, OCR,
 *      audio, and embedded `mov_text` subtitle tracks extracted from the MP4 container) — NEVER uses
 *      `completedVideoTitle`, filename, or unverified `outputScriptText` prompt/storyboard text to
 *      establish genre classification!
 */

export const BENCHMARK_CALIBRATION_PROFILES: Record<
  string,
  { name: string; rubric: GenreFidelityRubricWeights; notes: string }
> = {
  "universal-default-90": {
    name: "Universal Studio Default Benchmark (90/100)",
    rubric: genreFidelityRubricWeightsSchema.parse({}),
    notes: "Standard 100-point rubric (25/20/15/10/10/10/5/5) with 90.0 acceptance floor.",
  },
  "stickman-2d-benchmark": {
    name: "Stickman 2D Cel & Whiteboard Benchmark",
    rubric: genreFidelityRubricWeightsSchema.parse({ acceptanceThreshold: 90 }),
    notes: "Calibrated for high-contrast cel/whiteboard geometry and voice-driven pacing.",
  },
  "hand-drawn-explainer-benchmark": {
    name: "Hand-Drawn #F8F6EF Wax-Crayon Explainer Benchmark",
    rubric: genreFidelityRubricWeightsSchema.parse({ acceptanceThreshold: 90 }),
    notes: "Calibrated for #F8F6EF paper canvas invariance and caption-safe 15% margin.",
  },
  "cinematic-horror-mystery-benchmark": {
    name: "Cinematic Horror & Mystery Narrative Benchmark",
    rubric: genreFidelityRubricWeightsSchema.parse({ acceptanceThreshold: 90 }),
    notes: "Calibrated for low-key lighting continuity, dramatic silence drops, and character lock.",
  },
  "code-motion-graphics-benchmark": {
    name: "Deterministic Code Motion Graphics Benchmark",
    rubric: genreFidelityRubricWeightsSchema.parse({ acceptanceThreshold: 92 }),
    notes: "Higher 92/100 bar for deterministic vector/chart motion graphics.",
  },
};

export const FORBIDDEN_PRODUCTION_QA_OVERRIDE_KEYS = [
  "forcedWrongPrimaryGenreOverride",
  "forcedConfidenceOverride",
  "observedClassificationOverride",
  "classifiedGenreOverride",
  "confidenceOverride",
  "runClosedLoopVideoIntelligence",
  "bypassHardQc",
  "mockClassification",
] as const;

export function assertNoProductionQaOverrides(payload: Record<string, unknown>): void {
  const nestedAudit =
    payload.productionAudit && typeof payload.productionAudit === "object"
      ? (payload.productionAudit as Record<string, unknown>)
      : {};
  for (const key of FORBIDDEN_PRODUCTION_QA_OVERRIDE_KEYS) {
    if (key in payload || key in nestedAudit) {
      throw new Error(
        `PRODUCTION_QA_OVERRIDE_FORBIDDEN: Parameter '${key}' is strictly prohibited; callers cannot override observed classification, confidence, or closed-loop MP4 analysis.`,
      );
    }
  }
}

function computeFourGramOverlap(sourceText: string, outputText: string): number {
  const tokenize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2);
  const srcTokens = tokenize(sourceText);
  const outTokens = tokenize(outputText);
  if (srcTokens.length < 4 || outTokens.length < 4) return 0;

  const grams = (arr: string[]) => {
    const set = new Set<string>();
    for (let i = 0; i <= arr.length - 4; i++) {
      set.add(arr.slice(i, i + 4).join(" "));
    }
    return set;
  };
  const sSet = grams(srcTokens);
  const oSet = grams(outTokens);
  let inter = 0;
  for (const g of oSet) {
    if (sSet.has(g)) inter += 1;
  }
  return inter / Math.max(1, Math.min(sSet.size, oSet.size));
}

export interface StrictGenreGateDecision {
  compatible: boolean;
  isUnknownClassification: boolean;
  gateAction: "PASS" | "REQUIRE_MANUAL_REVIEW" | "HARD_REJECT";
  rejectionCode: "WRONG_PRIMARY_GENRE" | "UNKNOWN_OUTPUT_GENRE_CLASSIFICATION" | null;
  scoreRatio: number;
  titleIgnored: true;
  explanation: string;
}

/**
 * Pure strict-taxonomy genre compatibility decision engine .
 *  - Completely ignores `completedVideoTitle` (zero title/filename leakage).
 *  - Treats `UNKNOWN` / `tax:genre:unknown` / unresolved empty classification as `REQUIRE_MANUAL_REVIEW`.
 *  - Treats cross-axis classifications (e.g. `Stickman` vs `Finance`, `Cinematic` vs `Horror`) and
 *    unapproved sibling genres (e.g. `Drama` vs `Horror`, `Education` vs `Horror`) as `HARD_REJECT`.
 */
export function evaluateStrictGenreMatchGate(params: {
  expectedPrimaryGenre: string;
  observedClassification: string;
  completedVideoTitle?: string;
}): StrictGenreGateDecision {
  const rawObs = (params.observedClassification ?? "").trim();
  const obsAnyAxis = resolveCanonicalTaxonomyNode(rawObs);
  const obsGenreAxis = resolveCanonicalTaxonomyNode(rawObs, ["CONTENT_GENRE", "CONTENT_SUBGENRE"]);

  const isExplicitUnknown =
    !rawObs ||
    rawObs.toLowerCase() === "unknown" ||
    rawObs.toLowerCase() === "tax:genre:unknown" ||
    rawObs.toLowerCase() === "tax:subgenre:unknown" ||
    Boolean(obsGenreAxis?.isAbstentionNode);

  if (isExplicitUnknown) {
    return {
      compatible: false,
      isUnknownClassification: true,
      gateAction: "REQUIRE_MANUAL_REVIEW",
      rejectionCode: "UNKNOWN_OUTPUT_GENRE_CLASSIFICATION",
      scoreRatio: 0,
      titleIgnored: true,
      explanation: `Observed output classification is UNKNOWN ('${rawObs || "unknown"}'); title hint is ignored and mandatory human director review is required.`,
    };
  }

  // Cross-axis check (e.g. Expected Finance, classified Stickman -> VISUAL_MEDIUM != CONTENT_GENRE)
  if (obsAnyAxis && obsAnyAxis.axis !== "CONTENT_GENRE" && obsAnyAxis.axis !== "CONTENT_SUBGENRE") {
    return {
      compatible: false,
      isUnknownClassification: false,
      gateAction: "HARD_REJECT",
      rejectionCode: "WRONG_PRIMARY_GENRE",
      scoreRatio: 0,
      titleIgnored: true,
      explanation: `Cross-axis conflation blocked: observed '${obsAnyAxis.id}' belongs to axis '${obsAnyAxis.axis}', which cannot satisfy expected content genre '${params.expectedPrimaryGenre}'.`,
    };
  }

  const verdict = evaluateStrictGenreCompatibility(params.expectedPrimaryGenre, rawObs);
  if (verdict.compatible) {
    return {
      compatible: true,
      isUnknownClassification: false,
      gateAction: "PASS",
      rejectionCode: null,
      scoreRatio: Math.max(0.95, verdict.scoreRatio),
      titleIgnored: true,
      explanation: verdict.explanation,
    };
  }

  return {
    compatible: false,
    isUnknownClassification: false,
    gateAction: "HARD_REJECT",
    rejectionCode: "WRONG_PRIMARY_GENRE",
    scoreRatio: verdict.scoreRatio,
    titleIgnored: true,
    explanation: verdict.explanation,
  };
}

function parseSrtToTranscriptCues(srtText: string): MultimodalTranscriptCue[] {
  const cues: MultimodalTranscriptCue[] = [];
  const blocks = srtText.trim().split(/\r?\n\r?\n/).filter(Boolean);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx < 0) continue;
    const m = lines[timeIdx]!.match(
      /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/,
    );
    if (!m) continue;
    const startSec =
      Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    const endSec =
      Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    const text = lines
      .slice(timeIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (text.length > 0 && endSec > startSec) {
      cues.push({
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        text,
        source: "embedded_subtitle",
      });
    }
  }
  return cues;
}

/**
 * Extracts ONLY subtitle streams physically muxed inside the completed MP4 binary (`mov_text` / `subrip`).
 * Never reads prompt text or storyboard strings!
 */
export async function extractEmbeddedSubtitlesFromMp4(
  videoAbsPath: string,
): Promise<MultimodalTranscriptCue[]> {
  if (!fs.existsSync(videoAbsPath)) return [];
  try {
    const { stdout: probeOut } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "s",
      "-show_entries",
      "stream=index,codec_name",
      "-of",
      "json",
      videoAbsPath,
    ]);
    const parsed = JSON.parse(probeOut) as { streams?: Array<{ index?: number }> };
    if (!parsed.streams || parsed.streams.length === 0) return [];

    const { stdout: srtOut } = await execFileAsync("ffmpeg", [
      "-v",
      "error",
      "-i",
      videoAbsPath,
      "-map",
      "0:s:0",
      "-f",
      "srt",
      "-",
    ]);
    return parseSrtToTranscriptCues(srtOut);
  } catch {
    return [];
  }
}

export interface EvaluateGenreFidelityParams {
  projectId?: string | null;
  renderJobId?: string | null;
  dnaTemplateId?: string | null;
  pinnedDnaVersionId?: string | null;
  benchmarkProfileSlug?: string;
  rubricOverrides?: Partial<GenreFidelityRubricWeights>;
  completedVideoTitle: string;
  completedVideoStorageKey: string;
  expectedDna: {
    primaryGenreSlug: string;
    subgenreSlug?: string;
    expectedVisualMedium?: string;
    fixedCanvasHex?: string | null;
    targetCutsPerMinute?: number;
    dnaProhibitsPanZoom?: boolean;
    mandatoryReferenceAssetKeys?: string[];
  };
  shotInspections: ShotQualityInspection[];
  projectInspection: ProjectQualityInspection;
  productionAudit: {
    outputScriptText: string;
    lockedOriginalScriptText?: string | null;
    scriptModificationAuthorized?: boolean;
    attachedReferenceAssetKeys?: string[];
    referenceSourceCharacterNames?: string[];
    referenceSourceTranscript?: string;
    unresolvedLicensingOrSafetyIssues?: string[];
  };
}

export async function evaluateCompletedVideoGenreFidelity(
  params: EvaluateGenreFidelityParams,
): Promise<GenreFidelityEvaluation> {
  // Block any runtime untyped override injection
  assertNoProductionQaOverrides(params as unknown as Record<string, unknown>);

  const profileSlug = params.benchmarkProfileSlug ?? "universal-default-90";
  const baseRubric =
    BENCHMARK_CALIBRATION_PROFILES[profileSlug]?.rubric ??
    genreFidelityRubricWeightsSchema.parse({});
  const rubric = genreFidelityRubricWeightsSchema.parse({
    ...baseRubric,
    ...(params.rubricOverrides ?? {}),
  });

  // 1. Closed-Loop Blind Analysis of the Actual Completed MP4
  // Initialize strictly to `tax:genre:unknown` with confidence 0.
  // NEVER fall back to `params.expectedDna.primaryGenreSlug` if analysis fails or abstains,
  // and NEVER feed `completedVideoTitle` or unverified `outputScriptText` into classification!
  let classifiedPrimaryGenre = "tax:genre:unknown";
  let classifiedSubgenre = "tax:subgenre:unknown";
  let classifiedVisualMedium = "tax:medium:unknown";
  let analyzerConfidence = 0.0;
  let analysisFailureNote: string | null = null;

  try {
    const absMp4 = resolveKey(params.completedVideoStorageKey);
    if (!fs.existsSync(absMp4)) {
      throw new Error(`Completed MP4 does not exist on disk at '${params.completedVideoStorageKey}'`);
    }
    const embeddedMp4Cues = await extractEmbeddedSubtitlesFromMp4(absMp4);
    const blindDeep = await analyzeVideoWithDeepIntelligence({
      videoStorageKey: params.completedVideoStorageKey,
      supplementaryTranscripts: embeddedMp4Cues,
      blindMode: true,
      metadataHints: null,
      persistToDb: false,
    });

    classifiedPrimaryGenre = blindDeep.strictTaxonomy.primaryContentGenreId || "tax:genre:unknown";
    classifiedSubgenre = blindDeep.strictTaxonomy.subgenreId || "tax:subgenre:unknown";
    classifiedVisualMedium = blindDeep.strictTaxonomy.visualMediumId || "tax:medium:unknown";
    const rawConf = blindDeep.strictTaxonomy.primaryContentGenreConfidence;
    analyzerConfidence =
      typeof rawConf === "number" && Number.isFinite(rawConf)
        ? Math.max(0, Math.min(1, rawConf))
        : 0.35;
  } catch (err) {
    classifiedPrimaryGenre = "tax:genre:unknown";
    classifiedSubgenre = "tax:subgenre:unknown";
    classifiedVisualMedium = "tax:medium:unknown";
    analyzerConfidence = 0.0;
    analysisFailureNote = err instanceof Error ? err.message : String(err);
  }

  // 2. Anti-Clone Originality Check (Zero reward for copying reference characters or dialogue!)
  const outScriptLower = params.productionAudit.outputScriptText.toLowerCase();
  const characterOverlapDetected = (
    params.productionAudit.referenceSourceCharacterNames ?? []
  ).some((name) => name.trim().length >= 3 && outScriptLower.includes(name.trim().toLowerCase()));

  const dialogueOverlapRatio = params.productionAudit.referenceSourceTranscript
    ? Number(
        computeFourGramOverlap(
          params.productionAudit.referenceSourceTranscript,
          params.productionAudit.outputScriptText,
        ).toFixed(3),
      )
    : 0;

  const antiClonePassed = !characterOverlapDetected && dialogueOverlapRatio <= 0.18;

  // 3. Evaluate All Hard Rejection & Manual Review Conditions (NEVER overridden by numeric score!)
  const hardRejections: HardRejectionFinding[] = [];

  if (/preview|animatic|master-preview/i.test(params.completedVideoStorageKey)) {
    hardRejections.push({
      code: "PREVIEW_ASSET_SUBSTITUTION",
      action: "HARD_REJECT",
      affectedShotIds: [],
      explanation: `Preview/animatic artifact '${params.completedVideoStorageKey}' substituted for production MP4.`,
    });
  }

  const genreGate = evaluateStrictGenreMatchGate({
    expectedPrimaryGenre: params.expectedDna.primaryGenreSlug,
    observedClassification: classifiedPrimaryGenre,
    completedVideoTitle: params.completedVideoTitle,
  });

  if (genreGate.gateAction === "HARD_REJECT" && genreGate.rejectionCode) {
    hardRejections.push({
      code: genreGate.rejectionCode,
      action: "HARD_REJECT",
      affectedShotIds: [],
      explanation: genreGate.explanation,
    });
  } else if (genreGate.gateAction === "REQUIRE_MANUAL_REVIEW") {
    hardRejections.push({
      code: "UNKNOWN_OUTPUT_GENRE_CLASSIFICATION",
      action: "REQUIRE_MANUAL_REVIEW",
      affectedShotIds: [],
      explanation: analysisFailureNote
        ? `Closed-loop MP4 analysis failed (${analysisFailureNote}); fallback to expected DNA genre is prohibited. Manual review required.`
        : genreGate.explanation,
    });
  }

  const styleFailedShots = params.shotInspections
    .filter((s) => !s.checks.visualStyle.passed)
    .map((s) => s.shotId);
  if (styleFailedShots.length > 0 || !params.projectInspection.checks.styleConsistency.passed) {
    hardRejections.push({
      code: "LOCKED_VISUAL_STYLE_VIOLATION",
      action: "HARD_REJECT",
      affectedShotIds: styleFailedShots,
      explanation: `Locked visual style / canvas rule violated on shot(s): [${styleFailedShots.join(", ") || "project-level"}].`,
    });
  }

  const idDriftShots = params.shotInspections
    .filter((s) => !s.checks.characterIdentity.passed || !s.checks.costume.passed)
    .map((s) => s.shotId);
  if (idDriftShots.length > 0) {
    hardRejections.push({
      code: "CHARACTER_IDENTITY_DRIFT",
      action: "HARD_REJECT",
      affectedShotIds: idDriftShots,
      explanation: `Character identity or wardrobe drift measured on shot(s): [${idDriftShots.join(", ")}].`,
    });
  }

  if (!params.projectInspection.checks.missingOrDuplicateShots.passed) {
    hardRejections.push({
      code: "MISSING_SCENES",
      action: "HARD_REJECT",
      affectedShotIds: [],
      explanation: params.projectInspection.checks.missingOrDuplicateShots.detail,
    });
  }

  if (
    params.productionAudit.lockedOriginalScriptText &&
    !params.productionAudit.scriptModificationAuthorized &&
    params.productionAudit.outputScriptText.trim() !==
      params.productionAudit.lockedOriginalScriptText.trim()
  ) {
    hardRejections.push({
      code: "UNAUTHORIZED_SCRIPT_MODIFICATION",
      action: "HARD_REJECT",
      affectedShotIds: [],
      explanation: "Output script differs from locked script without owner authorization.",
    });
  }

  const audioCorruptShots = params.shotInspections
    .filter((s) => !s.checks.audioDefects.passed)
    .map((s) => s.shotId);
  if (
    audioCorruptShots.length > 0 ||
    !params.projectInspection.checks.audioVideoSynchronization.passed
  ) {
    hardRejections.push({
      code: "AUDIO_CORRUPTION",
      action: "HARD_REJECT",
      affectedShotIds: audioCorruptShots,
      explanation: "Audio clipping, severe A/V desynchronization, or corrupted audio stream detected.",
    });
  }

  if (
    !params.projectInspection.checks.exportIntegrity.passed ||
    !params.projectInspection.checks.blackFrames.passed
  ) {
    hardRejections.push({
      code: "BROKEN_FINAL_OUTPUT",
      action: "HARD_REJECT",
      affectedShotIds: [],
      explanation: "Broken final MP4 container, undecodable stream, or accidental black frames detected.",
    });
  }

  const motionViolatedShots = params.shotInspections
    .filter(
      (s) =>
        (params.expectedDna.dnaProhibitsPanZoom && !s.checks.cameraBehavior.passed) ||
        !s.checks.motionBehavior.passed,
    )
    .map((s) => s.shotId);
  if (motionViolatedShots.length > 0) {
    hardRejections.push({
      code: "EXPLICIT_MOTION_RESTRICTION_VIOLATION",
      action: "HARD_REJECT",
      affectedShotIds: motionViolatedShots,
      explanation: `Explicit Video DNA camera/motion restriction violated on shot(s): [${motionViolatedShots.join(", ")}].`,
    });
  }

  const mandatoryRefs = params.expectedDna.mandatoryReferenceAssetKeys ?? [];
  const attachedRefs = new Set(params.productionAudit.attachedReferenceAssetKeys ?? []);
  const missingRefs = mandatoryRefs.filter((r) => !attachedRefs.has(r));
  if (missingRefs.length > 0) {
    hardRejections.push({
      code: "MISSING_MANDATORY_REFERENCE_ASSETS",
      action: "REQUIRE_MANUAL_REVIEW",
      affectedShotIds: [],
      explanation: `Missing mandatory reference asset(s): [${missingRefs.join(", ")}].`,
    });
  }

  const licenseIssues = [...(params.productionAudit.unresolvedLicensingOrSafetyIssues ?? [])];
  if (!antiClonePassed) {
    licenseIssues.push(
      `Anti-Clone IP violation: characterOverlap=${characterOverlapDetected}, dialogueOverlap=${dialogueOverlapRatio}`,
    );
  }
  if (licenseIssues.length > 0) {
    hardRejections.push({
      code: "UNRESOLVED_LICENSING_OR_SAFETY_VIOLATION",
      action: "HARD_REJECT",
      affectedShotIds: [],
      explanation: licenseIssues.join("; "),
    });
  }

  // 4. Compute 8-Dimension 100-Point Rubric Scores from Measured Shot & Project Inspections
  const avgShotRatio = (fn: (s: ShotQualityInspection) => number, fallback = 0) =>
    params.shotInspections.length > 0
      ? params.shotInspections.reduce((acc, s) => acc + fn(s), 0) / params.shotInspections.length
      : fallback;

  const avgShotConf = (fn: (s: ShotQualityInspection) => number, fallback = 0.5) =>
    params.shotInspections.length > 0
      ? params.shotInspections.reduce((acc, s) => acc + fn(s), 0) / params.shotInspections.length
      : fallback;

  const rGenre = genreGate.scoreRatio;
  const rVisual =
    params.shotInspections.length > 0
      ? 0.6 * avgShotRatio((s) => s.checks.visualStyle.scoreRatio) +
        0.4 * params.projectInspection.checks.visualConsistency.scoreRatio
      : params.projectInspection.checks.visualConsistency.scoreRatio;
  const rCharWorld =
    params.shotInspections.length > 0
      ? avgShotRatio(
          (s) =>
            (s.checks.characterIdentity.scoreRatio +
              s.checks.costume.scoreRatio +
              s.checks.environment.scoreRatio) /
            3,
        )
      : 0;
  const rPacing =
    0.5 * params.projectInspection.checks.narrativeProgression.scoreRatio +
    0.5 * params.projectInspection.checks.emotionalPacing.scoreRatio;
  const rCamMotion =
    params.shotInspections.length > 0
      ? avgShotRatio((s) => (s.checks.cameraBehavior.scoreRatio + s.checks.motionBehavior.scoreRatio) / 2)
      : 0;
  const rEditing =
    (params.projectInspection.checks.shotContinuity.scoreRatio +
      params.projectInspection.checks.transitionDefects.scoreRatio +
      params.projectInspection.checks.finalDuration.scoreRatio) /
    3;
  const rAudio =
    0.5 * params.projectInspection.checks.audioVideoSynchronization.scoreRatio +
    0.5 * params.projectInspection.checks.loudnessAndSilence.scoreRatio;
  const rTech =
    (params.projectInspection.checks.exportIntegrity.scoreRatio +
      params.projectInspection.checks.blackFrames.scoreRatio +
      params.projectInspection.checks.unintendedFlashes.scoreRatio) /
    3;

  const dim = (
    key: string,
    ratio: number,
    maxPoints: number,
    conf: number,
    evidenceSummary: string,
  ) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    return {
      dimensionKey: key,
      earnedPoints: Number((clamped * maxPoints).toFixed(2)),
      maxPoints,
      ratio: Number(clamped.toFixed(3)),
      confidence: Number(Math.max(0, Math.min(1, conf)).toFixed(3)),
      evidenceSummary,
    };
  };

  const dimensions = {
    genreAndSubgenreFidelity: dim(
      "genreAndSubgenreFidelity",
      rGenre,
      rubric.genreAndSubgenre,
      analyzerConfidence,
      `Blind MP4 classification '${classifiedPrimaryGenre}/${classifiedSubgenre}' vs DNA '${params.expectedDna.primaryGenreSlug}' (title ignored)`,
    ),
    visualStyleFidelity: dim(
      "visualStyleFidelity",
      rVisual,
      rubric.visualStyle,
      avgShotConf((s) => s.checks.visualStyle.confidence, params.projectInspection.checks.visualConsistency.confidence),
      `Medium '${classifiedVisualMedium}', palette & temporal luminance consistency`,
    ),
    characterAndWorldConsistency: dim(
      "characterAndWorldConsistency",
      rCharWorld,
      rubric.characterAndWorldConsistency,
      avgShotConf(
        (s) =>
          (s.checks.characterIdentity.confidence +
            s.checks.costume.confidence +
            s.checks.environment.confidence) /
          3,
        0.4,
      ),
      `Identity, wardrobe, and periphery environment invariance across ${params.shotInspections.length} inspected shot(s)`,
    ),
    narrativePacingFidelity: dim(
      "narrativePacingFidelity",
      rPacing,
      rubric.narrativePacing,
      (params.projectInspection.checks.narrativeProgression.confidence +
        params.projectInspection.checks.emotionalPacing.confidence) /
        2,
      params.projectInspection.checks.narrativeProgression.detail,
    ),
    cameraAndMotionFidelity: dim(
      "cameraAndMotionFidelity",
      rCamMotion,
      rubric.cameraAndMotion,
      avgShotConf((s) => (s.checks.cameraBehavior.confidence + s.checks.motionBehavior.confidence) / 2, 0.5),
      "SSIM camera stillness & inter-frame motion budget adherence",
    ),
    editingFidelity: dim(
      "editingFidelity",
      rEditing,
      rubric.editing,
      (params.projectInspection.checks.shotContinuity.confidence +
        params.projectInspection.checks.transitionDefects.confidence +
        params.projectInspection.checks.finalDuration.confidence) /
        3,
      "Cut boundary continuity, zero transition pops, and exact final duration",
    ),
    audioFidelity: dim(
      "audioFidelity",
      rAudio,
      rubric.audio,
      (params.projectInspection.checks.audioVideoSynchronization.confidence +
        params.projectInspection.checks.loudnessAndSilence.confidence) /
        2,
      `A/V sync drift ${params.projectInspection.avSyncDriftSec}s, loudness ${params.projectInspection.measuredIntegratedLufs ?? "N/A"} LUFS`,
    ),
    technicalIntegrity: dim(
      "technicalIntegrity",
      rTech,
      rubric.technicalIntegrity,
      (params.projectInspection.checks.exportIntegrity.confidence +
        params.projectInspection.checks.blackFrames.confidence +
        params.projectInspection.checks.unintendedFlashes.confidence) /
        3,
      "H.264/yuv420p decode integrity, zero black frames, zero single-frame flashes",
    ),
  };

  const totalNumericScore = Number(
    Object.values(dimensions)
      .reduce((acc, d) => acc + d.earnedPoints, 0)
      .toFixed(2),
  );
  const numericThresholdPassed = totalNumericScore >= rubric.acceptanceThreshold;

  // Separate Epistemic Confidence (never merged into numeric score, never overridable!)
  const rawAvgConf =
    Object.values(dimensions).reduce((acc, d) => acc + d.confidence, 0) / 8;
  const overallEpistemicConfidence = Number(Math.max(0, Math.min(1, rawAvgConf)).toFixed(3));
  const isLowConfidence =
    overallEpistemicConfidence < rubric.lowConfidenceWarningFloor ||
    genreGate.isUnknownClassification;

  // Final Verdict Resolution: Hard Rejections & UNKNOWN Manual Review NEVER overridden by numeric score!
  let finalVerdict: GenreFidelityEvaluation["finalVerdict"];
  if (hardRejections.some((h) => h.action === "HARD_REJECT")) {
    finalVerdict = "HARD_REJECTED";
  } else if (
    hardRejections.some((h) => h.action === "REQUIRE_MANUAL_REVIEW") ||
    genreGate.isUnknownClassification ||
    isLowConfidence
  ) {
    finalVerdict = "MANUAL_REVIEW_REQUIRED";
  } else if (!numericThresholdPassed) {
    finalVerdict = "NEEDS_TARGETED_CORRECTION";
  } else {
    finalVerdict = "APPROVED_FOR_RELEASE";
  }

  const evaluation = genreFidelityEvaluationSchema.parse({
    schemaVersion: "7.0",
    evaluationId: crypto.randomUUID(),
    projectId: params.projectId ?? null,
    renderJobId: params.renderJobId ?? null,
    dnaTemplateId: params.dnaTemplateId ?? null,
    pinnedDnaVersionId: params.pinnedDnaVersionId ?? null,
    benchmarkProfileSlug: profileSlug,
    classifiedOutputPrimaryGenre: classifiedPrimaryGenre,
    classifiedOutputSubgenre: classifiedSubgenre,
    classifiedOutputVisualMedium: classifiedVisualMedium,
    expectedDnaPrimaryGenre: params.expectedDna.primaryGenreSlug,
    rubricConfig: rubric,
    dimensions,
    totalNumericScore,
    acceptanceThreshold: rubric.acceptanceThreshold,
    numericThresholdPassed,
    separateConfidenceReport: {
      overallEpistemicConfidence,
      isLowConfidence,
      confidenceAdvisory: isLowConfidence
        ? `LOW CONFIDENCE / MANUAL REVIEW (${overallEpistemicConfidence} < ${rubric.lowConfidenceWarningFloor} or UNKNOWN genre): Displayed separately from the ${totalNumericScore}/100 quality score; mandatory human director review required.`
        : `HIGH CONFIDENCE (${overallEpistemicConfidence} >= ${rubric.lowConfidenceWarningFloor}): Direct MP4 signal & blind content evidence verified independently from quality score.`,
    },
    antiCloneOriginality: {
      passed: antiClonePassed,
      characterOverlapDetected,
      dialogueOverlapRatio,
      rewardedReferenceAssetCopying: false,
      note: antiClonePassed
        ? "Evaluated purely on abstract production rules; zero reference characters or dialogue copied."
        : "Blocked due to copying reference character names or verbatim transcript n-grams.",
    },
    hardRejections,
    finalVerdict,
    createdAt: new Date().toISOString(),
  });

  await db.insert(qaGenreFidelityEvaluations).values({
    id: evaluation.evaluationId,
    projectId: evaluation.projectId,
    renderJobId: evaluation.renderJobId,
    dnaTemplateId: evaluation.dnaTemplateId,
    pinnedDnaVersionId: evaluation.pinnedDnaVersionId,
    totalNumericScore: evaluation.totalNumericScore,
    acceptanceThreshold: evaluation.acceptanceThreshold,
    overallEpistemicConfidence: evaluation.separateConfidenceReport.overallEpistemicConfidence,
    isLowConfidence: evaluation.separateConfidenceReport.isLowConfidence,
    hardRejectionCount: evaluation.hardRejections.length,
    finalVerdict: evaluation.finalVerdict,
    evaluationPayload: evaluation,
  });

  return evaluation;
}

export async function listGenreFidelityEvaluationsFromDb(
  limit = 20,
): Promise<GenreFidelityEvaluation[]> {
  try {
    const rows = await db
      .select()
      .from(qaGenreFidelityEvaluations)
      .orderBy(desc(qaGenreFidelityEvaluations.createdAt))
      .limit(limit);
    return rows.map((r) => r.evaluationPayload);
  } catch {
    return [];
  }
}
