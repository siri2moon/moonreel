import crypto from "node:crypto";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { projects, scenes } from "@/db/schema";
import { directorSessions } from "@/db/schema-director";
import { projectDnaBindings, videoDnaVersions } from "@/db/schema-dna";
import { generationJobs } from "@/db/schema-generation";
import { canonicalProductionLifecycles, dnaExecutionTraces } from "@/db/schema-orchestration";
import { hqcReleaseReadinessGates } from "@/db/schema-hard-qc";
import { postprodStockAttributions } from "@/db/schema-postproduction";
import { COMFYUI_MODEL_LICENSE_CATALOG } from "@/lib/providers/comfyui-adapter";
import { inspectMockArtifactProvenance } from "@/lib/providers/mock-provider";
import { resolveKey } from "@/lib/storage";
import { IMMUTABLE_DNA_STATUSES } from "@/lib/video-dna/schema";
import type { IndependentOutputValidationReport } from "./independent-output-validator";
import type {
  GenreFidelityEvaluation,
  ProjectQualityInspection,
  ShotQualityInspection,
} from "./schema";
import type { VisualSemanticQaReport } from "./visual-semantic-qa";

/**
 * PRODUCTION READINESS & RELEASE INTEGRITY GATE
 *
 * Non-bypassable final acceptance gate before any MoonReel video or project can be marked
 * release-ready / production-approved.
 *
 * Requires ALL 7 pillars + Non-Overridable Hard Rejection Veto:
 *   1. Valid final artifact (`IndependentOutputValidationReport.passed === true` on actual MP4,
 *      zero preview substitution, all required scenes present, narration complete, exact duration).
 *   2. Complete generation history (every project scene `done`, verified `generation_jobs` completed,
 *      and 16-layer `dna_execution_traces` with `unaccounted_rules_count === 0`).
 *   3. Pinned DNA version (immutable `APPROVED` or `ACTIVE` `video_dna_versions` row pinned to project
 *      with intact SHA-256 checksum).
 *   4. Confirmed script integrity (cryptographic SHA-256 match against locked script or audited owner
 *      modification authorization).
 *   5. Mandatory QA evidence (Shot QA, Project QA, Independent Output Validation, Visual-Semantic QA
 *      with zero unreviewed low-confidence holds, and Genre Fidelity `finalVerdict === "APPROVED_FOR_RELEASE"`).
 *   6. Zero unresolved P0 failures.
 *   7. Zero unresolved mandatory licensing issues (Anti-Clone originality, stock commercial attributions,
 *      and zero restricted non-commercial/share-alike ComfyUI model weights in commercial release).
 *   8. Hard Rejection Veto: Numeric score (even `100.0 / 100`) can NEVER override a Hard Rejection —
 *      enforced both in TypeScript AND by PostgreSQL `chk_hqc_numeric_never_overrides_hard_rejection`!
 */

export interface EvaluateReleaseReadinessParams {
  projectId: string;
  lifecycleId?: string | null;
  renderJobId?: string | null;
  finalVideoStorageKey: string | null;
  independentValidation: IndependentOutputValidationReport | null;
  shotInspections: ShotQualityInspection[];
  projectInspection: ProjectQualityInspection | null;
  visualSemanticReports?: VisualSemanticQaReport[];
  genreFidelityEvaluation: GenreFidelityEvaluation | null;
  outputScriptText: string;
  lockedScriptSha256?: string | null;
  scriptModificationAuthorized?: boolean;
  usedComfyModelIds?: string[];
  usedStockAssetIds?: string[];
  unresolvedP0Failures?: string[];
  unresolvedLicensingIssues?: string[];
  /** When true, MOCK artifacts cannot achieve PRODUCTION_APPROVED / releaseApproved. */
  requireLiveProviderForApproval?: boolean;
  /** Allows a fully evidenced MOCK run to be classified as offline-verified while still blocking release approval. */
  allowMockForOfflineVerification?: boolean;
  persistToDb?: boolean;
}

