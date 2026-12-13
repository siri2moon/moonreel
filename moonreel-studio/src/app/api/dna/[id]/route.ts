import { enforceApiRouteSecurity } from "@/lib/security";
import type { NextRequest } from "next/server";
import {
  duplicateDnaTemplate,
  getDnaTemplateDetail,
  transitionDnaVersionLifecycle,
  updateOrCreateNewDnaVersion,
} from "@/lib/video-dna/crud";
import {
  executeDnaProductionReuse,
  listProductionRunsForTemplate,
  recordProductionFeedback,
} from "@/lib/video-dna/production-reuse";
import type { DnaLifecycleStatus, SixteenLayerVideoDna } from "@/lib/video-dna/schema";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/dna/[id]">) {
  const gate = await enforceApiRouteSecurity(req, { permission: "project:read", tier: "api", targetResource: "/api/dna/[id]" });
  if (gate.errorResponse) return gate.errorResponse;
  const { id } = await ctx.params;
  const [detail, runs] = await Promise.all([
    getDnaTemplateDetail(id),
    listProductionRunsForTemplate(id),
  ]);
  if (!detail) {
    return Response.json({ error: "Video DNA template not found" }, { status: 404 });
  }
  return Response.json({ ...detail, runs });
}

export async function PATCH(req: NextRequest, ctx: RouteContext<"/api/dna/[id]">) {
  const gate = await enforceApiRouteSecurity(req, { permission: "project:write", tier: "api", targetResource: "/api/dna/[id]:patch" });
  if (gate.errorResponse) return gate.errorResponse;
  const { id } = await ctx.params;
  try {
    const body = (await req.json()) as {
      baseVersionId?: string;
      sixteenLayers: SixteenLayerVideoDna;
      changeSummary?: string;
    };
    const result = await updateOrCreateNewDnaVersion({
      templateId: id,
      baseVersionId: body.baseVersionId,
      sixteenLayers: body.sixteenLayers,
      changeSummary: body.changeSummary || "Edited 16-layer rules in Video DNA Studio",
    });
    const detail = await getDnaTemplateDetail(id);
    return Response.json({ ...result, detail });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function POST(req: NextRequest, ctx: RouteContext<"/api/dna/[id]">) {
  const { id } = await ctx.params;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || "");

    const perm = action === "lifecycle" ? "dna:approve" : action === "produce" ? "generation:execute" : "project:write";
    const gate = await enforceApiRouteSecurity(req, {
      permission: perm,
      tier: perm === "generation:execute" ? "generation" : "api",
      targetResource: `/api/dna/${id}:${action}`,
    });
    if (gate.errorResponse) return gate.errorResponse;

    if (action === "lifecycle") {
      const versionId = String(body.versionId || "");
      const nextStatus = String(body.nextStatus || "") as DnaLifecycleStatus;
      const res = await transitionDnaVersionLifecycle({
        templateId: id,
        versionId,
        nextStatus,
        actor: gate.principal.actorId,
      });
      const detail = await getDnaTemplateDetail(id);
      return Response.json({ ...res, detail });
    }

    if (action === "duplicate") {
      const dup = await duplicateDnaTemplate(id, {
        newName: typeof body.newName === "string" ? body.newName : undefined,
        newSlug: typeof body.newSlug === "string" ? body.newSlug : undefined,
      });
      return Response.json(dup, { status: 201 });
    }

    if (action === "produce") {
      const ideaOrScript = String(body.ideaOrScript || "").trim();
      if (!ideaOrScript) throw new Error("Please enter a new original idea or script.");
      const produced = await executeDnaProductionReuse({
        templateId: id,
        versionId: typeof body.versionId === "string" ? body.versionId : undefined,
        ideaOrScript,
        nicheId: typeof body.nicheId === "string" && body.nicheId ? body.nicheId : null,
        requestedSceneCount: typeof body.sceneCount === "number" ? body.sceneCount : undefined,
        createMoonReelProject: Boolean(body.createMoonReelProject),
        renderPreviewVideo: true,
      });
      return Response.json(produced);
    }

    if (action === "feedback") {
      const fb = await recordProductionFeedback({
        productionRunId: String(body.productionRunId || ""),
        verdict: (body.verdict as "ACCEPTED" | "REJECTED" | "NEEDS_REVISION") || "NEEDS_REVISION",
        failureType: (body.failureType as Parameters<typeof recordProductionFeedback>[0]["failureType"]) ?? null,
        ownerFeedback: String(body.ownerFeedback || ""),
        generateCandidateRevision: body.generateCandidateRevision !== false,
      });
      const detail = await getDnaTemplateDetail(id);
      return Response.json({ ...fb, detail });
    }

    return Response.json({ error: `Unsupported action '${action}'` }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
