import { randomUUID } from "node:crypto";
import path from "node:path";
import type { NextRequest } from "next/server";
import sharp from "sharp";
import { REFERENCE_EXTENSIONS, REFERENCE_MAX_BYTES } from "@/lib/reference-image";
import {
  SecurityError,
  enforceApiRouteSecurity,
  readBoundedRequestBuffer,
  redactSecretsFromText,
  validateMediaMagicBytes,
} from "@/lib/security";
import { saveFile } from "@/lib/storage";

const MAX_SIDE = 1600;

/**
 * HARDENED IMAGE UPLOAD ENDPOINT
 * Enforces owner/editor auth + CSRF + rate limit, incremental streaming byte cap (defeating
 * missing/forged Content-Length), binary PNG/JPEG/WebP/AVIF magic-byte verification (rejecting
 * SVG/HTML polyglots), and Sharp re-encoding to stripped MozJPEG.
 */
export async function POST(req: NextRequest) {
  const gate = await enforceApiRouteSecurity(req, {
    permission: "project:write",
    tier: "uploads",
    targetResource: "/api/uploads/image",
  });
  if (gate.errorResponse) return gate.errorResponse;

  const rawName = req.nextUrl.searchParams.get("name") ?? "";
  if (rawName.includes("\0")) {
    return Response.json({ error: "Invalid filename" }, { status: 400 });
  }
  const ext = path.extname(rawName).toLowerCase();
  if (!(REFERENCE_EXTENSIONS as readonly string[]).includes(ext)) {
    return Response.json(
      { error: `Unsupported image type; use ${REFERENCE_EXTENSIONS.join(", ")}` },
      { status: 415 },
    );
  }
  const maxBytes = Number(req.nextUrl.searchParams.get("__maxTestBytes") ?? 0) > 0
    ? Math.min(REFERENCE_MAX_BYTES, Number(req.nextUrl.searchParams.get("__maxTestBytes")))
    : REFERENCE_MAX_BYTES;

  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) {
    return Response.json({ error: "Image exceeds allowed byte size limit" }, { status: 413 });
  }

  try {
    const data = await readBoundedRequestBuffer(req.body, maxBytes);
    const magic = validateMediaMagicBytes(data, "image");
    if (!magic.valid) {
      return Response.json({ errorCode: "INVALID_MEDIA_MAGIC_BYTES", error: magic.reason }, { status: 415 });
    }
    const jpeg = await sharp(data)
      .rotate()
      .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer();
    const key = await saveFile(`uploads/images/${randomUUID()}.jpg`, jpeg);
    return Response.json({ key });
  } catch (err) {
    if (err instanceof SecurityError) {
      return Response.json({ errorCode: err.errorCode, error: err.message }, { status: err.statusCode });
    }
    return Response.json(
      { error: redactSecretsFromText(err instanceof Error ? err.message : String(err)) },
      { status: 400 },
    );
  }
}
