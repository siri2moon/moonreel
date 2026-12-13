import { enforceApiRouteSecurity, redactSecretsFromText } from "@/lib/security";
import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { canonicalProductionLifecycles, dnaExecutionTraces } from "@/db/schema-orchestration";
import {
  approveAndEnqueueCanonicalLifecycle,
  cancelCanonicalLifecycle,
  getCanonicalLifecycleById,
  recoverOutstandingProductionJobs,
  startCanonicalProductionLifecycle,
} from "@/lib/orchestration/canonical-pipeline";

export async function GET(request: Request) {
  const gate = await enforceApiRouteSecurity(request, { permission: "project:read", tier: "api", targetResource: "/api/orchestration" });
  if (gate.errorResponse) return gate.errorResponse;
  const [lifecycles, traces] = await Promise.all([
    db
      .select()
      .from(canonicalProductionLifecycles)
      .orderBy(desc(canonicalProductionLifecycles.updatedAt))
      .limit(25),
    db
      .select()
      .from(dnaExecutionTraces)
      .orderBy(desc(dnaExecutionTraces.createdAt))
      .limit(50),
  ]);

  return NextResponse.json({
    ok: true,
    lifecycles,
    traces,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "start_canonical_production");
    const requiredPerm =
      action === "get_lifecycle"
        ? "project:read"
        : action === "approve_lifecycle"
          ? "director:approve"
          : "generation:execute";
    const gate = await enforceApiRouteSecurity(request, {
      permission: requiredPerm,
      tier:
        requiredPerm === "generation:execute" || requiredPerm === "director:approve"
          ? "generation"
          : "api",
      targetResource: `/api/orchestration:${action}`,
    });
    if (gate.errorResponse) return gate.errorResponse;

    if (action === "start_canonical_production") {
      const lifecycle = await startCanonicalProductionLifecycle({
        title: String(body.title || "Canonical Production Project"),
        ideaOrScript: String(body.ideaOrScript || ""),
        isScriptLocked: Boolean(body.isScriptLocked),
        lockedNarrationAudioKey:
          typeof body.lockedNarrationAudioKey === "string" ? body.lockedNarrationAudioKey : null,
        language: typeof body.language === "string" ? body.language : undefined,
        genreSlug: typeof body.genreSlug === "string" ? body.genreSlug : undefined,
        aspectRatio: body.aspectRatio === "16:9" ? "16:9" : "9:16",
        nicheId: typeof body.nicheId === "string" ? body.nicheId : null,
        referenceVideoStorageKey:
          typeof body.referenceVideoStorageKey === "string" ? body.referenceVideoStorageKey : null,
        referenceAnalysisId:
          typeof body.referenceAnalysisId === "string" ? body.referenceAnalysisId : null,
        dnaTemplateId: typeof body.dnaTemplateId === "string" ? body.dnaTemplateId : null,
        dnaVersionId: typeof body.dnaVersionId === "string" ? body.dnaVersionId : null,
        // Production runtime never accepts implicit/test-only approval. The caller must
        // invoke `approve_lifecycle`, which is guarded by `director:approve` permission.
        autoApproveProduction: false,
        enqueueDurableWorker: body.enqueueDurableWorker !== false,
        executeSynchronously: Boolean(body.executeSynchronously),
        providerProfileId:
          typeof body.providerProfileId === "string" ? body.providerProfileId : undefined,
        maxShotsPerSegment:
          typeof body.maxShotsPerSegment === "number" ? body.maxShotsPerSegment : undefined,
        motionRestrictions: Array.isArray(body.motionRestrictions)
          ? body.motionRestrictions.filter((value): value is NonNullable<Parameters<typeof startCanonicalProductionLifecycle>[0]["motionRestrictions"]>[number] =>
              typeof value === "string" &&
              [
                "NO_PAN",
                "NO_ZOOM",
                "NO_CAMERA_DRIFT",
                "STATIC_CAMERA",
                "ALLOWED_CHARACTER_MOTION",
                "ALLOWED_ENVIRONMENT_MOTION",
              ].includes(value),
            )
          : undefined,
      });
      return NextResponse.json({ ok: true, lifecycle });
    }

    if (action === "approve_lifecycle") {
      const lifecycle = await approveAndEnqueueCanonicalLifecycle(String(body.lifecycleId));
      return NextResponse.json({ ok: true, lifecycle });
    }

    if (action === "cancel_lifecycle") {
      const lifecycle = await cancelCanonicalLifecycle(String(body.lifecycleId));
      return NextResponse.json({ ok: true, lifecycle });
    }

    if (action === "recover_outstanding") {
      const recovered = await recoverOutstandingProductionJobs({ enqueueToPgBoss: true });
      return NextResponse.json({ ok: true, recovered });
    }

    if (action === "get_lifecycle") {
      const lifecycle = await getCanonicalLifecycleById(String(body.lifecycleId));
      return NextResponse.json({ ok: true, lifecycle });
    }

    return NextResponse.json({ ok: false, error: `Unknown action '${action}'` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: redactSecretsFromText(err instanceof Error ? err.message : String(err)) },
      { status: 400 },
    );
  }
}
