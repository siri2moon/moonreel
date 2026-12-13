import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/**
 * MULTI-REDIRECT SSRF, DNS-REBINDING PINNED-SOCKET & STREAMING LIMIT GUARD
 *
 * Eliminates two classic SSRF bypasses:
 *   1. Redirect SSRF (`fetch(..., { redirect: "follow" })`):
 *      Uses manual hop-by-hop redirect resolution (`MAX_SAFE_REDIRECTS = 5`), re-validating
 *      protocol, credentials, hostname policy, DRM policy, and DNS IP ranges on EVERY redirect hop!
 *   2. DNS Rebinding TOCTOU (`TTL=0` returning public IP on check #1 and `127.0.0.1` on check #2):
 *      Resolves DNS ONCE per hop, verifies ALL returned A/AAAA records are public unicast IPs,
 *      and pins the actual `http.request` / `https.request` TCP/TLS socket `lookup` callback
 *      directly to the validated IP (preserving TLS SNI `servername` and HTTP `Host` header)
 *      so NO second DNS query ever occurs!
 */

export const MAX_SAFE_REDIRECTS = 5;

export type DnsLookupRecord = { address: string; family: 4 | 6 };
export type DnsResolverFn = (hostname: string) => Promise<DnsLookupRecord[]>;

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

/**
 * Comprehensive RFC 1918 / RFC 4193 / RFC 6598 (CGNAT) / RFC 3927 (Link-Local & Cloud Metadata) /
 * Loopback / Multicast / IPv4-mapped-IPv6 (decimal AND hex forms) private-address detector.
 */
export function isPrivateOrReservedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0]!;

  const v4 = parseIpv4Octets(ip);
  if (v4) {
    const [a, b, c] = v4;
    if (a === 0) return true; // 0.0.0.0/8 "this network"
    if (a === 10) return true; // 10.0.0.0/8 RFC 1918
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / cloud internal
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud IMDS (169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 & 192.0.2.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // Multicast (224.0.0.0/4) & Reserved (240.0.0.0/4)
    return false;
  }

  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === "::1" || norm === "::" || norm === "0:0:0:0:0:0:0:1" || norm === "0:0:0:0:0:0:0:0") {
      return true;
    }
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    if (/^(fc|fd|fe[89ab]|ff)/i.test(norm)) return true;
    // Documentation 2001:db8::/32
    if (norm.startsWith("2001:db8:") || norm.startsWith("2001:0db8:")) return true;

    // Dotted IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254
    const dottedMatch = norm.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dottedMatch?.[1]) {
      return isPrivateOrReservedIpAddress(dottedMatch[1]);
    }

    // Hex IPv4-mapped IPv6 e.g. ::ffff:7f00:1 or 0:0:0:0:0:ffff:a9fe:a9fe
    const hexMatch = norm.match(/(?:^|:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch?.[1] && hexMatch?.[2]) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      const reconstructed = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIpAddress(reconstructed);
    }

    return false;
  }

  // Invalid IP strings fail closed!
  return true;
}

export async function defaultSystemDnsResolver(hostname: string): Promise<DnsLookupRecord[]> {
  const rows = await dns.lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({
    address: r.address,
    family: (r.family === 6 ? 6 : 4) as 4 | 6,
  }));
}

export interface ValidatedPinnedTarget {
  url: URL;
  pinnedIp: string;
  pinnedFamily: 4 | 6;
}

export interface SafeUrlPolicyOptions {
  restrictedDomains?: readonly string[];
  forbiddenTokens?: readonly string[];
  dnsResolver?: DnsResolverFn;
}

export type SafeUrlFailureCode =
  | "INVALID_URL"
  | "UNSUPPORTED_PROTOCOL"
  | "AUTH_REQUIRED"
  | "PRIVATE_NETWORK_BLOCKED"
  | "PLATFORM_RESTRICTION"
  | "DRM_PROTECTED"
  | "REDIRECT_LIMIT_EXCEEDED"
  | "STREAM_SIZE_EXCEEDED"
  | "FETCH_UNAVAILABLE";

export interface SafeUrlValidationOutcome {
  allowed: boolean;
  reasonCode?: SafeUrlFailureCode;
  reason: string;
  pinnedTarget?: ValidatedPinnedTarget;
}

