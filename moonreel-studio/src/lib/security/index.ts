import crypto from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { secAuditEvents, secProviderAuthorizations } from "@/db/schema-security";
import {
  CSRF_COOKIE_NAME,
  OWNER_SESSION_COOKIE,
  bearerTokenOf,
  getSessionSigningSecret,
  isSecurityAuthEnforced,
  parseCookies,
  roleForBearerToken,
  timingSafeStringEqual,
  verifySignedSessionToken,
  type SecurityRole,
} from "./session";

export {
  CSRF_COOKIE_NAME,
  OWNER_SESSION_COOKIE,
  isSecurityAuthEnforced,
  mintSignedSessionToken,
  verifySignedSessionToken,
} from "./session";
export type { SecurityRole } from "./session";

/**
 * Security helpers for the API routes. Login itself is opt-in (see ./session.ts) and is enforced
 * for every request by src/proxy.ts; these helpers add per-route permissions on top.
 *
 *   1. Owner Authentication (constant-time Bearer token + HMAC-SHA256 signed HttpOnly session cookies).
 *   2. Role-Based Authorization (`OWNER`, `EDITOR`, `VIEWER`, `ANONYMOUS`) for generation & approval actions.
 *   3. Private Project Asset Protection (HMAC-signed time-bounded asset URLs + realpath symlink-escape guard).
 *   4. CSRF Protection (`Origin` / `Host` / `Sec-Fetch-Site` + synchronizer double-submit HMAC token).
 *   5. Sliding-Window API Rate Limiter (`429 Too Many Requests` + `Retry-After`).
 *   6. Safe Credential Handling (secret strength auditor + automatic secret redaction across logs/errors).
 *   7. Explicit Provider Authorization Ledger (`sec_provider_authorizations` + SQL `OWNER` constraint).
 *   8. Magic-Byte Upload Validation & True Streaming Byte-Cap Enforcement (`413` / `415`).
 *   9. Dependency Version Pinning Auditor (`package.json` exact `X.Y.Z` verification).
 */

export type SecurityPermission =
  | "asset:read"
  | "project:read"
  | "project:write"
  | "qa:evaluate"
  | "generation:execute"
  | "dna:approve"
  | "director:approve"
  | "provider:authorize"
  | "release:approve";

const ROLE_PERMISSIONS: Record<SecurityRole, ReadonlySet<SecurityPermission>> = {
  OWNER: new Set<SecurityPermission>([
    "asset:read",
    "project:read",
    "project:write",
    "qa:evaluate",
    "generation:execute",
    "dna:approve",
    "director:approve",
    "provider:authorize",
    "release:approve",
  ]),
  EDITOR: new Set<SecurityPermission>([
    "asset:read",
    "project:read",
    "project:write",
    "qa:evaluate",
  ]),
  VIEWER: new Set<SecurityPermission>(["asset:read", "project:read"]),
  ANONYMOUS: new Set<SecurityPermission>([]),
};

export class SecurityError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;

  constructor(statusCode: number, errorCode: string, message: string) {
    super(message);
    this.name = "SecurityError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export class ExplicitProviderAuthorizationRequiredError extends SecurityError {
  constructor(providerId: string, reason?: string) {
    super(
      403,
      "PROVIDER_AUTHORIZATION_REQUIRED",
      `Provider '${providerId}' requires explicit OWNER authorization before executing calls${reason ? `: ${reason}` : "."}`,
    );
    this.name = "ExplicitProviderAuthorizationRequiredError";
  }
}

// ============================================================================
// 1. SAFE CREDENTIAL HANDLING & SECRET REDACTION
// ============================================================================

const WEAK_PLACEHOLDER_PATTERNS = [
  /^moonreel$/i,
  /^postgres$/i,
  /^password/i,
  /^admin/i,
  /^12345/,
  /^change-me/i,
  /^replace-with-/i,
  /^secret$/i,
  /^default/i,
  /^test$/i,
];

