import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import { probe } from "@/lib/pipeline/render";
import {
  SecurityError,
  enforceApiRouteSecurity,
  redactSecretsFromText,
  streamValidatedUploadToDisk,
} from "@/lib/security";
import { resolveKey } from "@/lib/storage";
import {
  ALLOWED_VIDEO_EXTENSIONS,
  MAX_REFERENCE_VIDEO_BYTES,
  createPendingVideoAnalysisRecord,
  runVideoAnalysisPipeline,
} from "@/lib/video-intelligence";

export async function POST(req: NextRequest) {
  const gate = await enforceApiRouteSecurity(req, {
    permission: "project:write",
    tier: "uploads",
    targetResource: "/api/uploads/reference-video",
  });
  if (gate.errorResponse) return gate.errorResponse;

  const originalName = req.nextUrl.searchParams.get("name") ?? "reference.mp4";
  if (originalName.includes("\0")) {
    return Response.json({ error: "Invalid filename" }, { status: 400 });
  }
  const customTitle =
    req.nextUrl.searchParams.get("title")?.trim() ||
    path.basename(originalName, path.extname(originalName));
  const syncMode = req.nextUrl.searchParams.get("sync") === "1";
  const ext = path.extname(originalName).toLowerCase();

  if (!(ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(ext)) {
    return Response.json(
      { error: `Unsupported video format '${ext}'. Use ${ALLOWED_VIDEO_EXTENSIONS.join(", ")}` },
      { status: 415 },
    );
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_REFERENCE_VIDEO_BYTES || !req.body) {
    return Response.json({ error: "File is empty or exceeds 512 MB limit" }, { status: 413 });
  }

  const key = `uploads/references/${randomUUID()}${ext}`;
  const abs = resolveKey(key);

  try {
    await streamValidatedUploadToDisk({
      body: req.body,
      destAbsPath: abs,
      maxBytes: MAX_REFERENCE_VIDEO_BYTES,
      expectedCategory: "video",
    });
    const info = await probe(abs);
    if (info.duration <= 0) {
      throw new Error("Uploaded file has zero duration or unreadable video stream");
    }

    const pending = await createPendingVideoAnalysisRecord({
      title: customTitle || "Uploaded Reference Video",
      inputSource: "local_upload",
      videoStorageKey: key,
    });

    if (syncMode) {
      const completed = await runVideoAnalysisPipeline(pending.id);
      return Response.json({ record: completed });
    }

    void runVideoAnalysisPipeline(pending.id).catch((err) => {
      console.error("[video-intelligence] background pipeline error:", redactSecretsFromText(String(err)));
    });

    return Response.json({ record: pending }, { status: 202 });
  } catch (err) {
    await rm(abs, { force: true }).catch(() => {});
    if (err instanceof SecurityError) {
      return Response.json({ errorCode: err.errorCode, error: err.message }, { status: err.statusCode });
    }
    return Response.json(
      { error: redactSecretsFromText(err instanceof Error ? err.message : String(err)) },
      { status: 400 },
    );
  }
}
