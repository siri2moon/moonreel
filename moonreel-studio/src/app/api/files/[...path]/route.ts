import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { NextRequest } from "next/server";
import { env } from "@/lib/env";
import {
  SecurityError,
  assertRealpathInsideStorageRoot,
  authenticateRequest,
  authorizePermission,
  checkRateLimit,
  extractClientRateKey,
  recordSecurityAuditEvent,
  verifySignedAssetAccessToken,
} from "@/lib/security";
import { mimeOf, resolveKey } from "@/lib/storage";

/**
 * HARDENED PRIVATE PROJECT ASSET & STORAGE FILE ENDPOINT
 *  - Requires authenticated principal (`asset:read`) OR a valid time-bounded HMAC-signed asset token (`?token=`).
 *  - Enforces `fs.realpathSync` boundary check against `STORAGE_DIR` to defeat symlink escapes.
 *  - Emits `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`,
 *    `Cross-Origin-Resource-Policy: same-origin`, and `Cache-Control: private, no-store`.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/files/[...path]">) {
  const { path: parts } = await ctx.params;
  const key = parts.join("/");

  const principal = authenticateRequest(req);
  const rl = checkRateLimit({
    clientKey: extractClientRateKey(req, principal),
    tier: "api",
  });
  if (!rl.allowed) {
    return new Response("Too Many Requests", {
      status: 429,
      headers: { "Retry-After": String(rl.retryAfterSec) },
    });
  }

  const signedToken = req.nextUrl.searchParams.get("token");
  const tokenValid = signedToken ? verifySignedAssetAccessToken(signedToken, key) : false;

  if (!tokenValid) {
    try {
      authorizePermission(principal, "asset:read");
    } catch (err) {
      await recordSecurityAuditEvent({
        category: "PRIVATE_ASSET",
        eventCode: "UNAUTHORIZED_ASSET_ACCESS_BLOCKED",
        severity: "WARN",
        actorId: principal.actorId,
        actorRole: principal.role,
        targetResource: key,
        allowed: false,
        reason: err instanceof Error ? err.message : "Unauthorized asset request",
      });
      const status = err instanceof SecurityError ? err.statusCode : 401;
      return Response.json(
        { ok: false, errorCode: "ASSET_AUTH_REQUIRED", error: "Authentication or valid signed token required to access private project assets." },
        { status },
      );
    }
  }

  let abs: string;
  let size: number;
  try {
    const candidateAbs = resolveKey(key);
    const info = await stat(candidateAbs);
    if (!info.isFile()) throw new Error("not a file");
    const storageRoot = process.env.STORAGE_DIR || env().STORAGE_DIR;
    abs = assertRealpathInsideStorageRoot(candidateAbs, storageRoot);
    size = info.size;
  } catch (err) {
    if (err instanceof SecurityError) {
      await recordSecurityAuditEvent({
        category: "PRIVATE_ASSET",
        eventCode: err.errorCode,
        severity: "CRITICAL",
        actorId: principal.actorId,
        actorRole: principal.role,
        targetResource: key,
        allowed: false,
        reason: err.message,
      });
      return Response.json({ ok: false, errorCode: err.errorCode, error: err.message }, { status: err.statusCode });
    }
    return new Response("Not found", { status: 404 });
  }

  const headers = new Headers({
    "Content-Type": mimeOf(key),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
  });

  const download = req.nextUrl.searchParams.get("download");
  if (download !== null) {
    const base = download.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 100);
    const safeExt = path.extname(key).replace(/[^.a-z0-9]/gi, "");
    const fallbackBase = (parts.at(-1) ?? "asset").replace(/[^a-z0-9._-]+/gi, "_");
    const name = base ? `${base}${safeExt}` : fallbackBase;
    headers.set("Content-Disposition", `attachment; filename="${name}"`);
  }

  const range = req.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
    headers.set("Content-Length", String(end - start + 1));
    const stream = Readable.toWeb(createReadStream(abs, { start, end })) as ReadableStream;
    return new Response(stream, { status: 206, headers });
  }

  headers.set("Content-Length", String(size));
  return new Response(Readable.toWeb(createReadStream(abs)) as ReadableStream, { headers });
}
