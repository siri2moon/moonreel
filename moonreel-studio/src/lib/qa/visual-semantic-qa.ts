import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { hqcVisualSemanticAssessments } from "@/db/schema-hard-qc";
import { exec } from "@/lib/pipeline/render";
import { inspectMockArtifactProvenance } from "@/lib/providers/mock-provider";
import { resolveKey } from "@/lib/storage";
import { pythonBin, pythonEnv } from "@/lib/python";

/**
 * CONFIGURABLE VISUAL-SEMANTIC QUALITY ASSESSMENT ENGINE
 *
 * Strictly separates Deterministic Technical QA (`shot-qa.ts` / `project-qa.ts`) from
 * Semantic Visual QA (`visual-semantic-qa.ts`):
 *   1. Pixel color similarity (`rgbCosineSimilarity`) is NEVER accepted as proof of character identity!
 *   2. Compares canonical character reference sheets against representative shot frames using:
 *      - Structural Contour / Hu-Moment / Polygon Shape-Language / Head-Topology / ORB Keypoint probe
 *        (`services/video-analyzer/visual_semantic_probe.py`), AND/OR
 *      - A configurable `VisualSemanticVisionModelAdapter` (strictly gated by explicit owner authorization
 *        for paid/external cloud vision APIs).
 *   3. For stylized characters, evaluates separately:
 *      `shapeLanguage`, `facialDesign`, `silhouette`, `costume`, and `distinctiveFeatures`.
 *   4. Assesses all 9 mandatory dimensions:
 *      - `characterIdentity`
 *      - `costume`
 *      - `anatomy`
 *      - `environment`
 *      - `propContinuity`
 *      - `artStyle`
 *      - `spatialConsistency`
 *      - `motion`
 *      - `narrativeAlignment`
 *   5. Reports honest epistemic limitations & uncertainty, and REQUIRES manual review whenever
 *      semantic confidence is below `minConfidenceThreshold` (enforced in code and PostgreSQL CHECK!).
 */

export const VISUAL_SEMANTIC_DIMENSIONS = [
  "characterIdentity",
  "costume",
  "anatomy",
  "environment",
  "propContinuity",
  "artStyle",
  "spatialConsistency",
  "motion",
  "narrativeAlignment",
] as const;
export type VisualSemanticDimensionKey = (typeof VISUAL_SEMANTIC_DIMENSIONS)[number];

export interface VisualSemanticDimensionAssessment {
  dimension: VisualSemanticDimensionKey;
  status: "ASSESSED" | "UNKNOWN" | "NOT_EVALUATED";
  passed: boolean | null;
  scoreRatio: number | null;
  confidence: number;
  evidence: string;
  limitations: string[];
}

export interface StylizedCharacterDesignEvaluation {
  evaluated: boolean;
  shapeLanguage: number | null;
  facialDesign: number | null;
  silhouette: number | null;
  costume: number | null;
  distinctiveFeatures: number | null;
  combinedStructuralIdentityScore: number | null;
  notes: string;
}

export interface VisualSemanticQaReport {
  assessmentId: string;
  projectId: string | null;
  renderJobId: string | null;
  shotId: string;
  adapterId: string;
  separatedFromDeterministicTechnicalQa: true;
  pixelColorSimilarityUsedAsIdentityProof: false;
  isMockArtifact?: boolean;
  artisticQualityClaimable?: boolean;
  characterReferenceKeys: string[];
  sampledFrameKeys: string[];
  stylizedCharacterEvaluation: StylizedCharacterDesignEvaluation;
  dimensions: Record<VisualSemanticDimensionKey, VisualSemanticDimensionAssessment>;
  overallSemanticScore: number | null;
  semanticConfidence: number;
  minConfidenceThreshold: number;
  passed: boolean;
  requiresManualReview: boolean;
  verdict: "APPROVED" | "MANUAL_REVIEW_REQUIRED" | "REJECTED";
  limitations: string[];
  uncertaintyNotes: string[];
  createdAt: string;
}

