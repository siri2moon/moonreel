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
import { AUDIO_EXTENSIONS, AUDIO_MAX_BYTES } from "@/lib/soundtrack";
import { resolveKey } from "@/lib/storage";

/**
 * HARDENED STREAMING AUDIO UPLOAD ENDPOINT
 */
export async function POST(req: NextRequest) {
  const gate = await enforceApiRouteSecurity(req, {
    permission: "project:write",
    tier: "uploads",
    targetResource: "/api/uploads/audio",
  });
  if (gate.errorResponse) return gate.errorResponse;

  const rawName = req.nextUrl.searchParams.get("name") ?? "";
  if (rawName.includes("\0")) {
    return Response.json({ error: "Invalid filename" }, { status: 400 });
  }
  const ext = path.extname(rawName).toLowerCase();
  if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return Response.json({ error: `Unsupported audio type; use ${AUDIO_EXTENSIONS.join(", ")}` }, { status: 415 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > AUDIO_MAX_BYTES || !req.body) {
    return Response.json({ error: "File is empty or larger than 1 GB" }, { status: 413 });
  }

  const key = `uploads/audio/${randomUUID()}${ext}`;
  const abs = resolveKey(key);

  try {
    await streamValidatedUploadToDisk({
      body: req.body,
      destAbsPath: abs,
      maxBytes: AUDIO_MAX_BYTES,
      expectedCategory: "audio",
    });
    const info = await probe(abs);
    if (!info.hasAudio) throw new Error("The file has no audio track");
    return Response.json({ key, duration: info.duration });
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
