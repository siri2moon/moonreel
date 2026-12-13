import { NextResponse } from "next/server";
import { listUnifiedRenderJobsFromDb } from "@/lib/postproduction/unified-renderer";
import {
  BENCHMARK_CALIBRATION_PROFILES,
  assertNoProductionQaOverrides,
  evaluateCompletedVideoGenreFidelity,
  listGenreFidelityEvaluationsFromDb,
} from "@/lib/qa/genre-fidelity";
import {
  listIndependentOutputValidationsFromDb,
  validateCompletedOutputMp4Independently,
} from "@/lib/qa/independent-output-validator";
import {
  inspectProjectQuality,
  listProjectInspectionsFromDb,
} from "@/lib/qa/project-qa";
import {
  evaluateProductionReleaseReadinessGate,
  listReleaseReadinessGatesFromDb,
} from "@/lib/qa/release-readiness-gate";
import {
  inspectShotQuality,
  listShotInspectionsFromDb,
} from "@/lib/qa/shot-qa";
import {
  listTargetedCorrectionPlansFromDb,
  planAndExecuteTargetedCorrection,
} from "@/lib/qa/targeted-correction";
import {
  assessVisualSemanticQuality,
  listVisualSemanticAssessmentsFromDb,
} from "@/lib/qa/visual-semantic-qa";
import { enforceApiRouteSecurity, redactSecretsFromText } from "@/lib/security";

export async function GET(request: Request) {
  const gate = await enforceApiRouteSecurity(request, {
    permission: "project:read",
    tier: "api",
    targetResource: "/api/qa",
  });
  if (gate.errorResponse) return gate.errorResponse;

  const [
    shotInspections,
    projectInspections,
    evaluations,
    corrections,
    visualSemanticAssessments,
    independentValidations,
    releaseGates,
  ] = await Promise.all([
    listShotInspectionsFromDb(25),
    listProjectInspectionsFromDb(20),
    listGenreFidelityEvaluationsFromDb(20),
    listTargetedCorrectionPlansFromDb(20),
    listVisualSemanticAssessmentsFromDb(20),
    listIndependentOutputValidationsFromDb(20),
    listReleaseReadinessGatesFromDb(20),
  ]);

  return NextResponse.json({
    ok: true,
    benchmarks: BENCHMARK_CALIBRATION_PROFILES,
    shotInspections,
    projectInspections,
    evaluations,
    corrections,
    visualSemanticAssessments,
    independentValidations,
    releaseGates,
  });
}