export async function validateAndPinPublicUrl(
  rawUrl: string,
  options: SafeUrlPolicyOptions = {},
): Promise<SafeUrlValidationOutcome> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, reasonCode: "INVALID_URL", reason: "Malformed URL syntax." };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      allowed: false,
      reasonCode: "UNSUPPORTED_PROTOCOL",
      reason: `Unsupported protocol '${parsed.protocol}'. Only direct HTTP/HTTPS URLs are permitted.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      reasonCode: "AUTH_REQUIRED",
      reason: "Credentialed URLs (username/password in URL) are rejected.",
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".nip.io") ||
    host.endsWith(".sslip.io") ||
    host === "metadata.google.internal"
  ) {
    return {
      allowed: false,
      reasonCode: "PRIVATE_NETWORK_BLOCKED",
      reason: `Internal or loopback hostname '${host}' is blocked by SSRF policy.`,
    };
  }

  if (
    options.restrictedDomains?.some((d) => host === d || host.endsWith(`.${d}`))
  ) {
    return {
      allowed: false,
      reasonCode: "PLATFORM_RESTRICTION",
      reason: `Domain '${host}' is restricted by platform policy.`,
    };
  }

  const lowerPathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();
  if (options.forbiddenTokens?.some((tok) => lowerPathAndQuery.includes(tok))) {
    return {
      allowed: false,
      reasonCode: "DRM_PROTECTED",
      reason: "DRM-protected stream token detected and refused.",
    };
  }

  const ipVer = net.isIP(host);
  if (ipVer === 4 || ipVer === 6) {
    if (isPrivateOrReservedIpAddress(host)) {
      return {
        allowed: false,
        reasonCode: "PRIVATE_NETWORK_BLOCKED",
        reason: `Literal private/reserved IP '${host}' blocked by SSRF policy.`,
      };
    }
    return {
      allowed: true,
      reason: "Validated public literal IP.",
      pinnedTarget: {
        url: parsed,
        pinnedIp: host,
        pinnedFamily: ipVer,
      },
    };
  }

  const resolver = options.dnsResolver ?? defaultSystemDnsResolver;
  let records: DnsLookupRecord[];
  try {
    records = await resolver(host);
  } catch (err) {
    return {
      allowed: false,
      reasonCode: "FETCH_UNAVAILABLE",
      reason: `DNS resolution failed for '${host}': ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!records || records.length === 0) {
    return {
      allowed: false,
      reasonCode: "PRIVATE_NETWORK_BLOCKED",
      reason: `DNS returned zero addresses for '${host}'.`,
    };
  }

  // Every returned A/AAAA record must be public unicast (blocks mixed public+private DNS answers!)
  for (const rec of records) {
    if (isPrivateOrReservedIpAddress(rec.address)) {
      return {
        allowed: false,
        reasonCode: "PRIVATE_NETWORK_BLOCKED",
        reason: `Host '${host}' resolved to private/reserved IP '${rec.address}' (SSRF / DNS rebinding blocked).`,
      };
    }
  }

  const chosen = records[0]!;
  return {
    allowed: true,
    reason: `Validated & pinned '${host}' -> ${chosen.address}`,
    pinnedTarget: {
      url: parsed,
      pinnedIp: chosen.address,
      pinnedFamily: chosen.family,
    },
  };
}