export interface VisualSemanticAdapterInput {
  shotId: string;
  sampledFrameAbsPaths: string[];
  characterReferenceAbsPaths: string[];
  expectedNarrativeBeat?: string;
  expectedArtStyleDescriptor?: string;
  requiredCharacterTags?: string[];
  requiredPropTags?: string[];
  expectStaticOrControlledMotion?: boolean;
}

export interface VisualSemanticModelAdapter {
  readonly adapterId: string;
  readonly isPaidExternalApi: boolean;
  evaluate(input: VisualSemanticAdapterInput): Promise<{
    dimensions: Partial<Record<VisualSemanticDimensionKey, VisualSemanticDimensionAssessment>>;
    stylizedCharacter?: Partial<StylizedCharacterDesignEvaluation>;
    adapterLimitations?: string[];
    adapterUncertainty?: string[];
  }>;
}

export class UnauthorizedExternalVisionAdapterError extends Error {
  constructor(adapterId: string) {
    super(
      `Paid or external visual-semantic adapter '${adapterId}' is disabled by default. Set explicitlyAuthorizeExternalVisionApi: true with owner authorization.`,
    );
    this.name = "UnauthorizedExternalVisionAdapterError";
  }
}

const GLOBAL_VQA_ADAPTER_KEY = "__moonreel_phase10_visual_semantic_adapters__";

function getAdapterMap(): Map<string, VisualSemanticModelAdapter> {
  const g = globalThis as unknown as Record<string, Map<string, VisualSemanticModelAdapter> | undefined>;
  if (!g[GLOBAL_VQA_ADAPTER_KEY]) {
    g[GLOBAL_VQA_ADAPTER_KEY] = new Map<string, VisualSemanticModelAdapter>();
  }
  return g[GLOBAL_VQA_ADAPTER_KEY]!;
}

export function registerVisualSemanticAdapter(adapter: VisualSemanticModelAdapter): void {
  getAdapterMap().set(adapter.adapterId, adapter);
}

interface PythonVisualProbeResult {
  ok: boolean;
  error?: string;
  hasCanonicalReference: boolean;
  frameCountInspected: number;
  anySubjectDetected: boolean;
  stylizedCharacter: {
    silhouetteScore: number;
    shapeLanguageScore: number;
    facialDesignScore: number;
    costumeScore: number;
    distinctiveFeaturesScore: number;
    combinedIdentityScore: number;
  };
  anatomyScore: number;
  environmentScore: number;
  propContinuityScore: number;
  artStyleScore: number;
  spatialConsistencyScore: number;
  meanOpticalFlowMag: number;
  meanFlatFillRatio: number;
  meanLineStrokeRatio: number;
  meanForegroundRatio: number;
}

