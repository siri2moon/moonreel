/**
 * Reference Input Validation, DRM / Platform Restriction Guard & Safe Ingestion (+ )
 *
 * Strictly enforces:
 *  - Never bypass DRM, platform restrictions, or authentication requirements.
 *  - Blocks SSRF across Hop 0 AND every HTTP redirect hop (`MAX_SAFE_REDIRECTS = 5`).
 *  - Mitigates DNS Rebinding TOCTOU by pinning the resolved public unicast IP at the socket layer.
 *  - Enforces hard streaming media byte limits (`maxBytes`) and container magic-byte verification.
 *  - Provides an explicit local upload fallback (`localUploadFallbackRequired: true`)
 *    whenever direct public URL ingestion is unavailable or restricted.
 */
import path from "node:path";
import { validateMediaMagicBytes } from "@/lib/security";
import {
  fetchWithPinnedDnsAndSafeRedirects,
  isPrivateOrReservedIpAddress,
  validateAndPinPublicUrl,
  type DnsResolverFn,
  type SafeUrlPolicyOptions,
} from "@/lib/security/network-guard";

export const ALLOWED_VIDEO_EXTENSIONS = [".mp4", ".mov", ".webm", ".mkv", ".m4v"] as const;
export const MAX_REFERENCE_VIDEO_BYTES = 512 * 1024 * 1024; // 512 MB safe local/public cap

const RESTRICTED_PLATFORM_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "tiktok.com",
  "douyin.com",
  "instagram.com",
  "facebook.com",
  "fb.watch",
  "netflix.com",
  "disneyplus.com",
  "primevideo.com",
  "hulu.com",
  "bilibili.com",
  "vimeo.com",
  "patreon.com",
  "onlyfans.com",
];

const DRM_EXTENSIONS_OR_TOKENS = [".mpd", ".ism", "widevine", "playready", "fairplay", "drm"];

const GOOGLE_AGENT_UA =
  "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)";

export interface PublicUrlCheckResult {
  allowed: boolean;
  localUploadFallbackRequired: boolean;
  pinnedIp?: string;
  reasonCode?:
    | "INVALID_URL"
    | "UNSUPPORTED_PROTOCOL"
    | "PRIVATE_NETWORK_BLOCKED"
    | "PLATFORM_RESTRICTION"
    | "DRM_PROTECTED"
    | "AUTH_REQUIRED"
    | "REDIRECT_LIMIT_EXCEEDED"
    | "STREAM_SIZE_EXCEEDED"
    | "NOT_DIRECT_VIDEO"
    | "FETCH_UNAVAILABLE";
  messageEn: string;
  messageVi: string;
}

export function isPrivateIpAddress(ip: string): boolean {
  return isPrivateOrReservedIpAddress(ip);
}

function buildVideoUrlPolicy(dnsResolver?: DnsResolverFn): SafeUrlPolicyOptions {
  return {
    restrictedDomains: RESTRICTED_PLATFORM_DOMAINS,
    forbiddenTokens: DRM_EXTENSIONS_OR_TOKENS,
    dnsResolver,
  };
}

export async function validatePublicVideoUrl(
  rawUrl: string,
  opts?: { dnsResolver?: DnsResolverFn },
): Promise<PublicUrlCheckResult> {
  const outcome = await validateAndPinPublicUrl(rawUrl, buildVideoUrlPolicy(opts?.dnsResolver));
  if (!outcome.allowed) {
    return {
      allowed: false,
      localUploadFallbackRequired: true,
      reasonCode: outcome.reasonCode ?? "PRIVATE_NETWORK_BLOCKED",
      messageEn: `${outcome.reason} Please upload an authorized local MP4 file instead.`,
      messageVi: `Từ chối truy cập URL (${outcome.reason}). Vui lòng tải tệp video MP4 hợp lệ trực tiếp từ máy.`,
    };
  }
  return {
    allowed: true,
    localUploadFallbackRequired: false,
    pinnedIp: outcome.pinnedTarget?.pinnedIp,
    messageEn: "Authorized public URL passed SSRF & DNS-pinning pre-flight checks.",
    messageVi: "Liên kết video công khai hợp lệ và đã khóa IP an toàn.",
  };
}

export async function downloadAuthorizedPublicVideo(
  rawUrl: string,
  opts?: {
    maxBytes?: number;
    dnsResolver?: DnsResolverFn;
    customHopTransport?: Parameters<typeof fetchWithPinnedDnsAndSafeRedirects>[0]["customHopTransport"];
  },
): Promise<
  | {
      ok: true;
      buffer: Buffer;
      filename: string;
      pinnedIpChain: string[];
    }
  | {
      ok: false;
      check: PublicUrlCheckResult;
    }
