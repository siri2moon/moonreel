import crypto from "node:crypto";

// Login sessions, shared by the proxy (which gates every page and API route) and the API
// helpers in ./index.ts. Kept free of database and Next.js imports so the proxy stays light.

export type SecurityRole = "OWNER" | "EDITOR" | "VIEWER" | "ANONYMOUS";

export const OWNER_SESSION_COOKIE = "moonreel_owner_session";
export const CSRF_COOKIE_NAME = "moonreel_csrf";

const SESSION_ROLES: ReadonlySet<SecurityRole> = new Set(["OWNER", "EDITOR", "VIEWER"]);

// Used only when no token is configured at all, so sessions never verify across restarts.
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString("hex");

/**
 * Login is opt-in: it is enforced once MOONREEL_OWNER_TOKEN is set. MOONREEL_SECURITY_ENFORCE_AUTH
 * ("true" / "false") overrides that either way.
 */
export function isSecurityAuthEnforced(): boolean {
  const flag = process.env.MOONREEL_SECURITY_ENFORCE_AUTH?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return Boolean(process.env.MOONREEL_OWNER_TOKEN?.trim());
}

/** MOONREEL_SESSION_SECRET, else a key derived from the owner token, never a fixed string. */
export function getSessionSigningSecret(): string {
  const explicit = process.env.MOONREEL_SESSION_SECRET?.trim();
  if (explicit) return explicit;
  const ownerToken = process.env.MOONREEL_OWNER_TOKEN?.trim();
  if (ownerToken) {
    return crypto.createHmac("sha256", ownerToken).update("moonreel-session-signing-v1").digest("hex");
  }
  return EPHEMERAL_SECRET;
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) {
    // Still compare something so a length mismatch takes about as long as a content mismatch.
    const dummy = Buffer.alloc(32);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function mintSignedSessionToken(params: {
  actorId: string;
  role: SecurityRole;
  ttlSeconds?: number;
}): { sessionToken: string; csrfToken: string; expiresAtUnix: number } {
  const csrfToken = crypto.randomBytes(24).toString("hex");
  const expiresAtUnix = Math.floor(Date.now() / 1000) + (params.ttlSeconds ?? 8 * 3600);
  const payloadB64 = Buffer.from(
    JSON.stringify({ sub: params.actorId, role: params.role, csrf: csrfToken, exp: expiresAtUnix }),
    "utf8",
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", getSessionSigningSecret()).update(payloadB64).digest("base64url");
  return { sessionToken: `${payloadB64}.${sig}`, csrfToken, expiresAtUnix };
}

export function verifySignedSessionToken(token: string): {
  valid: boolean;
  actorId?: string;
  role?: SecurityRole;
  csrf?: string;
} {
  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };
  const [payloadB64, providedSig] = parts as [string, string];
  const expectedSig = crypto.createHmac("sha256", getSessionSigningSecret()).update(payloadB64).digest("base64url");
  if (!timingSafeStringEqual(providedSig, expectedSig)) return { valid: false };
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      sub?: string;
      role?: SecurityRole;
      csrf?: string;
      exp?: number;
    };
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return { valid: false };
    if (!parsed.role || !SESSION_ROLES.has(parsed.role)) return { valid: false };
    return { valid: true, actorId: parsed.sub || "owner", role: parsed.role, csrf: parsed.csrf };
  } catch {
    return { valid: false };
  }
}

/** The role a bearer token (or x-moonreel-owner-key header) grants, or null when it matches none. */
export function roleForBearerToken(candidate: string): Exclude<SecurityRole, "ANONYMOUS"> | null {
  const tokens: Array<[string | undefined, Exclude<SecurityRole, "ANONYMOUS">]> = [
    [process.env.MOONREEL_OWNER_TOKEN, "OWNER"],
    [process.env.MOONREEL_EDITOR_TOKEN, "EDITOR"],
    [process.env.MOONREEL_VIEWER_TOKEN, "VIEWER"],
  ];
  for (const [token, role] of tokens) {
    const configured = token?.trim();
    if (configured && timingSafeStringEqual(candidate, configured)) return role;
  }
  return null;
}

export function bearerTokenOf(headers: Headers): string {
  const match = (headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? headers.get("x-moonreel-owner-key")?.trim() ?? "";
}

/** True when the request carries a valid bearer token or login cookie. Used by the proxy. */
export function hasValidCredential(headers: Headers): boolean {
  const bearer = bearerTokenOf(headers);
  if (bearer) return roleForBearerToken(bearer) !== null;
  const session = parseCookies(headers.get("cookie"))[OWNER_SESSION_COOKIE];
  return session ? verifySignedSessionToken(session).valid : false;
}
