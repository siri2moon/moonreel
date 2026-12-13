// fetch() for the app's own /api routes from the browser. When login is on, state-changing
// requests must echo the CSRF cookie in an X-CSRF-Token header; this adds it.

const CSRF_COOKIE_NAME = "moonreel_csrf";

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return fetch(input, init);
  const headers = new Headers(init.headers);
  const csrf = readCookie(CSRF_COOKIE_NAME);
  if (csrf && !headers.has("x-csrf-token")) headers.set("x-csrf-token", csrf);
  return fetch(input, { ...init, headers });
}

/** The CSRF token to send as X-CSRF-Token from code that cannot use apiFetch (XHR uploads). */
export function csrfToken(): string | null {
  return readCookie(CSRF_COOKIE_NAME);
}
