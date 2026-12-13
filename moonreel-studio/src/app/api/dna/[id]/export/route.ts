import type { NextRequest } from "next/server";
import { exportDnaTemplateBundle } from "@/lib/video-dna/crud";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/dna/[id]/export">) {
  const { id } = await ctx.params;
  const versionId = req.nextUrl.searchParams.get("versionId") ?? undefined;
  try {
    const bundle = await exportDnaTemplateBundle(id, versionId);
    return new Response(JSON.stringify(bundle, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${bundle.template.slug}-v${bundle.version.versionNumber}.dna.json"`,
      },
    });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 404 });
  }
}