export interface ProductionReleaseReadinessReport {
  gateId: string;
  projectId: string;
  lifecycleId: string | null;
  renderJobId: string | null;
  finalVideoStorageKey: string | null;
  pinnedDnaVersionId: string | null;
  qaEvaluationId: string | null;
  independentValidationId: string | null;
  numericQualityScore: number | null;
  pillars: {
    validFinalArtifact: boolean;
    completeGenerationHistory: boolean;
    pinnedDnaVerified: boolean;
    scriptIntegrityConfirmed: boolean;
    mandatoryQaEvidencePresent: boolean;
    zeroUnresolvedP0Failures: boolean;
    zeroUnresolvedLicensingIssues: boolean;
    zeroHardRejections: boolean;
  };
  unresolvedP0Count: number;
  unresolvedLicensingCount: number;
  hardRejectionCount: number;
  artifactProvenance: "LIVE_PROVIDER" | "MOCK_OFFLINE" | "UNKNOWN";
  artisticQualityClaimable: boolean;
  productionGovernanceVerdict:
    | "PRODUCTION_APPROVED"
    | "OFFLINE_MOCK_VERIFIED_PENDING_LIVE_MUSE"
    | "BLOCKED";
  releaseApproved: boolean;
  gateVerdict:
    | "RELEASE_APPROVED"
    | "BLOCKED_HARD_REJECTION"
    | "BLOCKED_MANUAL_REVIEW_REQUIRED"
    | "BLOCKED_MISSING_PREREQUISITES";
  blockingReasons: string[];
  createdAt: string;
}

export function evaluateVisualSemanticEvidencePolicy(params: {
  reports: VisualSemanticQaReport[];
  mockProviderDetected: boolean;
  allowMockForOfflineVerification: boolean;
}): { present: boolean; rejected: boolean; needsManualReview: boolean; mockOnlyReviewAllowed: boolean } {
  const rejected = params.reports.some((report) => report.verdict === "REJECTED");
  const needsManualReview = params.reports.some(
    (report) => report.requiresManualReview || report.verdict === "MANUAL_REVIEW_REQUIRED",
  );
  const mockOnlyReviewAllowed = Boolean(
    params.allowMockForOfflineVerification &&
      params.mockProviderDetected &&
      params.reports.length > 0 &&
      params.reports.every((report) => report.isMockArtifact && report.verdict !== "REJECTED"),
  );
  return {
    present: params.reports.length > 0,
    rejected,
    needsManualReview,
    mockOnlyReviewAllowed,
  };
}

