import crypto from "node:crypto";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { qaTargetedCorrections } from "@/db/schema-qa";
import { regenerateShotJob } from "@/lib/generation/reliability-engine";
import type { ExtendedGenerationProvider } from "@/lib/providers";
import {
  targetedCorrectionPlanSchema,
  type QaResponsibilityLayer,
  type ShotQualityInspection,
  type TargetedCorrectionPlan,
  type TargetedShotDiagnosis,
} from "./schema";

/**
 * SURGICAL SHOT-SCOPED TARGETED CORRECTION ENGINE
 *
 * Enforces:
 * 1. NEVER regenerates the entire project for one defective shot (`fullProjectRegenerated = false`).
 * 2. Maps each shot's failure code (`F-ID-DRIFT`, `F-COLOR-DRIFT`, `F-CAMERA-CONFLICT`, etc.)
 *    to its root 6-layer responsibility diagnosis and a single-variable surgical fix.
 * 3. Regenerates ONLY explicitly authorized affected shots while preserving all approved shots.
 * 4. Enforces `maxAutoRetries` (default 2: "two strikes, then escalate") — escalating repeated
 *    failures to `ESCALATED_MANUAL_REVIEW` rather than burning endless retries.
 */

function mapFailureCodeToDiagnosis(code: string): {
  layer: QaResponsibilityLayer;
  likelyRootCause: string;
  singleVariableChange: string;
  hypothesis: string;
  preferPostFixOnly: boolean;
} {
  switch (code) {
    case "F-ID-DRIFT":
    case "F-STATE-DRIFT":
      return {
        layer: "LAYER_1_ASSET_FACT",
        likelyRootCause: "Character appearance or wardrobe drifted toward end of clip",
        singleVariableChange:
          "Re-anchor firstFrame to sharp composite character turnaround sheet and inject verbatim Master Identity Lock in Preserve: slot",
        hypothesis: "Pinning canonical pixel anchor + verbatim Preserve lock eliminates mid-shot identity drift",
        preferPostFixOnly: false,
      };
    case "F-CAMERA-CONFLICT":
    case "F-UNSCRIPTED-MOVE":
      return {
        layer: "LAYER_2_SHOT_CONTRACT",
        likelyRootCause: "Generated camera/motion exceeded approved Video DNA stillness or optical-flow cap",
        singleVariableChange:
          "Set camera instruction to 'locked-off static tripod, zero zoom/pan' and cap timed beat to single subtle gesture",
        hypothesis: "Explicit tripod lock + single-action beat suppresses unrequested camera drift",
        preferPostFixOnly: false,
      };
    case "F-COLOR-DRIFT":
    case "F-EXPOSURE":
      return {
        layer: "LAYER_3_PROMPT_EXPRESSION",
        likelyRootCause: "Background canvas hex or exposure drifted from locked Video DNA palette",
        singleVariableChange:
          "Pin exact fixedCanvasHex background token in Art Direction header and strip conflicting lighting adjectives",
        hypothesis: "Single explicit hex/exposure anchor restores cross-shot palette uniformity",
        preferPostFixOnly: false,
      };
    case "F-TEXT-GIBBERISH":
    case "F-WATERMARK":
      return {
        layer: "LAYER_4_PROVIDER_CAPABILITY",
        likelyRootCause: "Model rendered garbled background signage or corner watermark artifact",
        singleVariableChange:
          "Switch shot to text-free visual metaphor prompt and composite clean typography in post-production",
        hypothesis: "Eliminating in-model text rendering removes gibberish strokes reliably",
        preferPostFixOnly: false,
      };
    case "F-AUDIO-POLLUTION":
    case "F-AUDIO-MIX":
      return {
        layer: "LAYER_6_POST_PRODUCTION",
        likelyRootCause: "Stray native audio peak or lip-movement conflict with post voiceover",
        singleVariableChange:
          "Strip native clip audio stream in FFmpeg chapter mix and retain clean post-production VO + room-tone stem",
        hypothesis: "Post-production stem isolation resolves audio defect without re-running video model",
        preferPostFixOnly: true,
      };
    default:
      return {
        layer: "LAYER_5_GENERATION_RANDOMNESS",
        likelyRootCause: `Localized stochastic defect (${code})`,
        singleVariableChange: "Shorten clip tail trim by 0.5s or run 1 bounded single-shot regeneration",
        hypothesis: "Tail trim or single clean sample resolves localized stochastic defect",
        preferPostFixOnly: false,
      };
  }
}

