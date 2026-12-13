import type { NextRequest } from "next/server";
import { createDnaTemplateFromAnalysis } from "@/lib/video-dna/crud";
import {
  applyUserClassificationEdits,
  getReferenceAnalysis,
  runVideoAnalysisPipeline,
  saveAnalysisAsVideoDna,
  type TaxonomyAxis,
} from "@/lib/video-intelligence";

export async function GET(_req: NextRequest, ctx: RouteContext<"/api/intelligence/[id]">) {
  const { id } = await ctx.params;
  const record = await getReferenceAnalysis(id);
  if (!record) {
    return Response.json({ error: "Reference analysis not found" }, { status: 404 });
  }
  return Response.json({ record });
}

export async function PATCH(req: NextRequest, ctx: RouteContext<"/api/intelligence/[id]">) {
  const { id } = await ctx.params;
  try {
    const body = (await req.json()) as {
      visualProductionFamilies?: string[];
      axes?: Partial<Record<TaxonomyAxis, string[]>>;
      confirmProposedSlugs?: string[];
    };
    const record = await applyUserClassificationEdits(id, body);
    return Response.json({ record });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}

export async function POST(req: NextRequest, ctx: RouteContext<"/api/intelligence/[id]">) {
  const { id } = await ctx.params;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || "");

    if (action === "save_dna") {
      const saved = await saveAnalysisAsVideoDna(id, {
        name: typeof body.name === "string" ? body.name : undefined,
        slug: typeof body.slug === "string" ? body.slug : undefined,
        approveImmediately: Boolean(body.approveImmediately),
      });
      const phase03Created = await createDnaTemplateFromAnalysis({
        analysisId: id,
        name: typeof body.name === "string" ? body.name : undefined,
      }).catch(() => null);
      const updated = await getReferenceAnalysis(id);
      return Response.json({ ...saved, phase03TemplateId: phase03Created?.template.id ?? null, record: updated });
    }

    if (action === "reanalyze") {
      const updated = await runVideoAnalysisPipeline(id);
      return Response.json({ record: updated });
    }

    return Response.json({ error: `Unsupported action '${action}'` }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