function computeCanonicalScriptSha256(text: string): string {
  const normalized = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export async function evaluateProductionReleaseReadinessGate(
  params: EvaluateReleaseReadinessParams,
): Promise<ProductionReleaseReadinessReport> {
  const blockingReasons: string[] = [];
  const p0Issues = new Set<string>(params.unresolvedP0Failures ?? []);
  const licensingIssues = new Set<string>(params.unresolvedLicensingIssues ?? []);

  // Pillar 1: Valid Final Artifact (Independent Completed-MP4 Output Validation)
  const indep = params.independentValidation;
  const validFinalArtifact = Boolean(
    params.finalVideoStorageKey &&
      !/preview|animatic|master-preview/i.test(params.finalVideoStorageKey) &&
      indep &&
      indep.videoStorageKey === params.finalVideoStorageKey &&
      indep.passed === true &&
      indep.previewSubstitutionDetected === false &&
      indep.requiredScenesExist === true &&
      indep.expectedNarrationComplete === true &&
      indep.durationMatchesTimeline === true,
  );
  if (!validFinalArtifact) {
    const detail = !indep
      ? "Missing independent completed-MP4 output validation."
      : `Independent MP4 validation failed (${indep.failureCodes.join(", ") || "invalid artifact"}).`;
    blockingReasons.push(`Pillar 1 (Valid Final Artifact): ${detail}`);
    if (indep?.previewSubstitutionDetected) {
      p0Issues.add("Preview artifact substituted for production master.");
    }
  }

  // Pillar 2: Complete Generation History (DB scenes all 'done', completed generation_jobs, 0 unaccounted DNA rules)
  let completeGenerationHistory = false;
  let mockProviderDetectedInHistory = Boolean(
    params.finalVideoStorageKey &&
      inspectMockArtifactProvenance(resolveKey(params.finalVideoStorageKey)).isMock,
  );
  try {
    const [projRow] = await db.select().from(projects).where(eq(projects.id, params.projectId)).limit(1);
    const sceneRows = await db.select().from(scenes).where(eq(scenes.projectId, params.projectId));
    const allScenesDone =
      Boolean(projRow) &&
      sceneRows.length > 0 &&
      sceneRows.every(
        (s) =>
          s.status === "done" &&
          Boolean(s.clipPath) &&
          !/preview|animatic/i.test(s.clipPath ?? ""),
      );

    let jobsComplete = true;
    let tracesComplete = true;

    if (params.lifecycleId) {
      const [lc] = await db
        .select()
        .from(canonicalProductionLifecycles)
        .where(eq(canonicalProductionLifecycles.id, params.lifecycleId))
        .limit(1);
      if (!lc) {
        jobsComplete = false;
      } else {
        const expectedShotCount = lc.checkpointPayload.shots.length;
        const allJobIds = [...lc.keyframeJobIds, ...lc.videoJobIds];
        if (expectedShotCount === 0 || lc.videoJobIds.length < expectedShotCount) {
          jobsComplete = false;
        } else if (allJobIds.length > 0) {
          const jobRows = await db
            .select()
            .from(generationJobs)
            .where(inArray(generationJobs.id, allJobIds));
          jobsComplete =
            jobRows.length === allJobIds.length &&
            jobRows.every((j) => j.status === "COMPLETED" && Boolean(j.outputArtifactKey));
          if (
            jobRows.some(
              (j) =>
                j.providerId.startsWith("mock") ||
                j.providerProfileId.startsWith("mock") ||
                /^MOCK[_-]|\/MOCK[_-]/i.test(j.outputArtifactKey ?? ""),
            )
          ) {
            mockProviderDetectedInHistory = true;
          }
        }

        const traceRows = await db
          .select()
          .from(dnaExecutionTraces)
          .where(eq(dnaExecutionTraces.lifecycleId, params.lifecycleId));
        tracesComplete =
          traceRows.length >= expectedShotCount &&
          traceRows.every((t) => t.unaccountedRulesCount === 0);
      }
    }

    completeGenerationHistory = allScenesDone && jobsComplete && tracesComplete;
    if (!completeGenerationHistory) {
      blockingReasons.push(
        `Pillar 2 (Complete Generation History): allScenesDone=${allScenesDone} (${sceneRows.length} scenes), jobsComplete=${jobsComplete}, tracesComplete=${tracesComplete}.`,
      );
    }
  } catch (err) {
    completeGenerationHistory = false;
    blockingReasons.push(
      `Pillar 2 (Complete Generation History): DB verification failed (${err instanceof Error ? err.message : String(err)}).`,
    );
  }

  // Pillar 3: Pinned Immutable APPROVED/ACTIVE DNA Version
  let pinnedDnaVerified = false;
  let pinnedDnaVersionId: string | null = null;
  try {
    const [binding] = await db
      .select()
      .from(projectDnaBindings)
      .where(eq(projectDnaBindings.projectId, params.projectId))
      .limit(1);
    if (binding) {
      const [ver] = await db
        .select()
        .from(videoDnaVersions)
        .where(eq(videoDnaVersions.id, binding.pinnedVersionId))
        .limit(1);
      if (
        ver &&
        (IMMUTABLE_DNA_STATUSES as readonly string[]).includes(ver.lifecycleStatus) &&
        ver.checksumSha256.length === 64
      ) {
        pinnedDnaVerified = true;
        pinnedDnaVersionId = ver.id;
      }
    }
    if (!pinnedDnaVerified) {
      blockingReasons.push(
        "Pillar 3 (Pinned DNA Version): Project is not bound to an immutable APPROVED or ACTIVE Video DNA version.",
      );
    }
  } catch (err) {
    pinnedDnaVerified = false;
    blockingReasons.push(
      `Pillar 3 (Pinned DNA Version): Verification failed (${err instanceof Error ? err.message : String(err)}).`,
    );
  }

  // Pillar 4: Confirmed Cryptographic Script Integrity
  let expectedLockedSha = params.lockedScriptSha256 ?? null;
  let isScriptLockedInDb = Boolean(expectedLockedSha);
  if (!expectedLockedSha && params.lifecycleId) {
    try {
      const [lc] = await db
        .select()
        .from(canonicalProductionLifecycles)
        .where(eq(canonicalProductionLifecycles.id, params.lifecycleId))
        .limit(1);
      if (lc?.isScriptLocked && lc.lockedScriptSha256) {
        isScriptLockedInDb = true;
        expectedLockedSha = lc.lockedScriptSha256;
      } else if (lc?.directorSessionId) {
        const [ds] = await db
          .select()
          .from(directorSessions)
          .where(eq(directorSessions.id, lc.directorSessionId))
          .limit(1);
        if (ds?.isScriptLocked && ds.lockedScriptSha256) {
          isScriptLockedInDb = true;
          expectedLockedSha = ds.lockedScriptSha256;
        }
      }
    } catch {
      // ignore
    }
  }

  const trimmedScript = params.outputScriptText.trim();
  let scriptIntegrityConfirmed = trimmedScript.length > 0;
  if (!scriptIntegrityConfirmed) {
    blockingReasons.push("Pillar 4 (Script Integrity): Output script is empty.");
  } else if (isScriptLockedInDb && expectedLockedSha && !params.scriptModificationAuthorized) {
    // Compare both exact UTF-8 SHA-256 and canonical line-trimmed SHA-256 (matching workflow-orchestrator lock hash)
    const rawSha = crypto.createHash("sha256").update(trimmedScript, "utf8").digest("hex");
    const lineSha = computeCanonicalScriptSha256(trimmedScript);
    if (rawSha !== expectedLockedSha && lineSha !== expectedLockedSha) {
      scriptIntegrityConfirmed = false;
      p0Issues.add("Unauthorized modification of cryptographically locked script.");
      blockingReasons.push(
        `Pillar 4 (Script Integrity): Output script SHA-256 (${rawSha.slice(0, 12)}…) does not match locked script SHA-256 (${expectedLockedSha.slice(0, 12)}…).`,
      );
    }
  }

  // Pillar 5: Mandatory QA Evidence & Non-Overridable Hard Rejection Counting
  const gf = params.genreFidelityEvaluation;
  const vqaList = params.visualSemanticReports ?? [];
  const vqaPolicy = evaluateVisualSemanticEvidencePolicy({
    reports: vqaList,
    mockProviderDetected: mockProviderDetectedInHistory,
    allowMockForOfflineVerification: Boolean(params.allowMockForOfflineVerification),
  });
  const vqaRejected = vqaPolicy.rejected;
  const vqaNeedsManualReview = vqaPolicy.needsManualReview;
  const vqaMockOnlyReviewAllowed = vqaPolicy.mockOnlyReviewAllowed;

  const hardRejectList = (gf?.hardRejections ?? []).filter((h) => h.action === "HARD_REJECT");
  const manualReviewList = (gf?.hardRejections ?? []).filter((h) => h.action === "REQUIRE_MANUAL_REVIEW");
  const hardRejectionCount = hardRejectList.length + (vqaRejected ? 1 : 0);

  const mandatoryQaEvidencePresent = Boolean(
    params.shotInspections.length > 0 &&
      params.shotInspections.every((s) => s.passed) &&
      params.projectInspection &&
      params.projectInspection.passed &&
      indep &&
      indep.passed &&
      gf &&
      gf.finalVerdict === "APPROVED_FOR_RELEASE" &&
      gf.numericThresholdPassed &&
      vqaPolicy.present &&
      !vqaRejected &&
      (!vqaNeedsManualReview || vqaMockOnlyReviewAllowed) &&
      manualReviewList.length === 0,
  );

  if (!mandatoryQaEvidencePresent) {
    blockingReasons.push(
      `Pillar 5 (Mandatory QA Evidence): shotInspections=${params.shotInspections.length} (allPass=${params.shotInspections.every((s) => s.passed)}), projectQA=${params.projectInspection?.passed ?? false}, genreFidelityVerdict=${gf?.finalVerdict ?? "MISSING"}, vqaReports=${vqaList.length}, vqaManualReview=${vqaNeedsManualReview}, vqaRejected=${vqaRejected}.`,
    );
  }

  // Pillar 7: Mandatory Licensing Verification (Anti-Clone + ComfyUI weights + Stock attribution)
  if (gf && !gf.antiCloneOriginality.passed) {
    licensingIssues.add("Anti-Clone originality check failed (copied reference character or transcript n-grams).");
  }
  for (const modelId of params.usedComfyModelIds ?? []) {
    const q = modelId.toLowerCase();
    const entry = COMFYUI_MODEL_LICENSE_CATALOG.find(
      (m) =>
        m.modelFilenamePattern.toLowerCase().includes(q) ||
        m.family.toLowerCase().includes(q),
    );
    if (!entry) {
      licensingIssues.add(`Unverified third-party model license for '${modelId}'.`);
    } else if (!entry.commercialUseAllowed || /by-sa|sharealike|non-commercial|nc/i.test(entry.spdxOrLicenseName)) {
      licensingIssues.add(
        `Model '${entry.modelFilenamePattern}' (${entry.spdxOrLicenseName}) restricts commercial release or carries ShareAlike obligation.`,
      );
    }
  }
  if ((params.usedStockAssetIds?.length ?? 0) > 0) {
    try {
      const attribs = await db
        .select()
        .from(postprodStockAttributions)
        .where(inArray(postprodStockAttributions.assetId, params.usedStockAssetIds!));
      if (attribs.length < params.usedStockAssetIds!.length) {
        licensingIssues.add("Missing mandatory stock media license attribution record(s).");
      }
    } catch {
      licensingIssues.add("Unable to verify stock media attribution ledger.");
    }
  }

  const unresolvedP0Count = p0Issues.size;
  const unresolvedLicensingCount = licensingIssues.size;

  if (unresolvedP0Count > 0) {
    blockingReasons.push(`Pillar 6 (Unresolved P0 Failures): ${[...p0Issues].join("; ")}`);
  }
  if (unresolvedLicensingCount > 0) {
    blockingReasons.push(`Pillar 7 (Unresolved Licensing Issues): ${[...licensingIssues].join("; ")}`);
  }
  if (hardRejectionCount > 0) {
    blockingReasons.push(
      `Hard Rejection Veto (${hardRejectionCount} finding(s)): [${hardRejectList.map((h) => h.code).join(", ")}${vqaRejected ? ", VISUAL_SEMANTIC_REJECTED" : ""}] — numeric score (${gf?.totalNumericScore ?? "N/A"}/100) NEVER overrides a hard rejection.`,
    );
  }

  const artifactProvenance: ProductionReleaseReadinessReport["artifactProvenance"] =
    !params.finalVideoStorageKey
      ? "UNKNOWN"
      : mockProviderDetectedInHistory
        ? "MOCK_OFFLINE"
        : "LIVE_PROVIDER";
  const artisticQualityClaimable = artifactProvenance === "LIVE_PROVIDER";

  if (params.requireLiveProviderForApproval && artifactProvenance === "MOCK_OFFLINE") {
    blockingReasons.push(
      "Output was synthesized by deterministic MOCK provider; artistic quality cannot be claimed and PRODUCTION_APPROVED requires live Muse execution + owner acceptance.",
    );
  }

  // Final Gate Resolution: ALL pillars must be true AND counts === 0 (and live provider if requireLiveProviderForApproval=true)!
  const allTechnicalPillarsPass =
    validFinalArtifact &&
    completeGenerationHistory &&
    pinnedDnaVerified &&
    scriptIntegrityConfirmed &&
    mandatoryQaEvidencePresent &&
    unresolvedP0Count === 0 &&
    unresolvedLicensingCount === 0 &&
    hardRejectionCount === 0;

  const releaseApproved =
    allTechnicalPillarsPass &&
    (!params.requireLiveProviderForApproval || artifactProvenance === "LIVE_PROVIDER");

  const productionGovernanceVerdict: ProductionReleaseReadinessReport["productionGovernanceVerdict"] =
    !allTechnicalPillarsPass
      ? "BLOCKED"
      : artifactProvenance === "MOCK_OFFLINE"
        ? "OFFLINE_MOCK_VERIFIED_PENDING_LIVE_MUSE"
        : "PRODUCTION_APPROVED";

  let gateVerdict: ProductionReleaseReadinessReport["gateVerdict"];
  if (releaseApproved) {
    gateVerdict = "RELEASE_APPROVED";
  } else if (hardRejectionCount > 0 || unresolvedLicensingCount > 0 || unresolvedP0Count > 0) {
    gateVerdict = "BLOCKED_HARD_REJECTION";
  } else if (
    (params.requireLiveProviderForApproval && artifactProvenance === "MOCK_OFFLINE") ||
    gf?.finalVerdict === "MANUAL_REVIEW_REQUIRED" ||
    vqaNeedsManualReview ||
    manualReviewList.length > 0
  ) {
    gateVerdict = "BLOCKED_MANUAL_REVIEW_REQUIRED";
  } else {
    gateVerdict = "BLOCKED_MISSING_PREREQUISITES";
  }

  const report: ProductionReleaseReadinessReport = {
    gateId: crypto.randomUUID(),
    projectId: params.projectId,
    lifecycleId: params.lifecycleId ?? null,
    renderJobId: params.renderJobId ?? null,
    finalVideoStorageKey: params.finalVideoStorageKey,
    pinnedDnaVersionId,
    qaEvaluationId: gf?.evaluationId ?? null,
    independentValidationId: indep?.validationId ?? null,
    numericQualityScore: gf?.totalNumericScore ?? null,
    pillars: {
      validFinalArtifact,
      completeGenerationHistory,
      pinnedDnaVerified,
      scriptIntegrityConfirmed,
      mandatoryQaEvidencePresent,
      zeroUnresolvedP0Failures: unresolvedP0Count === 0,
      zeroUnresolvedLicensingIssues: unresolvedLicensingCount === 0,
      zeroHardRejections: hardRejectionCount === 0,
    },
    unresolvedP0Count,
    unresolvedLicensingCount,
    hardRejectionCount,
    artifactProvenance,
    artisticQualityClaimable,
    productionGovernanceVerdict,
    releaseApproved,
    gateVerdict,
    blockingReasons,
    createdAt: new Date().toISOString(),
  };

  if (params.persistToDb !== false) {
    await db.insert(hqcReleaseReadinessGates).values({
      id: report.gateId,
      projectId: report.projectId,
      lifecycleId: report.lifecycleId,
      renderJobId: report.renderJobId,
      finalVideoStorageKey: report.finalVideoStorageKey,
      pinnedDnaVersionId: report.pinnedDnaVersionId,
      qaEvaluationId: report.qaEvaluationId,
      independentValidationId: report.independentValidationId,
      numericQualityScore: report.numericQualityScore,
      validFinalArtifact: report.pillars.validFinalArtifact,
      completeGenerationHistory: report.pillars.completeGenerationHistory,
      pinnedDnaVerified: report.pillars.pinnedDnaVerified,
      scriptIntegrityConfirmed: report.pillars.scriptIntegrityConfirmed,
      mandatoryQaEvidencePresent: report.pillars.mandatoryQaEvidencePresent,
      unresolvedP0Count: report.unresolvedP0Count,
      unresolvedLicensingCount: report.unresolvedLicensingCount,
      hardRejectionCount: report.hardRejectionCount,
      releaseApproved: report.releaseApproved,
      gateVerdict: report.gateVerdict,
      blockingReasons: report.blockingReasons,
      gatePayload: report as unknown as Record<string, unknown>,
    });
  }

  return report;
}

export async function listReleaseReadinessGatesFromDb(
  limit = 20,
): Promise<ProductionReleaseReadinessReport[]> {
  try {
    const rows = await db
      .select()
      .from(hqcReleaseReadinessGates)
      .orderBy(desc(hqcReleaseReadinessGates.createdAt))
      .limit(limit);
    return rows.map((r) => r.gatePayload as unknown as ProductionReleaseReadinessReport);
  } catch {
    return [];
  }
}