export function validateCredentialStrength(
  secretValue: string | undefined | null,
  minLength = 24,
): { strong: boolean; reason: string } {
  const val = (secretValue ?? "").trim();
  if (!val) {
    return { strong: false, reason: "Credential is empty or unset." };
  }
  if (val.length < minLength) {
    return {
      strong: false,
      reason: `Credential length (${val.length}) is shorter than minimum ${minLength} characters.`,
    };
  }
  for (const pat of WEAK_PLACEHOLDER_PATTERNS) {
    if (pat.test(val)) {
      return {
        strong: false,
        reason: "Credential matches a forbidden weak or example placeholder string.",
      };
    }
  }
  const uniqueChars = new Set(val.split("")).size;
  if (uniqueChars < 8) {
    return {
      strong: false,
      reason: `Credential lacks sufficient character diversity (${uniqueChars} unique chars < 8).`,
    };
  }
  return { strong: true, reason: "Credential meets length and entropy requirements." };
}

export function redactSecretsFromText(raw: string): string {
  if (!raw) return raw;
  let out = raw;

  // Redact configured runtime secret values verbatim if they ever appear in error strings
  const envSecretKeys = [
    "MOONREEL_OWNER_TOKEN",
    "MOONREEL_SESSION_SECRET",
    "MUSE2API_KEY",
    "ELEVENLABS_API_KEY",
    "CF_AIG_TOKEN",
    "CF_AIG_PROVIDER_KEY",
    "PEXELS_API_KEY",
    "PIXABAY_API_KEY",
    "POSTGRES_PASSWORD",
  ];
  for (const k of envSecretKeys) {
    const v = process.env[k]?.trim();
    if (v && v.length >= 6) {
      out = out.split(v).join(`[REDACTED_${k}]`);
    }
  }

  // Redact URI credentials e.g. postgres://user:pass@host -> postgres://user:[REDACTED]@host
  out = out.replace(/([a-z0-9+.-]+:\/\/[^:/\s]+:)([^@/\s]+)(@)/gi, "$1[REDACTED]$3");
  // Redact Authorization Bearer tokens, sk-*, ghp_*, AKIA*
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]");
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g, "[REDACTED_KEY]");
  return out;
}

export function redactSecretsFromObject<T>(value: T): T {
  const SENSITIVE_FIELD_REGEX = /(password|secret|token|api_?key|authorization|cookie|access_?token)/i;
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return redactSecretsFromText(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (SENSITIVE_FIELD_REGEX.test(k) && typeof v === "string" && v.length > 0) {
          copy[k] = "[REDACTED]";
        } else {
          copy[k] = walk(v);
        }
      }
      return copy;
    }
    return node;
  };
  return walk(value) as T;
}

export async function recordSecurityAuditEvent(event: {
  category: string;
  eventCode: string;
  severity?: "INFO" | "WARN" | "CRITICAL";
  actorId?: string;
  actorRole?: SecurityRole;
  targetResource?: string;
  allowed: boolean;
  reason: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(secAuditEvents).values({
      category: event.category,
      eventCode: event.eventCode,
      severity: event.severity ?? (event.allowed ? "INFO" : "WARN"),
      actorId: event.actorId ?? "anonymous",
      actorRole: event.actorRole ?? "ANONYMOUS",
      targetResource: event.targetResource ?? "",
      allowed: event.allowed,
      reason: redactSecretsFromText(event.reason),
      redactedMetadata: redactSecretsFromObject(event.metadata ?? {}),
    });
  } catch {
    // Non-blocking audit persistence when running DB-less unit checks
  }
}

// ============================================================================
// 2. OWNER AUTHENTICATION, SIGNED SESSIONS & RBAC AUTHORIZATION
// ============================================================================

export interface AuthenticatedPrincipal {
  authenticated: boolean;
  actorId: string;
  role: SecurityRole;
  authMethod: "BEARER_TOKEN" | "OWNER_HEADER" | "SESSION_COOKIE" | "DEV_LOCAL_BYPASS" | "NONE";
  csrfClaim?: string;
}

