import { desc } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import {
  viDeepSemanticAnalyses,
  viDiscoveredMicrostyles,
  viRealBenchmarkEvaluations,
} from "@/db/schema-deep-intelligence";
import {
  analyzeAndCompileDeepVideoIntelligence,
  APPROVED_MICROSTYLE_CATALOGUE,
  approveDiscoveredMicrostyle,
  executeRecipeInDirectorAndPromptCompiler,
  listAllCanonicalTaxonomyNodes,
  type DiscoveredMicrostyleProposal,
  type ExecutableProductionRecipe,
} from "@/lib/video-intelligence";

export async function GET() {
  const [deepAnalyses, discoveredMicrostyles, benchmarkRuns] = await Promise.all([
    db.select().from(viDeepSemanticAnalyses).orderBy(desc(viDeepSemanticAnalyses.createdAt)).limit(30),
    db.select().from(viDiscoveredMicrostyles).orderBy(desc(viDiscoveredMicrostyles.createdAt)).limit(30),
    db
      .select()
      .from(viRealBenchmarkEvaluations)
      .orderBy(desc(viRealBenchmarkEvaluations.createdAt))
      .limit(20),
  ]);

  return Response.json({
    ok: true,
    canonicalTaxonomyNodes: listAllCanonicalTaxonomyNodes(),
    approvedMicrostyleCatalogue: APPROVED_MICROSTYLE_CATALOGUE,
    deepAnalyses,
    discoveredMicrostyles,
    benchmarkRuns,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || "");

    if (action === "deep_analyze") {
      const videoStorageKey = String(body.videoStorageKey || "").trim();
      if (!videoStorageKey || videoStorageKey.includes("..")) {
        return Response.json({ ok: false, error: "Invalid videoStorageKey" }, { status: 400 });
      }
      const blindMode = Boolean(body.blindMode);
      const explicitlyEnablePaidApi = Boolean(body.explicitlyEnablePaidApi);
      const adapterId = typeof body.adapterId === "string" ? body.adapterId : undefined;

      const out = await analyzeAndCompileDeepVideoIntelligence({
        videoStorageKey,
        blindMode,
        adapterConfig: {
          adapterId,
          explicitlyEnablePaidApi,
          blindMode,
        },
        metadataHints: blindMode
          ? null
          : {
              title: typeof body.title === "string" ? body.title : null,
              expectedGenre: typeof body.expectedGenre === "string" ? body.expectedGenre : null,
            },
      });
      return Response.json({ ok: true, ...out });
    }

    if (action === "approve_discovered_microstyle") {
      const proposal = body.proposal as DiscoveredMicrostyleProposal | undefined;
      if (!proposal?.proposedTaxonomyId || !proposal?.proposedSlug) {
        return Response.json({ ok: false, error: "Missing valid discovered style proposal" }, { status: 400 });
      }
      const node = await approveDiscoveredMicrostyle({
        proposal,
        approvedBy: String(body.approvedBy || "studio_owner"),
        overrideLabelEn: typeof body.overrideLabelEn === "string" ? body.overrideLabelEn : undefined,
        overrideLabelVi: typeof body.overrideLabelVi === "string" ? body.overrideLabelVi : undefined,
      });
      return Response.json({ ok: true, approvedNode: node });
    }

    if (action === "execute_recipe") {
      const recipe = body.recipe as ExecutableProductionRecipe | undefined;
      const creativeBriefOrScript = String(body.creativeBriefOrScript || "").trim();
      if (!recipe?.recipeId || !creativeBriefOrScript) {
        return Response.json(
          { ok: false, error: "Both recipe and creativeBriefOrScript are required" },
          { status: 400 },
        );
      }
      const executed = await executeRecipeInDirectorAndPromptCompiler({
        recipe,
        creativeBriefOrScript,
        overrideGenreSlug: typeof body.overrideGenreSlug === "string" ? body.overrideGenreSlug : undefined,
        language: body.language === "en" ? "en" : "vi",
      });
      return Response.json({ ok: true, ...executed });
    }

    return Response.json({ ok: false, error: `Unsupported action '${action}'` }, { status: 400 });
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