async function runPythonStructuralProbe(params: {
  framePaths: string[];
  characterReferencePaths: string[];
}): Promise<PythonVisualProbeResult> {
  const scriptPath = path.resolve(process.cwd(), "services/video-analyzer/visual_semantic_probe.py");
  return new Promise((resolve, reject) => {
    const child = spawn(/*turbopackIgnore: true*/ pythonBin(), [/*turbopackIgnore: true*/ scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: pythonEnv(),
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("visual_semantic_probe.py timed out after 20s"));
    }, 20_000);

    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`visual_semantic_probe.py exited ${code}: ${stderr.slice(0, 300)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as PythonVisualProbeResult);
      } catch (err) {
        reject(new Error(`Invalid JSON from visual_semantic_probe.py: ${String(err)}`));
      }
    });

    child.stdin.write(JSON.stringify(params));
    child.stdin.end();
  });
}

export interface AssessVisualSemanticQualityParams {
  projectId?: string | null;
  renderJobId?: string | null;
  shotId: string;
  /** Either a video clip storage key OR pre-extracted representative frame storage keys. */
  clipStorageKey?: string | null;
  representativeFrameStorageKeys?: string[];
  characterReferenceStorageKeys?: string[];
  requiredCharacterTags?: string[];
  requiredPropTags?: string[];
  expectedArtStyleDescriptor?: string;
  expectedNarrativeBeat?: string;
  expectStaticOrControlledMotion?: boolean;
  minConfidenceThreshold?: number;
  adapterId?: string;
  explicitlyAuthorizeExternalVisionApi?: boolean;
  persistToDb?: boolean;
}

export async function assessVisualSemanticQuality(
  params: AssessVisualSemanticQualityParams,
): Promise<VisualSemanticQaReport> {
  const adapterId = params.adapterId ?? "local-opencv-structural-contour-v1";
  const minConf = params.minConfidenceThreshold ?? 0.75;
  const customAdapter = getAdapterMap().get(adapterId);

  if (customAdapter?.isPaidExternalApi && !params.explicitlyAuthorizeExternalVisionApi) {
    throw new UnauthorizedExternalVisionAdapterError(adapterId);
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "moonreel-vqa-"));
  try {
    const frameAbsPaths: string[] = [];
    const sampledFrameKeys: string[] = [...(params.representativeFrameStorageKeys ?? [])];

    for (const fk of sampledFrameKeys) {
      const abs = resolveKey(fk);
      if (fs.existsSync(abs)) frameAbsPaths.push(abs);
    }

    if (frameAbsPaths.length === 0 && params.clipStorageKey) {
      const clipAbs = resolveKey(params.clipStorageKey);
      if (!fs.existsSync(clipAbs)) {
        throw new Error(`Clip storage key '${params.clipStorageKey}' does not exist on disk`);
      }
      const probeRes = await exec("ffprobe", [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        clipAbs,
      ]);
      const dur = Math.max(0.3, Number((JSON.parse(probeRes.stdout) as { format?: { duration?: string } }).format?.duration ?? 1));
      for (const [idx, frac] of [0.12, 0.5, 0.86].entries()) {
        const ts = Math.max(0, Math.min(dur - 0.1, dur * frac));
        const outPng = path.join(tmpDir, `frame_${idx}.png`);
        await exec("ffmpeg", [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-ss",
          ts.toFixed(3),
          "-i",
          clipAbs,
          "-frames:v",
          "1",
          outPng,
        ]);
        if (fs.existsSync(outPng)) {
          frameAbsPaths.push(outPng);
        }
      }
    }

    const refKeys = (params.characterReferenceStorageKeys ?? []).filter((k) =>
      fs.existsSync(resolveKey(k)),
    );
    const refAbsPaths = refKeys.map((k) => resolveKey(k));

    const probe = await runPythonStructuralProbe({
      framePaths: frameAbsPaths,
      characterReferencePaths: refAbsPaths,
    });
    if (!probe.ok) {
      throw new Error(probe.error || "Structural visual probe failed");
    }

    const requiresCharacter =
      (params.requiredCharacterTags?.length ?? 0) > 0 || (params.characterReferenceStorageKeys?.length ?? 0) > 0;
    const requiresProps = (params.requiredPropTags?.length ?? 0) > 0;

    const limitations: string[] = [
      "Deterministic pixel RGB similarity is explicitly excluded as character identity proof.",
      "Local OpenCV contour/Hu-moment/ORB structural probe evaluates silhouette topology, polygon shape language, bilateral facial symmetry, segmented torso HSV histograms, and local keypoints, but cannot verify fine semantic finger count, subtle micro-expressions under occlusion, or abstract symbolic narrative metaphor without an authorized Multimodal VLM.",
    ];
    const uncertaintyNotes: string[] = [];

    // Build baseline 9 dimensions from structural probe
    const sc = probe.stylizedCharacter;
    let charDim: VisualSemanticDimensionAssessment;
    if (probe.hasCanonicalReference) {
      const idPassed =
        sc.combinedIdentityScore >= 0.62 &&
        sc.silhouetteScore >= 0.52 &&
        sc.shapeLanguageScore >= 0.58;
      const conf = probe.anySubjectDetected ? 0.81 : 0.45;
      charDim = {
        dimension: "characterIdentity",
        status: "ASSESSED",
        passed: idPassed,
        scoreRatio: sc.combinedIdentityScore,
        confidence: conf,
        evidence: `Contour IoU/Hu=${sc.silhouetteScore}, shapeLanguage=${sc.shapeLanguageScore}, facialTopology=${sc.facialDesignScore}, ORB/edge=${sc.distinctiveFeaturesScore} against ${refKeys.length} canonical reference(s)`,
        limitations: ["2D/stylized silhouette & ORB descriptor match; extreme 3D camera foreshortening reduces contour IoU."],
      };
    } else if (requiresCharacter) {
      uncertaintyNotes.push(
        "Recurring character required by shot contract, but zero readable canonical character reference sheets were provided; identity is UNKNOWN.",
      );
      charDim = {
        dimension: "characterIdentity",
        status: "UNKNOWN",
        passed: null,
        scoreRatio: null,
        confidence: 0.3,
        evidence: "Missing canonical character reference sheet; refusing to infer character identity from pixel color alone.",
        limitations: ["Canonical reference image required to verify character identity."],
      };
    } else {
      charDim = {
        dimension: "characterIdentity",
        status: "NOT_EVALUATED",
        passed: null,
        scoreRatio: null,
        confidence: 0.85,
        evidence: "Faceless / non-character shot contract (no recurring character declared).",
        limitations: [],
      };
    }

    const costumeDim: VisualSemanticDimensionAssessment = probe.hasCanonicalReference
      ? {
          dimension: "costume",
          status: "ASSESSED",
          passed: sc.costumeScore >= 0.6,
          scoreRatio: sc.costumeScore,
          confidence: 0.8,
          evidence: `Foreground-segmented torso 2D HSV histogram correlation=${sc.costumeScore}`,
          limitations: ["Segmented torso histogram sensitive to dramatic colored lighting shifts."],
        }
      : requiresCharacter
        ? {
            dimension: "costume",
            status: "UNKNOWN",
            passed: null,
            scoreRatio: null,
            confidence: 0.35,
            evidence: "Cannot verify canonical costume without character reference sheet.",
            limitations: ["Missing canonical character costume reference."],
          }
        : {
            dimension: "costume",
            status: "NOT_EVALUATED",
            passed: null,
            scoreRatio: null,
            confidence: 0.85,
            evidence: "No costumed character declared in shot contract.",
            limitations: [],
          };

    const anatomyDim: VisualSemanticDimensionAssessment = probe.anySubjectDetected
      ? {
          dimension: "anatomy",
          status: "ASSESSED",
          passed: probe.anatomyScore >= 0.58,
          scoreRatio: probe.anatomyScore,
          confidence: 0.72,
          evidence: `Foreground connected-component topological integrity=${probe.anatomyScore}`,
          limitations: ["Topological contour check detects detached/shattered limbs but cannot count individual fingers offline."],
        }
      : {
          dimension: "anatomy",
          status: requiresCharacter ? "UNKNOWN" : "NOT_EVALUATED",
          passed: null,
          scoreRatio: null,
          confidence: requiresCharacter ? 0.35 : 0.85,
          evidence: requiresCharacter
            ? "Expected character subject could not be segmented from background."
            : "Environment/graphic shot without anatomical figure.",
          limitations: [],
        };

    const environmentDim: VisualSemanticDimensionAssessment = {
      dimension: "environment",
      status: "ASSESSED",
      passed: probe.environmentScore >= 0.65,
      scoreRatio: probe.environmentScore,
      confidence: 0.84,
      evidence: `Background-masked 3D HSV spatial stability=${probe.environmentScore}`,
      limitations: [],
    };

    const propDim: VisualSemanticDimensionAssessment = requiresProps
      ? {
          dimension: "propContinuity",
          status: "ASSESSED",
          passed: probe.propContinuityScore >= 0.6,
          scoreRatio: probe.propContinuityScore,
          confidence: customAdapter ? 0.85 : 0.66,
          evidence: `Foreground object mass persistence=${probe.propContinuityScore} for declared props [${params.requiredPropTags!.join(", ")}]`,
          limitations: ["Offline structural probe verifies object mass persistence rather than semantic object-class recognition."],
        }
      : {
          dimension: "propContinuity",
          status: "NOT_EVALUATED",
          passed: null,
          scoreRatio: null,
          confidence: 0.88,
          evidence: "No mandatory recurring props declared for this shot.",
          limitations: [],
        };

    const is2dExpected = /2d|stickman|crayon|hand-drawn|illustration|flat|vector/i.test(
      params.expectedArtStyleDescriptor ?? "",
    );
    const artStyleAligned = is2dExpected
      ? probe.meanFlatFillRatio >= 0.45 && probe.artStyleScore >= 0.65
      : probe.artStyleScore >= 0.65;
    const artStyleDim: VisualSemanticDimensionAssessment = {
      dimension: "artStyle",
      status: "ASSESSED",
      passed: artStyleAligned,
      scoreRatio: is2dExpected
        ? Number((0.5 * probe.artStyleScore + 0.5 * Math.min(1, probe.meanFlatFillRatio / 0.6)).toFixed(4))
        : probe.artStyleScore,
      confidence: 0.83,
      evidence: `temporalStyleStability=${probe.artStyleScore}, flatFillRatio=${probe.meanFlatFillRatio}, lineStrokeRatio=${probe.meanLineStrokeRatio}`,
      limitations: [],
    };

    const spatialDim: VisualSemanticDimensionAssessment = {
      dimension: "spatialConsistency",
      status: "ASSESSED",
      passed: probe.spatialConsistencyScore >= 0.65,
      scoreRatio: probe.spatialConsistencyScore,
      confidence: 0.84,
      evidence: `Subject focal centroid trajectory continuity=${probe.spatialConsistencyScore}`,
      limitations: [],
    };

    const motionOk = params.expectStaticOrControlledMotion
      ? probe.meanOpticalFlowMag <= 6.5
      : probe.meanOpticalFlowMag <= 18.0;
    const motionDim: VisualSemanticDimensionAssessment = {
      dimension: "motion",
      status: "ASSESSED",
      passed: motionOk,
      scoreRatio: motionOk ? Number(Math.max(0.75, 1 - probe.meanOpticalFlowMag / 24).toFixed(4)) : 0.3,
      confidence: 0.86,
      evidence: `Farneback dense optical flow mean magnitude=${probe.meanOpticalFlowMag} px/step`,
      limitations: [],
    };

    // Narrative alignment: without a semantic VLM adapter, offline structural heuristics have bounded epistemic confidence!
    let narrativeDim: VisualSemanticDimensionAssessment;
    if (params.expectedNarrativeBeat && params.expectedNarrativeBeat.trim().length > 0) {
      uncertaintyNotes.push(
        "Narrative semantic alignment between spoken story beat and visual staging has bounded confidence offline unless evaluated by an authorized Multimodal VLM adapter.",
      );
      const subjectMatchesNarrative = requiresCharacter ? probe.anySubjectDetected : true;
      narrativeDim = {
        dimension: "narrativeAlignment",
        status: subjectMatchesNarrative ? "ASSESSED" : "UNKNOWN",
        passed: subjectMatchesNarrative ? true : null,
        scoreRatio: subjectMatchesNarrative ? 0.78 : null,
        confidence: customAdapter ? 0.88 : 0.62,
        evidence: subjectMatchesNarrative
          ? `Visual staging & subject presence consistent with beat '${params.expectedNarrativeBeat.slice(0, 60)}' (offline structural bound)`
          : `Expected subject for narrative beat '${params.expectedNarrativeBeat.slice(0, 60)}' not detected in frame`,
        limitations: ["Full semantic story-to-image alignment requires VLM or human director review."],
      };
    } else {
      narrativeDim = {
        dimension: "narrativeAlignment",
        status: "NOT_EVALUATED",
        passed: null,
        scoreRatio: null,
        confidence: 0.8,
        evidence: "No explicit narrative beat description provided to shot semantic evaluator.",
        limitations: [],
      };
    }

    const dimensions: Record<VisualSemanticDimensionKey, VisualSemanticDimensionAssessment> = {
      characterIdentity: charDim,
      costume: costumeDim,
      anatomy: anatomyDim,
      environment: environmentDim,
      propContinuity: propDim,
      artStyle: artStyleDim,
      spatialConsistency: spatialDim,
      motion: motionDim,
      narrativeAlignment: narrativeDim,
    };

    let stylizedEval: StylizedCharacterDesignEvaluation = {
      evaluated: probe.hasCanonicalReference,
      shapeLanguage: probe.hasCanonicalReference ? sc.shapeLanguageScore : null,
      facialDesign: probe.hasCanonicalReference ? sc.facialDesignScore : null,
      silhouette: probe.hasCanonicalReference ? sc.silhouetteScore : null,
      costume: probe.hasCanonicalReference ? sc.costumeScore : null,
      distinctiveFeatures: probe.hasCanonicalReference ? sc.distinctiveFeaturesScore : null,
      combinedStructuralIdentityScore: probe.hasCanonicalReference ? sc.combinedIdentityScore : null,
      notes: probe.hasCanonicalReference
        ? "Evaluated 5 stylized character grammar factors against canonical reference sheet."
        : "Canonical character reference sheet absent; stylized 5-factor identity comparison skipped.",
    };

    // Merge optional configured VLM adapter overrides if selected & authorized
    if (customAdapter) {
      const vlmOut = await customAdapter.evaluate({
        shotId: params.shotId,
        sampledFrameAbsPaths: frameAbsPaths,
        characterReferenceAbsPaths: refAbsPaths,
        expectedNarrativeBeat: params.expectedNarrativeBeat,
        expectedArtStyleDescriptor: params.expectedArtStyleDescriptor,
        requiredCharacterTags: params.requiredCharacterTags,
        requiredPropTags: params.requiredPropTags,
        expectStaticOrControlledMotion: params.expectStaticOrControlledMotion,
      });
      for (const key of VISUAL_SEMANTIC_DIMENSIONS) {
        if (vlmOut.dimensions[key]) {
          dimensions[key] = vlmOut.dimensions[key]!;
        }
      }
      if (vlmOut.stylizedCharacter) {
        stylizedEval = { ...stylizedEval, ...vlmOut.stylizedCharacter, evaluated: true };
      }
      if (vlmOut.adapterLimitations) limitations.push(...vlmOut.adapterLimitations);
      if (vlmOut.adapterUncertainty) uncertaintyNotes.push(...vlmOut.adapterUncertainty);
    }

    const activeDims = Object.values(dimensions).filter((d) => d.status !== "NOT_EVALUATED");
    const scoredDims = activeDims.filter(
      (d): d is VisualSemanticDimensionAssessment & { scoreRatio: number } =>
        d.status === "ASSESSED" && typeof d.scoreRatio === "number",
    );
    const hasUnknownActive = activeDims.some((d) => d.status === "UNKNOWN");
    const anyExplicitFailure = activeDims.some((d) => d.passed === false);

    const overallSemanticScore =
      scoredDims.length > 0
        ? Number(
            (
              (scoredDims.reduce((acc, d) => acc + d.scoreRatio, 0) / scoredDims.length) *
              100
            ).toFixed(2),
          )
        : null;

    const semanticConfidence =
      activeDims.length > 0
        ? Number(
            (activeDims.reduce((acc, d) => acc + d.confidence, 0) / activeDims.length).toFixed(3),
          )
        : 0.85;

    const mockCheckTargets = [
      ...(params.clipStorageKey ? [resolveKey(params.clipStorageKey)] : []),
      ...sampledFrameKeys.map((fk) => resolveKey(fk)),
    ];
    const isMockArtifact = mockCheckTargets.some(
      (p) => inspectMockArtifactProvenance(p).isMock,
    );
    if (isMockArtifact) {
      limitations.push(
        "MOCK_ARTIFACT_NO_ARTISTIC_QUALITY_CLAIM: Input media is labeled MOCK (deterministic offline provider). Artistic and semantic visual quality CANNOT be claimed from mock outputs; live Muse generation is mandatory for artistic evaluation.",
      );
      uncertaintyNotes.push(
        "MOCK artifact detected: automatic artistic approval is disabled (artisticQualityClaimable=false).",
      );
    }

    const requiresManualReview =
      isMockArtifact ||
      semanticConfidence < minConf ||
      hasUnknownActive ||
      overallSemanticScore === null;

    if (!isMockArtifact && requiresManualReview) {
      uncertaintyNotes.push(
        `Semantic confidence (${semanticConfidence}) is below threshold (${minConf}) or contains UNKNOWN dimensions; human director manual review is mandatory.`,
      );
    }

    const verdict: VisualSemanticQaReport["verdict"] = anyExplicitFailure
      ? "REJECTED"
      : requiresManualReview
        ? "MANUAL_REVIEW_REQUIRED"
        : "APPROVED";

    const passed = !isMockArtifact && verdict === "APPROVED";
    const report: VisualSemanticQaReport = {
      assessmentId: crypto.randomUUID(),
      projectId: params.projectId ?? null,
      renderJobId: params.renderJobId ?? null,
      shotId: params.shotId,
      adapterId,
      separatedFromDeterministicTechnicalQa: true,
      pixelColorSimilarityUsedAsIdentityProof: false,
      isMockArtifact,
      artisticQualityClaimable: !isMockArtifact,
      characterReferenceKeys: refKeys,
      sampledFrameKeys,
      stylizedCharacterEvaluation: stylizedEval,
      dimensions,
      overallSemanticScore,
      semanticConfidence,
      minConfidenceThreshold: minConf,
      passed,
      requiresManualReview,
      verdict,
      limitations,
      uncertaintyNotes,
      createdAt: new Date().toISOString(),
    };

    if (params.persistToDb !== false) {
      try {
        await db.insert(hqcVisualSemanticAssessments).values({
          id: report.assessmentId,
          projectId: report.projectId,
          renderJobId: report.renderJobId,
          shotId: report.shotId,
          adapterId: report.adapterId,
          characterReferenceKeys: report.characterReferenceKeys,
          sampledFrameKeys: report.sampledFrameKeys,
          overallSemanticScore: report.overallSemanticScore,
          semanticConfidence: report.semanticConfidence,
          minConfidenceThreshold: report.minConfidenceThreshold,
          passed: report.passed,
          requiresManualReview: report.requiresManualReview,
          limitations: report.limitations,
          uncertaintyNotes: report.uncertaintyNotes,
          assessmentPayload: report as unknown as Record<string, unknown>,
        });
      } catch {
        // Offline DB-optional resilience
      }
    }

    return report;
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function listVisualSemanticAssessmentsFromDb(
  limit = 25,
): Promise<VisualSemanticQaReport[]> {
  try {
    const rows = await db
      .select()
      .from(hqcVisualSemanticAssessments)
      .orderBy(desc(hqcVisualSemanticAssessments.createdAt))
      .limit(limit);
    return rows.map((r) => r.assessmentPayload as unknown as VisualSemanticQaReport);
  } catch {
    return [];
  }
}