interface SingleHopResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function requestSinglePinnedHop(params: {
  target: ValidatedPinnedTarget;
  headers: Record<string, string>;
  maxBytes: number;
  timeoutMs: number;
  method?: "GET" | "POST";
  requestBody?: Buffer;
}): Promise<SingleHopResponse> {
  const { target, headers, maxBytes, timeoutMs } = params;
  const isHttps = target.url.protocol === "https:";
  const transport = isHttps ? https : http;
  const hostWithoutBrackets = target.url.hostname.replace(/^\[|\]$/g, "");

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        protocol: target.url.protocol,
        hostname: hostWithoutBrackets,
        port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
        path: `${target.url.pathname}${target.url.search}`,
        method: params.method ?? "GET",
        headers: {
          ...headers,
          Host: target.url.host,
          ...(params.requestBody ? { "Content-Length": String(params.requestBody.byteLength) } : {}),
        },
        ...(isHttps ? { servername: net.isIP(hostWithoutBrackets) ? undefined : hostWithoutBrackets } : {}),
        // CRITICAL DNS-REBINDING PIN: Connect strictly to `target.pinnedIp` without a second DNS query!
        lookup: (_hostname, _opts, cb) => {
          cb(null, target.pinnedIp, target.pinnedFamily);
        },
        timeout: timeoutMs,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        // Do not buffer redirect bodies
        if ([301, 302, 303, 307, 308].includes(statusCode)) {
          res.resume();
          resolve({ statusCode, headers: res.headers, body: Buffer.alloc(0) });
          return;
        }

        const declaredLen = Number(res.headers["content-length"] ?? 0);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          res.destroy();
          reject(Object.assign(new Error(`Remote stream Content-Length (${declaredLen}) exceeds ${maxBytes} bytes`), { code: "STREAM_SIZE_EXCEEDED" }));
          return;
        }

        const chunks: Buffer[] = [];
        let received = 0;
        res.on("data", (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > maxBytes) {
            res.destroy();
            reject(Object.assign(new Error(`Streaming media exceeded ${maxBytes} byte limit`), { code: "STREAM_SIZE_EXCEEDED" }));
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        res.on("end", () => {
          resolve({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on("error", reject);
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Pinned request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.end(params.requestBody);
  });
}

export interface PinnedFetchResult {
  ok: boolean;
  statusCode: number;
  finalUrl: string;
  pinnedIpChain: string[];
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  failureCode?: SafeUrlFailureCode;
  failureReason?: string;
}

/**
 * Executes an outbound HTTP/HTTPS GET with:
 *   - Full SSRF + DNS-rebinding IP pinning on Hop 0 AND every subsequent redirect hop (`1..maxRedirects`),
 *   - Hard redirect count ceiling (`MAX_SAFE_REDIRECTS = 5`),
 *   - Hard streaming byte-size enforcement (`maxBytes`).
 */
export async function fetchWithPinnedDnsAndSafeRedirects(params: {
  url: string;
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  policy?: SafeUrlPolicyOptions;
  /** Optional custom hop transport solely for unit-testing multi-hop redirects & DNS rebinding deterministically offline. */
  customHopTransport?: (hop: {
    hopIndex: number;
    target: ValidatedPinnedTarget;
    maxBytes: number;
  }) => Promise<SingleHopResponse>;
}): Promise<PinnedFetchResult> {
  const maxRedirects = params.maxRedirects ?? MAX_SAFE_REDIRECTS;
  const timeoutMs = params.timeoutMs ?? 25_000;
  const headers = params.headers ?? {};
  const pinnedIpChain: string[] = [];
  let currentUrl = params.url.trim();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = await validateAndPinPublicUrl(currentUrl, params.policy);
    if (!check.allowed || !check.pinnedTarget) {
      return {
        ok: false,
        statusCode: 0,
        finalUrl: currentUrl,
        pinnedIpChain,
        headers: {},
        body: Buffer.alloc(0),
        failureCode: check.reasonCode ?? "PRIVATE_NETWORK_BLOCKED",
        failureReason: `Hop ${hop} blocked: ${check.reason}`,
      };
    }

    pinnedIpChain.push(check.pinnedTarget.pinnedIp);

    let hopRes: SingleHopResponse;
    try {
      hopRes = params.customHopTransport
        ? await params.customHopTransport({
            hopIndex: hop,
            target: check.pinnedTarget,
            maxBytes: params.maxBytes,
          })
        : await requestSinglePinnedHop({
            target: check.pinnedTarget,
            headers,
            maxBytes: params.maxBytes,
            timeoutMs,
          });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      return {
        ok: false,
        statusCode: 0,
        finalUrl: currentUrl,
        pinnedIpChain,
        headers: {},
        body: Buffer.alloc(0),
        failureCode: code === "STREAM_SIZE_EXCEEDED" ? "STREAM_SIZE_EXCEEDED" : "FETCH_UNAVAILABLE",
        failureReason: err instanceof Error ? err.message : String(err),
      };
    }

    if ([301, 302, 303, 307, 308].includes(hopRes.statusCode)) {
      if (hop === maxRedirects) {
        return {
          ok: false,
          statusCode: hopRes.statusCode,
          finalUrl: currentUrl,
          pinnedIpChain,
          headers: hopRes.headers,
          body: Buffer.alloc(0),
          failureCode: "REDIRECT_LIMIT_EXCEEDED",
          failureReason: `Exceeded maximum allowed redirect hops (${maxRedirects}).`,
        };
      }
      const rawLocation = Array.isArray(hopRes.headers.location)
        ? hopRes.headers.location[0]
        : hopRes.headers.location;
      if (!rawLocation) {
        return {
          ok: false,
          statusCode: hopRes.statusCode,
          finalUrl: currentUrl,
          pinnedIpChain,
          headers: hopRes.headers,
          body: Buffer.alloc(0),
          failureCode: "INVALID_URL",
          failureReason: `Redirect HTTP ${hopRes.statusCode} missing Location header.`,
        };
      }
      try {
        currentUrl = new URL(rawLocation, currentUrl).toString();
      } catch {
        return {
          ok: false,
          statusCode: hopRes.statusCode,
          finalUrl: currentUrl,
          pinnedIpChain,
          headers: hopRes.headers,
          body: Buffer.alloc(0),
          failureCode: "INVALID_URL",
          failureReason: `Invalid redirect Location '${rawLocation}'.`,
        };
      }
      continue;
    }

    return {
      ok: hopRes.statusCode >= 200 && hopRes.statusCode < 300,
      statusCode: hopRes.statusCode,
      finalUrl: currentUrl,
      pinnedIpChain,
      headers: hopRes.headers,
      body: hopRes.body,
    };
  }

  return {
    ok: false,
    statusCode: 0,
    finalUrl: currentUrl,
    pinnedIpChain,
    headers: {},
    body: Buffer.alloc(0),
    failureCode: "REDIRECT_LIMIT_EXCEEDED",
    failureReason: "Redirect loop terminated.",
  };
}

/**
 * Sends one bounded POST request to an SSRF-validated, DNS-pinned public endpoint.
 * Redirects are deliberately rejected so credentials and uploaded media cannot cross origins.
 */
export async function postBufferToPinnedPublicUrl(params: {
  url: string;
  body: Buffer;
  headers: Record<string, string>;
  maxResponseBytes?: number;
  timeoutMs?: number;
  policy?: SafeUrlPolicyOptions;
}): Promise<PinnedFetchResult> {
  const check = await validateAndPinPublicUrl(params.url, params.policy);
  if (!check.allowed || !check.pinnedTarget) {
    return {
      ok: false,
      statusCode: 0,
      finalUrl: params.url,
      pinnedIpChain: [],
      headers: {},
      body: Buffer.alloc(0),
      failureCode: check.reasonCode ?? "PRIVATE_NETWORK_BLOCKED",
      failureReason: check.reason,
    };
  }
  try {
    const result = await requestSinglePinnedHop({
      target: check.pinnedTarget,
      headers: params.headers,
      maxBytes: params.maxResponseBytes ?? 4 * 1024 * 1024,
      timeoutMs: params.timeoutMs ?? 120_000,
      method: "POST",
      requestBody: params.body,
    });
    if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
      return {
        ok: false,
        statusCode: result.statusCode,
        finalUrl: params.url,
        pinnedIpChain: [check.pinnedTarget.pinnedIp],
        headers: result.headers,
        body: Buffer.alloc(0),
        failureCode: "PLATFORM_RESTRICTION",
        failureReason: "Redirecting authenticated multimodal uploads is prohibited.",
      };
    }
    return {
      ok: result.statusCode >= 200 && result.statusCode < 300,
      statusCode: result.statusCode,
      finalUrl: params.url,
      pinnedIpChain: [check.pinnedTarget.pinnedIp],
      headers: result.headers,
      body: result.body,
      failureReason:
        result.statusCode >= 200 && result.statusCode < 300
          ? undefined
          : `Endpoint returned HTTP ${result.statusCode}`,
    };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    return {
      ok: false,
      statusCode: 0,
      finalUrl: params.url,
      pinnedIpChain: [check.pinnedTarget.pinnedIp],
      headers: {},
      body: Buffer.alloc(0),
      failureCode: code === "STREAM_SIZE_EXCEEDED" ? "STREAM_SIZE_EXCEEDED" : "FETCH_UNAVAILABLE",
      failureReason: err instanceof Error ? err.message : String(err),
    };
  }
}