export function authenticateRequest(request: Request): AuthenticatedPrincipal {
  const candidateKey = bearerTokenOf(request.headers);
  if (candidateKey) {
    const role = roleForBearerToken(candidateKey);
    if (role) {
      return {
        authenticated: true,
        actorId: `studio-${role.toLowerCase()}`,
        role,
        authMethod: request.headers.get("authorization") ? "BEARER_TOKEN" : "OWNER_HEADER",
      };
    }
    // A wrong explicit token always fails, even when login is not enforced.
    return { authenticated: false, actorId: "anonymous", role: "ANONYMOUS", authMethod: "NONE" };
  }

  const cookies = parseCookies(request.headers.get("cookie"));
  const sessionCookie = cookies[OWNER_SESSION_COOKIE];
  if (sessionCookie) {
    const verified = verifySignedSessionToken(sessionCookie);
    if (verified.valid && verified.role) {
      return {
        authenticated: true,
        actorId: verified.actorId ?? "studio-owner",
        role: verified.role,
        authMethod: "SESSION_COOKIE",
        csrfClaim: verified.csrf,
      };
    }
    return {
      authenticated: false,
      actorId: "anonymous",
      role: "ANONYMOUS",
      authMethod: "NONE",
    };
  }

  if (!isSecurityAuthEnforced()) {
    return {
      authenticated: true,
      actorId: "local-dev-owner",
      role: "OWNER",
      authMethod: "DEV_LOCAL_BYPASS",
    };
  }

  return {
    authenticated: false,
    actorId: "anonymous",
    role: "ANONYMOUS",
    authMethod: "NONE",
  };
}

export function authorizePermission(
  principal: AuthenticatedPrincipal,
  permission: SecurityPermission,
): void {
  if (!principal.authenticated) {
    throw new SecurityError(
      401,
      "UNAUTHENTICATED_OWNER_REQUIRED",
      `Authentication required to access '${permission}'. Present a valid Owner Bearer token or signed session.`,
    );
  }
  const allowed = ROLE_PERMISSIONS[principal.role];
  if (!allowed.has(permission)) {
    throw new SecurityError(
      403,
      "FORBIDDEN_INSUFFICIENT_ROLE",
      `Role '${principal.role}' is not authorized for privileged action '${permission}' (OWNER role required).`,
    );
  }
}

// ============================================================================
// 3. CSRF PROTECTION (ORIGIN/HOST + SYNCHRONIZER / DOUBLE-SUBMIT HMAC)
// ============================================================================

export function verifyCsrfProtection(
  request: Request,
  principal: AuthenticatedPrincipal,
): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;

  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site") {
    throw new SecurityError(403, "CSRF_CROSS_SITE_BLOCKED", "Blocked cross-site state-changing request (Sec-Fetch-Site: cross-site).");
  }

  const expectedHost =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase() ||
    request.headers.get("host")?.trim().toLowerCase() ||
    (() => {
      try {
        return new URL(request.url).host.toLowerCase();
      } catch {
        return "";
      }
    })();

  const originHeader = request.headers.get("origin");
  if (originHeader && expectedHost) {
    let originHost = "";
    try {
      originHost = new URL(originHeader).host.toLowerCase();
    } catch {
      throw new SecurityError(403, "CSRF_INVALID_ORIGIN", "Malformed Origin header.");
    }
    if (originHost !== expectedHost) {
      throw new SecurityError(
        403,
        "CSRF_ORIGIN_MISMATCH",
        `Origin host '${originHost}' does not match target host '${expectedHost}'.`,
      );
    }
  }

  // Cookie-authenticated browser sessions MUST supply a matching X-CSRF-Token header
  if (principal.authMethod === "SESSION_COOKIE") {
    const csrfHeader = request.headers.get("x-csrf-token")?.trim() ?? "";
    const cookies = parseCookies(request.headers.get("cookie"));
    const expectedCsrf = principal.csrfClaim || cookies[CSRF_COOKIE_NAME] || "";
    if (!csrfHeader || !expectedCsrf || !timingSafeStringEqual(csrfHeader, expectedCsrf)) {
      throw new SecurityError(
        403,
        "CSRF_TOKEN_INVALID",
        "Missing or invalid X-CSRF-Token for cookie-authenticated state-changing request.",
      );
    }
  }
}