export async function POST(request: Request) {
  const gate = await enforceApiRouteSecurity(request, {
    permission: "qa:evaluate",
    tier: "api",
    targetResource: "/api/qa",
  });
  if (gate.errorResponse) return gate.errorResponse;

  try {
    const body = (await request.json()) as Record<string, unknown>;
    // Block ANY attempt by callers to override observed classification,
    // epistemic confidence, or closed-loop MP4 analysis through test-only parameters!
    assertNoProductionQaOverrides(body);

    const action = String(body.action ?? "");

    if (action === "run_full_qa_evaluation") {
      const renders = await listUnifiedRenderJobsFromDb(10);
      const targetRender = renders.find((r) => r.id === body.renderJobId) ?? renders[0];
      if (!targetRender || !targetRender.outputVideoKey) {
        return NextResponse.json(
          {
            ok: false,
            error: "Execute at least one Unified Render in Post-Production Studio before running QA.",
          },
          { status: 400 },
        );
      }

      const spec = targetRender.specPayload;
      const chapters = targetRender.chaptersPayload;
      const shotInspections = [];

      for (let i = 0; i < chapters.length; i++) {
        const ch = chapters[i]!;
        const shotInspection = await inspectShotQuality({
          shotId: `chapter_shot_${ch.chapterIndex}`,
          chapterIndex: ch.chapterIndex,
          clipStorageKey: ch.storageKey,
          expectedAspectRatio: spec.aspectRatio,
          dnaProhibitsPanZoom: spec.dnaProhibitsPanZoom,
        });
        shotInspections.push(shotInspection);
      }

      const expectedDurationSec =
        targetRender.resourceReport?.expectedDurationSec ??
        chapters.reduce((acc, c) => acc + c.expectedDurationSec, 0);

      const projectInspection = await inspectProjectQuality({
        renderJobId: targetRender.id,
        videoStorageKey: targetRender.outputVideoKey,
        srtStorageKey: targetRender.outputSrtKey,
        expectedDurationSec,
        expectedShotIds: shotInspections.map((s) => s.shotId),
        shotInspections,
        allowStaticVisuals: true,
      });

      const independentValidation = await validateCompletedOutputMp4Independently({
        projectId: spec.projectId ?? null,
        renderJobId: targetRender.id,
        completedVideoStorageKey: targetRender.outputVideoKey,
        srtStorageKey: targetRender.outputSrtKey,
        approvedTimelineDurationSec: expectedDurationSec,
        approvedTimelineScenes: spec.visualTimeline.map((v, idx) => ({
          sceneIndex: idx + 1,
          shotId: v.itemId,
          startSec: v.timelineStartSec,
          endSec: v.timelineEndSec,
          expectedNarrationLine: v.captionText,
        })),
      });

      const evaluation = await evaluateCompletedVideoGenreFidelity({
        projectId: spec.projectId ?? null,
        renderJobId: targetRender.id,
        pinnedDnaVersionId: targetRender.dnaVersionId ?? undefined,
        benchmarkProfileSlug: String(body.benchmarkProfileSlug || "universal-default-90"),
        rubricOverrides:
          body.acceptanceThreshold !== undefined
            ? { acceptanceThreshold: Number(body.acceptanceThreshold) }
            : undefined,
        completedVideoTitle: targetRender.title,
        completedVideoStorageKey: targetRender.outputVideoKey,
        expectedDna: {
          primaryGenreSlug: String(body.expectedGenreSlug || "mystery"),
          dnaProhibitsPanZoom: spec.dnaProhibitsPanZoom,
        },
        shotInspections,
        projectInspection,
        productionAudit: {
          outputScriptText: spec.visualTimeline.map((v) => v.captionText).join("\n"),
        },
      });

      const correctionPlan = await planAndExecuteTargetedCorrection({
        evaluationId: evaluation.evaluationId,
        shotInspections,
      });

      return NextResponse.json({
        ok: true,
        shotInspections,
        projectInspection,
        independentValidation,
        evaluation,
        correctionPlan,
      });
    }

    if (action === "assess_visual_semantic") {
      const report = await assessVisualSemanticQuality({
        projectId: typeof body.projectId === "string" ? body.projectId : null,
        renderJobId: typeof body.renderJobId === "string" ? body.renderJobId : null,
        shotId: String(body.shotId || "shot_01"),
        clipStorageKey: typeof body.clipStorageKey === "string" ? body.clipStorageKey : null,
        representativeFrameStorageKeys: Array.isArray(body.representativeFrameStorageKeys)
          ? body.representativeFrameStorageKeys.map(String)
          : undefined,
        characterReferenceStorageKeys: Array.isArray(body.characterReferenceStorageKeys)
          ? body.characterReferenceStorageKeys.map(String)
          : undefined,
        requiredCharacterTags: Array.isArray(body.requiredCharacterTags)
          ? body.requiredCharacterTags.map(String)
          : undefined,
        requiredPropTags: Array.isArray(body.requiredPropTags)
          ? body.requiredPropTags.map(String)
          : undefined,
        expectedArtStyleDescriptor:
          typeof body.expectedArtStyleDescriptor === "string"
            ? body.expectedArtStyleDescriptor
            : undefined,
        expectedNarrativeBeat:
          typeof body.expectedNarrativeBeat === "string" ? body.expectedNarrativeBeat : undefined,
        minConfidenceThreshold:
          typeof body.minConfidenceThreshold === "number" ? body.minConfidenceThreshold : undefined,
        explicitlyAuthorizeExternalVisionApi:
          gate.principal.role === "OWNER" && body.explicitlyAuthorizeExternalVisionApi === true,
      });
      return NextResponse.json({ ok: true, report });
    }

    if (action === "evaluate_release_readiness") {
      const ownerGate = await enforceApiRouteSecurity(request, {
        permission: "release:approve",
        tier: "api",
        targetResource: "/api/qa:release_readiness",
      });
      if (ownerGate.errorResponse) return ownerGate.errorResponse;

      const projectId = String(body.projectId || "");
      const finalVideoStorageKey =
        typeof body.finalVideoStorageKey === "string" ? body.finalVideoStorageKey : null;
      if (!projectId) {
        return NextResponse.json({ ok: false, error: "projectId is required" }, { status: 400 });
      }

      const [shots, projs, evals, indeps, vqas] = await Promise.all([
        listShotInspectionsFromDb(25),
        listProjectInspectionsFromDb(10),
        listGenreFidelityEvaluationsFromDb(10),
        listIndependentOutputValidationsFromDb(10),
        listVisualSemanticAssessmentsFromDb(10),
      ]);
      const gf = evals.find((e) => e.projectId === projectId) ?? null;
      const indep =
        indeps.find((v) => v.projectId === projectId || v.videoStorageKey === finalVideoStorageKey) ??
        null;
      const projInsp =
        projs.find((p) => p.videoStorageKey === finalVideoStorageKey) ?? projs[0] ?? null;
      const relReport = await evaluateProductionReleaseReadinessGate({
        projectId,
        lifecycleId: typeof body.lifecycleId === "string" ? body.lifecycleId : null,
        renderJobId: typeof body.renderJobId === "string" ? body.renderJobId : null,
        finalVideoStorageKey,
        independentValidation: indep,
        shotInspections: shots,
        projectInspection: projInsp,
        visualSemanticReports: vqas.filter((v) => v.projectId === projectId),
        genreFidelityEvaluation: gf,
        outputScriptText: String(body.outputScriptText ?? ""),
      });
      return NextResponse.json({ ok: true, releaseReadiness: relReport });
    }

    return NextResponse.json({ ok: false, error: `Unknown QA action '${action}'` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: redactSecretsFromText(err instanceof Error ? err.message : String(err)) },
      { status: 400 },
    );
  }
}
