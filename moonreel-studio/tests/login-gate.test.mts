import "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";
import { OWNER_SESSION_COOKIE, mintSignedSessionToken } from "../src/lib/security/session";

const OWNER_TOKEN = "owner-token-for-tests-0123456789abcdef0123456789";

function request(path: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000${path}`, { headers: { "accept-language": "en", ...headers } });
}

afterEach(() => {
  delete process.env.MOONREEL_OWNER_TOKEN;
  delete process.env.MOONREEL_SECURITY_ENFORCE_AUTH;
});

test("without an owner token every page and API route stays open, as before", () => {
  const page = proxy(request("/projects/123"));
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-middleware-rewrite"), "http://localhost:3000/en/projects/123");
  assert.equal(proxy(request("/api/dna")).status, 200);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
});

test("with an owner token, pages redirect to /login and API routes answer 401", () => {
  process.env.MOONREEL_OWNER_TOKEN = OWNER_TOKEN;
  const page = proxy(request("/dna?tab=approved"));
  assert.equal(page.status, 307);
  assert.equal(page.headers.get("location"), "http://localhost:3000/login?next=%2Fdna%3Ftab%3Dapproved");
  assert.equal(proxy(request("/vi/dna")).status, 307);
  assert.equal(proxy(request("/api/dna")).status, 401);
});

test("the login page, the login API and the health check stay reachable", () => {
  process.env.MOONREEL_OWNER_TOKEN = OWNER_TOKEN;
  assert.equal(proxy(request("/login")).status, 200);
  assert.equal(proxy(request("/vi/login")).status, 200);
  assert.equal(proxy(request("/api/auth/session")).status, 200);
  assert.equal(proxy(request("/api/health")).status, 200);
  // Only the exact page is public, not anything that merely starts with "login".
  assert.equal(proxy(request("/login/../dna")).status, 307);
});

test("a signed session cookie or the bearer token lets requests through; a wrong token does not", () => {
  process.env.MOONREEL_OWNER_TOKEN = OWNER_TOKEN;
  const { sessionToken } = mintSignedSessionToken({ actorId: "studio-owner", role: "OWNER" });
  assert.equal(proxy(request("/dna", { cookie: `${OWNER_SESSION_COOKIE}=${sessionToken}` })).status, 200);
  assert.equal(proxy(request("/api/dna", { authorization: `Bearer ${OWNER_TOKEN}` })).status, 200);
  assert.equal(proxy(request("/api/dna", { authorization: "Bearer not-the-token" })).status, 401);
  assert.equal(proxy(request("/dna", { cookie: `${OWNER_SESSION_COOKIE}=forged.signature` })).status, 307);
});

test("sessions signed before the owner token changed stop working", () => {
  process.env.MOONREEL_OWNER_TOKEN = OWNER_TOKEN;
  const { sessionToken } = mintSignedSessionToken({ actorId: "studio-owner", role: "OWNER" });
  process.env.MOONREEL_OWNER_TOKEN = `${OWNER_TOKEN}-rotated`;
  assert.equal(proxy(request("/dna", { cookie: `${OWNER_SESSION_COOKIE}=${sessionToken}` })).status, 307);
});

test("MOONREEL_SECURITY_ENFORCE_AUTH=false keeps the app open even with a token set", () => {
  process.env.MOONREEL_OWNER_TOKEN = OWNER_TOKEN;
  process.env.MOONREEL_SECURITY_ENFORCE_AUTH = "false";
  assert.equal(proxy(request("/dna")).status, 200);
});