// ============================================================================
// 4. SLIDING-WINDOW API RATE LIMITER
// ============================================================================

export type RateLimitTier = "auth" | "generation" | "uploads" | "api";

const DEFAULT_TIER_LIMITS_PER_MINUTE: Record<RateLimitTier, number> = {
  auth: 10,
  generation: 25,
  uploads: 30,
  api: 120,
};

const GLOBAL_RATE_LIMIT_KEY = "__moonreel_phase10_rate_buckets__";

function getRateBuckets(): Map<string, number[]> {
  const g = globalThis as unknown as Record<string, Map<string, number[]> | undefined>;
  if (!g[GLOBAL_RATE_LIMIT_KEY]) {
    g[GLOBAL_RATE_LIMIT_KEY] = new Map<string, number[]>();
  }
  return g[GLOBAL_RATE_LIMIT_KEY]!;
}

export function resetRateLimiterForTests(): void {
  getRateBuckets().clear();
}

export function checkRateLimit(params: {
  clientKey: string;
  tier: RateLimitTier;
  maxRequestsOverride?: number;
  windowMs?: number;
}): { allowed: boolean; remaining: number; limit: number; retryAfterSec: number } {
  const windowMs = params.windowMs ?? 60_000;
  const envCap =
    params.tier === "generation" && process.env.MOONREEL_RATE_LIMIT_GENERATION_PER_MIN
      ? Number(process.env.MOONREEL_RATE_LIMIT_GENERATION_PER_MIN)
      : undefined;
  const limit = Math.max(
    1,
    params.maxRequestsOverride ?? envCap ?? DEFAULT_TIER_LIMITS_PER_MINUTE[params.tier],
  );
  const now = Date.now();
  const bucketKey = `${params.tier}:${params.clientKey}`;
  const buckets = getRateBuckets();
  const prev = (buckets.get(bucketKey) ?? []).filter((ts) => now - ts < windowMs);

  if (prev.length >= limit) {
    const oldest = prev[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    buckets.set(bucketKey, prev);
    return { allowed: false, remaining: 0, limit, retryAfterSec };
  }

  prev.push(now);
  buckets.set(bucketKey, prev);
  return {
    allowed: true,
    remaining: Math.max(0, limit - prev.length),
    limit,
    retryAfterSec: 0,
  };
}

export function extractClientRateKey(request: Request, principal: AuthenticatedPrincipal): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip")?.trim() || "127.0.0.1";
  return `${principal.actorId}@${ip}`;
}

/**
 * One-call HTTP API route security gate enforcing Rate Limiting + Owner Auth + RBAC + CSRF + Audit Logging!
 * Returns `null` when authorized, or a ready-to-return `NextResponse` (`401`/`403`/`429`) when blocked.
 */