> {
  const maxBytes = opts?.maxBytes ?? MAX_REFERENCE_VIDEO_BYTES;
  const fetched = await fetchWithPinnedDnsAndSafeRedirects({
    url: rawUrl,
    maxBytes,
    timeoutMs: 30_000,
    headers: {
      "User-Agent": GOOGLE_AGENT_UA,
      Accept: "video/*,application/octet-stream;q=0.8",
    },
    policy: buildVideoUrlPolicy(opts?.dnsResolver),
    customHopTransport: opts?.customHopTransport,
  });

  if (fetched.statusCode === 401 || fetched.statusCode === 403) {
    return {
      ok: false,
      check: {
        allowed: false,
        localUploadFallbackRequired: true,
        reasonCode: "AUTH_REQUIRED",
        messageEn: `Remote server returned HTTP ${fetched.statusCode} (authentication/access restriction). MoonReel never bypasses access controls; please upload an authorized local file.`,
        messageVi: `Máy chủ trả về HTTP ${fetched.statusCode} (yêu cầu xác thực). MoonReel không vượt rào truy cập; vui lòng tải tệp hợp lệ từ máy.`,
      },
    };
  }

  if (!fetched.ok) {
    const code = fetched.failureCode ?? "FETCH_UNAVAILABLE";
    return {
      ok: false,
      check: {
        allowed: false,
        localUploadFallbackRequired: true,
        reasonCode: code,
        messageEn: `Direct URL download blocked or unavailable (${fetched.failureReason ?? `HTTP ${fetched.statusCode}`}). Use Local Upload instead.`,
        messageVi: `Không thể tải từ URL (${fetched.failureReason ?? `HTTP ${fetched.statusCode}`}). Vui lòng dùng tính năng Tải tệp từ máy.`,
      },
    };
  }

  const rawCt = fetched.headers["content-type"];
  const ct = (Array.isArray(rawCt) ? rawCt[0] ?? "" : rawCt ?? "").toLowerCase();
  const urlExt = path.extname(new URL(fetched.finalUrl || rawUrl).pathname).toLowerCase();
  const isDirectVideo =
    ct.startsWith("video/") ||
    ct === "application/octet-stream" ||
    (ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(urlExt);

  if (ct.includes("text/html") || ct.includes("mpegurl") || ct.includes("dash+xml") || !isDirectVideo) {
    return {
      ok: false,
      check: {
        allowed: false,
        localUploadFallbackRequired: true,
        reasonCode: ct.includes("dash+xml") ? "DRM_PROTECTED" : "NOT_DIRECT_VIDEO",
        messageEn: `URL returned '${ct || "non-video content"}' instead of a direct video file. Please upload a local MP4/WebM/MOV file.`,
        messageVi: `Liên kết trả về '${ct || "trang web"}' thay vì tệp video trực tiếp. Vui lòng tải tệp MP4/WebM/MOV từ máy lên.`,
      },
    };
  }

  const buf = fetched.body;
  if (buf.subarray(0, 256).toString("utf8").includes("#EXT-X-KEY")) {
    return {
      ok: false,
      check: {
        allowed: false,
        localUploadFallbackRequired: true,
        reasonCode: "DRM_PROTECTED",
        messageEn: "Encrypted HLS stream (#EXT-X-KEY) detected and refused. Use an unencrypted authorized local MP4.",
        messageVi: "Phát hiện luồng HLS mã hóa (#EXT-X-KEY), hệ thống từ chối xử lý. Vui lòng dùng tệp MP4 cục bộ hợp pháp.",
      },
    };
  }

  const magic = validateMediaMagicBytes(buf, "video");
  if (!magic.valid) {
    return {
      ok: false,
      check: {
        allowed: false,
        localUploadFallbackRequired: true,
        reasonCode: "NOT_DIRECT_VIDEO",
        messageEn: `Downloaded payload failed binary video container signature check (${magic.reason}).`,
        messageVi: `Tệp tải về không có chữ ký container video hợp lệ (${magic.reason}).`,
      },
    };
  }

  const cleanExt = (ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(urlExt) ? urlExt : ".mp4";
  const baseName =
    path.basename(new URL(fetched.finalUrl || rawUrl).pathname, urlExt).replace(/[^a-zA-Z0-9_-]+/g, "-") ||
    "public-reference";
  return {
    ok: true,
    buffer: buf,
    filename: `${baseName}${cleanExt}`,
    pinnedIpChain: fetched.pinnedIpChain,
  };
}
