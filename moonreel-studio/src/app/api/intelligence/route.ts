import { randomUUID } from "node:crypto";
import path from "node:path";
import type { NextRequest } from "next/server";
import { probe } from "@/lib/pipeline/render";
import { resolveKey, saveFile } from "@/lib/storage";
import {
  buildMultiReferenceComparativeStudy,
  createPendingVideoAnalysisRecord,
  downloadAuthorizedPublicVideo,
  getAllTaxonomyOptionsByAxis,
  getReferenceAnalysis,
  ingestExistingVideoMdReport,
  listCustomTaxonomyNodes,
  listExistingMoonReelVideos,
  listMultiReferenceStudies,
  listReferenceAnalyses,
  listSavedVideoDna,
  runVideoAnalysisPipeline,
  saveMultiReferenceStudy,
} from "@/lib/video-intelligence";

export async function GET() {
  const [analyses, studies, dnaLibrary, moonreelVideos, customNodes] = await Promise.all([
    listReferenceAnalyses(),
    listMultiReferenceStudies(),
    listSavedVideoDna(),
    listExistingMoonReelVideos(),
    listCustomTaxonomyNodes(),
  ]);

  return Response.json({
    analyses,
    studies,
    dnaLibrary,
    moonreelVideos,
    taxonomyOptions: getAllTaxonomyOptionsByAxis(),
    customNodes,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const mode = String(body.mode || "");
    const sync = Boolean(body.sync);

    if (mode === "public_url") {
      const url = String(body.url || "").trim();
      const title = String(body.title || "").trim();
      const dl = await downloadAuthorizedPublicVideo(url);
      if (!dl.ok) {
        return Response.json(
          {
            error: dl.check.messageEn,
            errorVi: dl.check.messageVi,
            reasonCode: dl.check.reasonCode,
            localUploadFallbackRequired: dl.check.localUploadFallbackRequired,
          },
          { status: 422 },
        );
      }

      const ext = path.extname(dl.filename).toLowerCase() || ".mp4";
      const key = `uploads/references/${randomUUID()}${ext}`;
      await saveFile(key, dl.buffer);
      const abs = resolveKey(key);
      const info = await probe(abs);
      if (info.duration <= 0) {
        return Response.json(
          {
            error: "Downloaded public file has no valid video duration.",
            localUploadFallbackRequired: true,
          },
          { status: 422 },
        );
      }

      const pending = await createPendingVideoAnalysisRecord({
        title: title || dl.filename,
        inputSource: "public_url",
        videoStorageKey: key,
        sourceUrl: url,
      });

      if (sync) {
        const completed = await runVideoAnalysisPipeline(pending.id);
        return Response.json({ record: completed });
      }
      void runVideoAnalysisPipeline(pending.id);
      return Response.json({ record: pending }, { status: 202 });
    }

    if (mode === "videomd_import") {
      const markdownContent = String(body.markdownContent || "").trim();
      const title = String(body.title || "").trim();
      if (!markdownContent) {
        return Response.json({ error: "VIDEO.md content cannot be empty" }, { status: 400 });
      }
      const record = await ingestExistingVideoMdReport({ title, markdownContent });
      return Response.json({ record });
    }

    if (mode === "moonreel_video") {
      const videoStorageKey = String(body.videoStorageKey || "").trim();
      const title = String(body.title || "MoonReel Studio Video").trim();
      const projectId = typeof body.projectId === "string" ? body.projectId : null;
      if (!videoStorageKey || videoStorageKey.includes("..")) {
        return Response.json({ error: "Invalid MoonReel video storage key" }, { status: 400 });
      }
      const abs = resolveKey(videoStorageKey);
      const info = await probe(abs);
      if (info.duration <= 0) {
        return Response.json({ error: "Selected MoonReel video cannot be read" }, { status: 400 });
      }
      const pending = await createPendingVideoAnalysisRecord({
        title,
        inputSource: "moonreel_video",
        videoStorageKey,
        moonreelProjectId: projectId,
      });
      if (sync) {
        const completed = await runVideoAnalysisPipeline(pending.id);
        return Response.json({ record: completed });
      }
      void runVideoAnalysisPipeline(pending.id);
      return Response.json({ record: pending }, { status: 202 });
    }

    if (mode === "multi_reference_study") {
      const referenceIds = Array.isArray(body.referenceIds) ? body.referenceIds.map(String) : [];
      const title = typeof body.title === "string" ? body.title : undefined;
      const records = (await Promise.all(referenceIds.map((id) => getReferenceAnalysis(id)))).filter(
        (r): r is NonNullable<typeof r> => r !== null,
      );
      const study = buildMultiReferenceComparativeStudy(records, title);
      await saveMultiReferenceStudy(study);
      return Response.json({ study });
    }

    return Response.json({ error: `Unsupported mode '${mode}'` }, { status: 400 });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