export interface PlanTargetedCorrectionParams {
  evaluationId?: string | null;
  shotInspections: ShotQualityInspection[];
  previousAttemptsByShotId?: Record<string, number>;
  maxAutoRetries?: number;
  /** Explicit list of shot IDs authorized by owner/policy for regeneration. Unlisted shots are NOT regenerated! */
  authorizedShotIds?: string[];
  /** Optional map from shotId -> previous generationJobId to execute surgical per-shot regeneration immediately. */
  generationJobIdByShotId?: Record<string, string>;
  providerOverride?: ExtendedGenerationProvider;
}

export async function planAndExecuteTargetedCorrection(
  params: PlanTargetedCorrectionParams,
): Promise<TargetedCorrectionPlan> {
  const maxRetries = params.maxAutoRetries ?? 2;
  const authorizedSet = new Set(params.authorizedShotIds ?? []);
  const prevAttempts = params.previousAttemptsByShotId ?? {};

  const preservedApprovedShotIds: string[] = [];
  const affectedShotIds: string[] = [];
  const regeneratedAuthorizedShotIds: string[] = [];
  const escalatedShotIds: string[] = [];
  const diagnoses: TargetedShotDiagnosis[] = [];

  for (const shot of params.shotInspections) {
    if (shot.passed) {
      preservedApprovedShotIds.push(shot.shotId);
      continue;
    }

    affectedShotIds.push(shot.shotId);
    const failedCodes = Object.values(shot.checks)
      .filter((c) => !c.passed)
      .map((c) => c.failureCode ?? c.checkKey);
    const primaryCode = failedCodes[0] ?? "F-CUT";
    const mapped = mapFailureCodeToDiagnosis(primaryCode);
    const nextAttempt = (prevAttempts[shot.shotId] ?? 0) + 1;

    let action: TargetedShotDiagnosis["action"];
    if (nextAttempt > maxRetries) {
      action = "ESCALATED_MANUAL_REVIEW";
      escalatedShotIds.push(shot.shotId);
    } else if (mapped.preferPostFixOnly) {
      action = "POST_TRIM_OR_CHAPTER_REMUX_ONLY";
    } else if (authorizedSet.has(shot.shotId)) {
      action = "REGENERATE_AUTHORIZED_SHOT_ONLY";
      regeneratedAuthorizedShotIds.push(shot.shotId);
      const prevJobId = params.generationJobIdByShotId?.[shot.shotId];
      if (prevJobId) {
        await regenerateShotJob({
          previousJobId: prevJobId,
          executeImmediately: true,
          providerOverride: params.providerOverride,
        });
      }
    } else {
      action = "AWAITING_SHOT_AUTHORIZATION";
    }

    diagnoses.push({
      shotId: shot.shotId,
      chapterIndex: shot.chapterIndex,
      failureCodes: failedCodes,
      responsibilityLayer: mapped.layer,
      likelyRootCause: mapped.likelyRootCause,
      singleVariableChange: mapped.singleVariableChange,
      hypothesis: mapped.hypothesis,
      retryAttempt: nextAttempt,
      maxAutoRetries: maxRetries,
      action,
    });
  }

  const status: TargetedCorrectionPlan["status"] =
    affectedShotIds.length === 0
      ? "NO_DEFECTS"
      : escalatedShotIds.length > 0
        ? "ESCALATED_TO_HUMAN_DIRECTOR"
        : regeneratedAuthorizedShotIds.length > 0
          ? "EXECUTED_TARGETED_REGEN"
          : "PROPOSED_AWAITING_AUTH";

  const plan = targetedCorrectionPlanSchema.parse({
    schemaVersion: "7.0",
    correctionPlanId: crypto.randomUUID(),
    evaluationId: params.evaluationId ?? null,
    fullProjectRegenerated: false,
    preservedApprovedShotIds,
    affectedShotIds,
    regeneratedAuthorizedShotIds,
    escalatedShotIds,
    diagnoses,
    status,
    createdAt: new Date().toISOString(),
  });

  await db.insert(qaTargetedCorrections).values({
    id: plan.correctionPlanId,
    evaluationId: plan.evaluationId,
    status: plan.status,
    preservedShotCount: plan.preservedApprovedShotIds.length,
    affectedShotCount: plan.affectedShotIds.length,
    escalatedShotCount: plan.escalatedShotIds.length,
    planPayload: plan,
  });

  return plan;
}

export async function listTargetedCorrectionPlansFromDb(
  limit = 20,
): Promise<TargetedCorrectionPlan[]> {
  try {
    const rows = await db
      .select()
      .from(qaTargetedCorrections)
      .orderBy(desc(qaTargetedCorrections.createdAt))
      .limit(limit);
    return rows.map((r) => r.planPayload);
  } catch {
    return [];
  }
}
