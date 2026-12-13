import { NextResponse, type NextRequest } from "next/server";
import { hasLocale, LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { hasValidCredential, isSecurityAuthEnforced } from "@/lib/security/session";

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "same-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return response;
}

// Reachable without logging in, so the login page can work and health checks keep running.
const PUBLIC_API = new Set(["/api/auth/session", "/api/health"]);

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_API.has(pathname)) return true;
  const segments = pathname.split("/").filter(Boolean);
  const page = hasLocale(segments[0]) ? segments.slice(1) : segments;
  return page.length === 1 && page[0] === "login";
}

// Login is opt-in (MOONREEL_OWNER_TOKEN). When it is on, every page, server action and API route
// needs a session cookie or a bearer token; media under /api/files checks its own access.
function requireLogin(request: NextRequest): NextResponse | null {
  const { pathname, search } = request.nextUrl;
  if (!isSecurityAuthEnforced() || isPublicPath(pathname) || hasValidCredential(request.headers)) {
    return null;
  }
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ ok: false, error: "Login required" }, { status: 401 });
  }
  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(login);
}

// URLs stay locale-free (/projects/123); the proxy rewrites them to app/[lang]
// using the saved choice or the browser's Accept-Language, falling back to English.
// Already-localized paths (/vi, /en, /vi/...) pass straight through: rewriting them again
// would loop.
export function proxy(request: NextRequest) {
  const blocked = requireLogin(request);
  if (blocked) return applySecurityHeaders(blocked);

  const { pathname } = request.nextUrl;
  const firstSegment = pathname.split("/")[1] ?? "";
  if (firstSegment === "api" || hasLocale(firstSegment)) {
    return applySecurityHeaders(NextResponse.next());
  }
  const locale = resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value, request.headers.get("accept-language"));
  const url = request.nextUrl.clone();
  url.pathname = `/${locale}${pathname === "/" ? "" : pathname}`;
  return applySecurityHeaders(NextResponse.rewrite(url));
}

export const config = {
  // Everything except Next internals and files with an extension (icon.svg, media under /api/files…).
  matcher: ["/((?!_next|.*\\..*).*)"],
};
