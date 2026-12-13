import crypto from "node:crypto";
import path from "node:path";
import { NextResponse } from "next/server";
import { inspectOsSandboxIsolationCapability } from "@/lib/director/code-sandbox-engine";
import {
  CSRF_COOKIE_NAME,
  OWNER_SESSION_COOKIE,
  SecurityError,
  auditPackageJsonVersionPinning,
  authenticateRequest,
  checkRateLimit,
  enforceApiRouteSecurity,
  extractClientRateKey,
  grantOwnerProviderAuthorization,
  isSecurityAuthEnforced,
  mintSignedAssetAccessToken,
  mintSignedSessionToken,
  recordSecurityAuditEvent,
  redactSecretsFromText,
  revokeOwnerProviderAuthorization,
  validateCredentialStrength,
} from "@/lib/security";

export async function GET(request: Request) {
  const principal = authenticateRequest(request);
  const pkgAudit = auditPackageJsonVersionPinning(path.resolve(process.cwd(), "package.json"));
  const sandboxCap = inspectOsSandboxIsolationCapability();

  return NextResponse.json({
    ok: true,
    authEnforced: isSecurityAuthEnforced(),
    principal: {
      authenticated: principal.authenticated,
      actorId: principal.actorId,
      role: principal.role,
      authMethod: principal.authMethod,
    },
    securityPosture: {
      dependencyVersionsPinned: pkgAudit.pinned,
      totalPinnedPackages: pkgAudit.totalPackages,
      sandboxIsolation: sandboxCap,
      ownerTokenStrong: validateCredentialStrength(process.env.MOONREEL_OWNER_TOKEN).strong,
    },
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "login");

    if (action === "login") {
      const prelim = authenticateRequest(request);
      const rl = checkRateLimit({
        clientKey: extractClientRateKey(request, prelim),
        tier: "auth",
      });
      if (!rl.allowed) {
        return NextResponse.json(
          { ok: false, errorCode: "RATE_LIMIT_EXCEEDED", error: "Too many authentication attempts." },
          { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
        );
      }

      const configuredToken = process.env.MOONREEL_OWNER_TOKEN?.trim() ?? "";
      const submittedToken = String(body.ownerToken ?? "").trim();
      const strength = validateCredentialStrength(configuredToken, 24);
      if (!strength.strong) {
        return NextResponse.json(
          {
            ok: false,
            errorCode: "WEAK_SERVER_CREDENTIAL",
            error: `MOONREEL_OWNER_TOKEN must be configured to a strong secret (>=24 chars): ${strength.reason}`,
          },
          { status: 500 },
        );
      }

      const bufA = Buffer.from(submittedToken, "utf8");
      const bufB = Buffer.from(configuredToken, "utf8");
      const valid =
        bufA.length === bufB.length && bufA.length > 0 && crypto.timingSafeEqual(bufA, bufB);

      if (!valid) {
        await recordSecurityAuditEvent({
          category: "AUTHN",
          eventCode: "OWNER_LOGIN_FAILED",
          severity: "WARN",
          allowed: false,
          reason: "Invalid owner token submitted to /api/auth/session.",
        });
        return NextResponse.json(
          { ok: false, errorCode: "INVALID_CREDENTIALS", error: "Invalid owner authentication token." },
          { status: 401 },
        );
      }

      const minted = mintSignedSessionToken({ actorId: "studio-owner", role: "OWNER" });
      await recordSecurityAuditEvent({
        category: "AUTHN",
        eventCode: "OWNER_LOGIN_SUCCEEDED",
        severity: "INFO",
        actorId: "studio-owner",
        actorRole: "OWNER",
        allowed: true,
        reason: "Minted signed HttpOnly owner session cookie.",
      });

      const res = NextResponse.json({
        ok: true,
        role: "OWNER",
        csrfToken: minted.csrfToken,
        expiresAtUnix: minted.expiresAtUnix,
      });
      res.cookies.set(OWNER_SESSION_COOKIE, minted.sessionToken, {
        httpOnly: true,
        sameSite: "strict",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 8 * 3600,
      });
      res.cookies.set(CSRF_COOKIE_NAME, minted.csrfToken, {
        httpOnly: false,
        sameSite: "strict",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 8 * 3600,
      });
      return res;
    }

    if (action === "grant_provider") {
      const gate = await enforceApiRouteSecurity(request, {
        permission: "provider:authorize",
        tier: "auth",
        targetResource: `provider:${String(body.providerId ?? "")}`,
      });
      if (gate.errorResponse) return gate.errorResponse;

      await grantOwnerProviderAuthorization({
        principal: gate.principal,
        providerId: String(body.providerId ?? ""),
        isPaidOrExternal: body.isPaidOrExternal !== false,
        allowedOperations: Array.isArray(body.allowedOperations)
          ? body.allowedOperations.map(String)
          : undefined,
      });
      return NextResponse.json({ ok: true, providerId: String(body.providerId ?? "") });
    }

    if (action === "revoke_provider") {
      const gate = await enforceApiRouteSecurity(request, {
        permission: "provider:authorize",
        tier: "auth",
        targetResource: `provider:${String(body.providerId ?? "")}`,
      });
      if (gate.errorResponse) return gate.errorResponse;

      await revokeOwnerProviderAuthorization(gate.principal, String(body.providerId ?? ""));
      return NextResponse.json({ ok: true, revoked: true, providerId: String(body.providerId ?? "") });
    }

    if (action === "sign_asset_url") {
      const gate = await enforceApiRouteSecurity(request, {
        permission: "asset:read",
        tier: "api",
      });
      if (gate.errorResponse) return gate.errorResponse;
      const storageKey = String(body.storageKey ?? "");
      const token = mintSignedAssetAccessToken({
        storageKey,
        ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : 900,
      });
      return NextResponse.json({ ok: true, token });
    }

    return NextResponse.json({ ok: false, error: `Unknown auth action '${action}'` }, { status: 400 });
  } catch (err) {
    const status = err instanceof SecurityError ? err.statusCode : 400;
    return NextResponse.json(
      { ok: false, error: redactSecretsFromText(err instanceof Error ? err.message : String(err)) },
      { status },
    );
  }
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true, loggedOut: true });
  res.cookies.delete(OWNER_SESSION_COOKIE);
  res.cookies.delete(CSRF_COOKIE_NAME);
  return res;
}
