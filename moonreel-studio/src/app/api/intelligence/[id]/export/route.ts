import type { NextRequest } from "next/server";
import { exportVideoMdReport, getReferenceAnalysis } from "@/lib/video-intelligence";

export async function GET(req: NextRequest, ctx: RouteContext<"/api/intelligence/[id]/export">) {
  const { id } = await ctx.params;
  const format = (req.nextUrl.searchParams.get("format") || "videomd").toLowerCase();

  const record = await getReferenceAnalysis(id);
  if (!record) {
    return new Response("Not found", { status: 404 });
  }

  const safeSlug =
    record.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "reference";

  if (format === "json") {
    return new Response(JSON.stringify(record, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${safeSlug}-analysis.json"`,
      },
    });
  }

  const md = record.videomdText?.trim() || exportVideoMdReport(record);
  return new Response(md, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeSlug}-VIDEO.md"`,
    },
  });
}