export async function enforceApiRouteSecurity(
  request: Request,
  options: {
    permission: SecurityPermission;
    tier?: RateLimitTier;
    targetResource?: string;
    maxRequestsOverride?: number;
  },
): Promise<{ principal: AuthenticatedPrincipal; errorResponse: NextResponse | null }> {
  const principal = authenticateRequest(request);
  const clientKey = extractClientRateKey(request, principal);
  const rl = checkRateLimit({
    clientKey,
    tier: options.tier ?? "api",
    maxRequestsOverride: options.maxRequestsOverride,
  });

  if (!rl.allowed) {
    await recordSecurityAuditEvent({
      category: "RATE_LIMIT",
      eventCode: "RATE_LIMIT_EXCEEDED",
      severity: "WARN",
      actorId: principal.actorId,
      actorRole: principal.role,
      targetResource: options.targetResource ?? request.url,
      allowed: false,
      reason: `Rate limit exceeded for tier '${options.tier ?? "api"}' (${rl.limit}/window).`,
    });
    return {
      principal,
      errorResponse: NextResponse.json(
        {
          ok: false,
          errorCode: "RATE_LIMIT_EXCEEDED",
          error: "Too many requests. Please slow down and retry after the cooldown window.",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rl.retryAfterSec),
            "X-RateLimit-Limit": String(rl.limit),
            "X-RateLimit-Remaining": "0",
          },
        },
      ),
    };
  }

  try {
    authorizePermission(principal, options.permission);
    verifyCsrfProtection(request, principal);
    return { principal, errorResponse: null };
  } catch (err) {
    if (err instanceof SecurityError) {
      await recordSecurityAuditEvent({
        category: err.errorCode.startsWith("CSRF") ? "CSRF" : "AUTHZ",
        eventCode: err.errorCode,
        severity: "WARN",
        actorId: principal.actorId,
        actorRole: principal.role,
        targetResource: options.targetResource ?? request.url,
        allowed: false,
        reason: err.message,
      });
      return {
        principal,
        errorResponse: NextResponse.json(
          { ok: false, errorCode: err.errorCode, error: redactSecretsFromText(err.message) },
          { status: err.statusCode },
        ),
      };
    }
    throw err;
  }
}

// ============================================================================
// 5. PRIVATE PROJECT ASSET SIGNED URL TOKENS & SYMLINK-SAFE STORAGE CHECK
// ============================================================================

