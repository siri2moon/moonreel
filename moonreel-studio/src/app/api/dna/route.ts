import type { NextRequest } from "next/server";
import { listReferenceAnalyses } from "@/lib/video-intelligence/store";
import {
  createDnaTemplate,
  createDnaTemplateFromAnalysis,
  importDnaTemplateBundle,
  listGenreTaxonomyTree,
  listStylePresets,
  searchDnaTemplates,
} from "@/lib/video-dna/crud";
import type {
  DnaLifecycleStatus,
  GenreMaturityLevel,
  TemplateHierarchyLevel,
} from "@/lib/video-dna/schema";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const [templates, genres, presets, analyses] = await Promise.all([
    searchDnaTemplates({
      query: sp.get("q") ?? undefined,
      genreSlug: sp.get("genre") ?? undefined,
      lifecycleStatus: (sp.get("status") as DnaLifecycleStatus | "ALL" | null) ?? "ALL",
      maturity: (sp.get("maturity") as GenreMaturityLevel | "ALL" | null) ?? "ALL",
      hierarchyLevel: (sp.get("level") as TemplateHierarchyLevel | "ALL" | null) ?? "ALL",
      visualFamilySlug: sp.get("visual") ?? undefined,
      providerId: sp.get("provider") ?? undefined,
    }),
    listGenreTaxonomyTree(),
    listStylePresets(),
    listReferenceAnalyses(),
  ]);

  return Response.json({
    templates,
    genres,
    presets,
    readyAnalyses: analyses.filter((a) => a.status === "ready"),
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || "create");

    if (action === "from_analysis") {
      const analysisId = String(body.analysisId || "");
      const created = await createDnaTemplateFromAnalysis({
        analysisId,
        name: typeof body.name === "string" ? body.name : undefined,
        slug: typeof body.slug === "string" ? body.slug : undefined,
        stylePresetId: typeof body.stylePresetId === "string" && body.stylePresetId ? body.stylePresetId : null,
      });
      return Response.json(created, { status: 201 });
    }

    if (action === "import_bundle") {
      const imported = await importDnaTemplateBundle(body.bundle);
      return Response.json(imported, { status: 201 });
    }

    const created = await createDnaTemplate({
      slug: String(body.slug || body.name || "dna-template"),
      name: String(body.name || "New Video DNA Template"),
      description: typeof body.description === "string" ? body.description : "",
      hierarchyLevel: (body.hierarchyLevel as TemplateHierarchyLevel) || "STYLE",
      parentTemplateId: typeof body.parentTemplateId === "string" && body.parentTemplateId ? body.parentTemplateId : null,
      genreSlug: String(body.genreSlug || "education"),
      subgenreSlug: typeof body.subgenreSlug === "string" && body.subgenreSlug ? body.subgenreSlug : null,
      stylePresetId: typeof body.stylePresetId === "string" && body.stylePresetId ? body.stylePresetId : null,
      secondaryStylePresetId:
        typeof body.secondaryStylePresetId === "string" && body.secondaryStylePresetId
          ? body.secondaryStylePresetId
          : null,
      hybridBlendRatio: typeof body.hybridBlendRatio === "number" ? body.hybridBlendRatio : 0.5,
    });
    return Response.json(created, { status: 201 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