export function mintSignedAssetAccessToken(params: {
  storageKey: string;
  ttlSeconds?: number;
}): string {
  const normalizedKey = params.storageKey.replace(/^\/+/, "");
  const exp = Math.floor(Date.now() / 1000) + (params.ttlSeconds ?? 900);
  const payload = Buffer.from(JSON.stringify({ k: normalizedKey, exp }), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSigningSecret()).update(`asset:${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySignedAssetAccessToken(token: string, requestedStorageKey: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts as [string, string];
  const expectedSig = crypto
    .createHmac("sha256", getSessionSigningSecret())
    .update(`asset:${payload}`)
    .digest("base64url");
  if (!timingSafeStringEqual(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      k?: string;
      exp?: number;
    };
    const now = Math.floor(Date.now() / 1000);
    if (!parsed.exp || parsed.exp < now) return false;
    return parsed.k === requestedStorageKey.replace(/^\/+/, "");
  } catch {
    return false;
  }
}

export function assertRealpathInsideStorageRoot(absFilePath: string, storageRootDir: string): string {
  const realRoot = fs.realpathSync(storageRootDir);
  const realTarget = fs.realpathSync(absFilePath);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new SecurityError(
      403,
      "SYMLINK_ESCAPE_BLOCKED",
      "Resolved file realpath escapes private STORAGE_DIR boundary.",
    );
  }
  const baseName = path.basename(realTarget);
  if (baseName.startsWith(".env") || baseName === "credentials.json") {
    throw new SecurityError(403, "PRIVATE_CONFIG_FILE_BLOCKED", "Refusing to serve sensitive dotfile.");
  }
  return realTarget;
}

// ============================================================================
// 6. EXPLICIT PROVIDER AUTHORIZATION LEDGER
// ============================================================================

export async function grantOwnerProviderAuthorization(params: {
  principal: AuthenticatedPrincipal;
  providerId: string;
  isPaidOrExternal?: boolean;
  allowedOperations?: string[];
  maxRequestsPerHour?: number;
  ttlSeconds?: number;
}): Promise<void> {
  authorizePermission(params.principal, "provider:authorize");
  const normalizedId = params.providerId.trim().toLowerCase();
  const expiresAt = params.ttlSeconds ? new Date(Date.now() + params.ttlSeconds * 1000) : null;

  const existing = await db
    .select()
    .from(secProviderAuthorizations)
    .where(eq(secProviderAuthorizations.providerId, normalizedId))
    .limit(1);

  if (existing.length > 0) {
    await db
      .update(secProviderAuthorizations)
      .set({
        authorizedByRole: params.principal.role,
        authorizedByActor: params.principal.actorId,
        isPaidOrExternal: params.isPaidOrExternal ?? true,
        ownerExplicitlyAuthorized: true,
        allowedOperations: params.allowedOperations ?? ["image", "video", "chat", "vision"],
        maxRequestsPerHour: params.maxRequestsPerHour ?? 60,
        revoked: false,
        expiresAt,
        updatedAt: new Date(),
      })
      .where(eq(secProviderAuthorizations.providerId, normalizedId));
  } else {
    await db.insert(secProviderAuthorizations).values({
      providerId: normalizedId,
      authorizedByRole: params.principal.role,
      authorizedByActor: params.principal.actorId,
      isPaidOrExternal: params.isPaidOrExternal ?? true,
      ownerExplicitlyAuthorized: true,
      allowedOperations: params.allowedOperations ?? ["image", "video", "chat", "vision"],
      maxRequestsPerHour: params.maxRequestsPerHour ?? 60,
      revoked: false,
      expiresAt,
    });
  }
}

export async function revokeOwnerProviderAuthorization(
  principal: AuthenticatedPrincipal,
  providerId: string,
): Promise<void> {
  authorizePermission(principal, "provider:authorize");
  await db
    .update(secProviderAuthorizations)
    .set({ revoked: true, updatedAt: new Date() })
    .where(eq(secProviderAuthorizations.providerId, providerId.trim().toLowerCase()));
}

export async function assertExplicitProviderAuthorization(params: {
  providerId: string;
  operation?: string;
}): Promise<void> {
  const norm = params.providerId.trim().toLowerCase();
  if (norm.startsWith("mock-") || norm === "local-deterministic" || norm === "code-motion") {
    return;
  }

  // Check DB grant ledger first (if revoked or expired in DB, block even if in env!)
  try {
    const [row] = await db
      .select()
      .from(secProviderAuthorizations)
      .where(eq(secProviderAuthorizations.providerId, norm))
      .limit(1);
    if (row) {
      if (row.revoked) {
        throw new ExplicitProviderAuthorizationRequiredError(norm, "authorization was explicitly revoked by owner");
      }
      if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
        throw new ExplicitProviderAuthorizationRequiredError(norm, "owner authorization grant has expired");
      }
      if (!row.ownerExplicitlyAuthorized || row.authorizedByRole !== "OWNER") {
        throw new ExplicitProviderAuthorizationRequiredError(norm, "grant lacks OWNER role signature");
      }
      if (
        params.operation &&
        row.allowedOperations.length > 0 &&
        !row.allowedOperations.includes(params.operation)
      ) {
        throw new ExplicitProviderAuthorizationRequiredError(
          norm,
          `operation '${params.operation}' is outside granted scopes [${row.allowedOperations.join(",")}]`,
        );
      }
      return;
    }
  } catch (err) {
    if (err instanceof ExplicitProviderAuthorizationRequiredError) throw err;
  }

  // Check explicit environment allowlist
  const envAllow = (process.env.MOONREEL_AUTHORIZED_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (envAllow.includes(norm) || envAllow.includes(norm.split(":")[0]!)) {
    return;
  }

  throw new ExplicitProviderAuthorizationRequiredError(
    norm,
    "provider is neither granted in sec_provider_authorizations nor listed in MOONREEL_AUTHORIZED_PROVIDERS",
  );
}

// ============================================================================
// 7. MAGIC-BYTE UPLOAD VALIDATION & STREAMING BYTE-SIZE ENFORCEMENT
// ============================================================================

export function validateMediaMagicBytes(
  header: Buffer,
  expectedCategory: "image" | "video" | "audio",
): { valid: boolean; detectedFormat: string; reason: string } {
  if (header.length < 12) {
    return { valid: false, detectedFormat: "truncated", reason: "File header shorter than 12 bytes." };
  }

  const asciiPrefix = header.subarray(0, Math.min(256, header.length)).toString("utf8").trimStart();
  if (/^(<!doctype|<html|<script|<svg|<\?xml)/i.test(asciiPrefix)) {
    return {
      valid: false,
      detectedFormat: "html_or_svg_script",
      reason: "Executable HTML/XML/SVG text payload disguised as binary media is strictly prohibited.",
    };
  }

  if (expectedCategory === "image") {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47
    ) {
      return { valid: true, detectedFormat: "png", reason: "Valid PNG magic bytes" };
    }
    // JPEG: FF D8 FF
    if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
      return { valid: true, detectedFormat: "jpeg", reason: "Valid JPEG magic bytes" };
    }
    // WebP: RIFF....WEBP
    if (
      header.subarray(0, 4).toString("latin1") === "RIFF" &&
      header.subarray(8, 12).toString("latin1") === "WEBP"
    ) {
      return { valid: true, detectedFormat: "webp", reason: "Valid WebP magic bytes" };
    }
    // AVIF / HEIC: ....ftyp(avif|avis|heic|heix|mif1)
    if (
      header.subarray(4, 8).toString("latin1") === "ftyp" &&
      /^(avif|avis|heic|heix|mif1)/i.test(header.subarray(8, 12).toString("latin1"))
    ) {
      return { valid: true, detectedFormat: "avif_heif", reason: "Valid AVIF/HEIF magic bytes" };
    }
    return { valid: false, detectedFormat: "unknown", reason: "Header does not match PNG, JPEG, WebP, or AVIF/HEIF magic bytes." };
  }

  if (expectedCategory === "video") {
    // ISO-BMFF (MP4 / MOV / M4V): bytes 4..8 === 'ftyp'
    if (header.subarray(4, 8).toString("latin1") === "ftyp") {
      return { valid: true, detectedFormat: "mp4_isobmff", reason: "Valid ISO-BMFF ftyp video container" };
    }
    // WebM / MKV (EBML): 1A 45 DF A3
    if (
      header[0] === 0x1a &&
      header[1] === 0x45 &&
      header[2] === 0xdf &&
      header[3] === 0xa3
    ) {
      return { valid: true, detectedFormat: "ebml_webm_mkv", reason: "Valid EBML WebM/MKV container" };
    }
    return { valid: false, detectedFormat: "unknown", reason: "Header does not match MP4/MOV (ftyp) or WebM/MKV (EBML) magic bytes." };
  }

  // Audio: WAV (RIFF....WAVE), MP3 (ID3 or FF Ex/Fx sync), OGG (OggS), FLAC (fLaC), M4A (....ftyp)
  if (
    header.subarray(0, 4).toString("latin1") === "RIFF" &&
    header.subarray(8, 12).toString("latin1") === "WAVE"
  ) {
    return { valid: true, detectedFormat: "wav", reason: "Valid RIFF WAVE header" };
  }
  if (header.subarray(0, 3).toString("latin1") === "ID3" || (header[0] === 0xff && (header[1]! & 0xe0) === 0xe0)) {
    return { valid: true, detectedFormat: "mp3_aac", reason: "Valid ID3 / MPEG audio frame sync" };
  }
  if (header.subarray(0, 4).toString("latin1") === "OggS") {
    return { valid: true, detectedFormat: "ogg", reason: "Valid OggS container" };
  }
  if (header.subarray(0, 4).toString("latin1") === "fLaC") {
    return { valid: true, detectedFormat: "flac", reason: "Valid FLAC stream" };
  }
  if (header.subarray(4, 8).toString("latin1") === "ftyp") {
    return { valid: true, detectedFormat: "m4a_mp4", reason: "Valid ISO-BMFF audio container" };
  }

  return { valid: false, detectedFormat: "unknown", reason: "Header does not match WAV, MP3, OGG, FLAC, or M4A magic bytes." };
}

/**
 * Reads a Web `ReadableStream` into memory with incremental streaming byte-limit enforcement
 * (defeating missing or spoofed `Content-Length` headers!).
 */
export async function readBoundedRequestBuffer(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Buffer> {
  if (!body) {
    throw new SecurityError(400, "EMPTY_BODY", "Request body is empty.");
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel("STREAM_SIZE_LIMIT_EXCEEDED").catch(() => {});
          throw new SecurityError(
            413,
            "STREAM_SIZE_LIMIT_EXCEEDED",
            `Streaming upload exceeded maximum allowed size (${maxBytes} bytes).`,
          );
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) {
    throw new SecurityError(400, "EMPTY_BODY", "Uploaded stream contained 0 bytes.");
  }
  return Buffer.concat(chunks);
}

/**
 * Streams a large media upload directly to disk while inspecting the first 256 magic bytes AND
 * enforcing a hard incremental streaming byte cap (`maxBytes`), deleting partial files on any violation.
 */
export async function streamValidatedUploadToDisk(params: {
  body: ReadableStream<Uint8Array> | null;
  destAbsPath: string;
  maxBytes: number;
  expectedCategory: "video" | "audio" | "image";
}): Promise<{ bytesWritten: number; detectedFormat: string }> {
  if (!params.body) {
    throw new SecurityError(400, "EMPTY_BODY", "Request stream body is missing.");
  }
  await mkdir(path.dirname(params.destAbsPath), { recursive: true });

  let received = 0;
  let headerBuf = Buffer.alloc(0);
  let headerChecked = false;
  let detectedFormat = "unknown";

  const validatorTransform = new Transform({
    transform(chunk: Buffer, _enc, done) {
      received += chunk.byteLength;
      if (received > params.maxBytes) {
        done(
          new SecurityError(
            413,
            "STREAM_SIZE_LIMIT_EXCEEDED",
            `Upload stream exceeded ${params.maxBytes} byte limit.`,
          ),
        );
        return;
      }
      if (!headerChecked) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        if (headerBuf.length >= 32) {
          const magic = validateMediaMagicBytes(headerBuf, params.expectedCategory);
          if (!magic.valid) {
            done(new SecurityError(415, "INVALID_MEDIA_MAGIC_BYTES", magic.reason));
            return;
          }
          detectedFormat = magic.detectedFormat;
          headerChecked = true;
        }
      }
      done(null, chunk);
    },
    flush(done) {
      if (received === 0) {
        done(new SecurityError(400, "EMPTY_BODY", "Uploaded file is empty."));
        return;
      }
      if (!headerChecked) {
        const magic = validateMediaMagicBytes(headerBuf, params.expectedCategory);
        if (!magic.valid) {
          done(new SecurityError(415, "INVALID_MEDIA_MAGIC_BYTES", magic.reason));
          return;
        }
        detectedFormat = magic.detectedFormat;
      }
      done();
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(params.body as unknown as WebReadableStream),
      validatorTransform,
      createWriteStream(params.destAbsPath),
    );
    return { bytesWritten: received, detectedFormat };
  } catch (err) {
    await rm(params.destAbsPath, { force: true }).catch(() => {});
    throw err;
  }
}

// ============================================================================
// 8. DEPENDENCY VERSION PINNING AUDITOR
// ============================================================================

export function auditPackageJsonVersionPinning(packageJsonPath: string): {
  pinned: boolean;
  totalPackages: number;
  unpinnedPackages: Array<{ section: string; name: string; specifier: string }>;
} {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const EXACT_SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
  const unpinned: Array<{ section: string; name: string; specifier: string }> = [];
  let total = 0;

  for (const section of ["dependencies", "devDependencies"] as const) {
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      total += 1;
      if (!EXACT_SEMVER_REGEX.test(spec.trim())) {
        unpinned.push({ section, name, specifier: spec });
      }
    }
  }

  return {
    pinned: unpinned.length === 0 && total > 0,
    totalPackages: total,
    unpinnedPackages: unpinned,
  };
}
