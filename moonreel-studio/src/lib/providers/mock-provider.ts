import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { MuseError, MuseRefusedError } from "./muse2api";
import type {
  ExtendedGenerationProvider,
  ExtendedImageRequest,
  ExtendedVideoRequest,
  GeneratedMedia,
  ProviderTaskPollResult,
  ProviderTaskSubmission,
} from "./types";

export type MockFaultScenario =
  | "NONE"
  | "TRANSIENT_TIMEOUT_ONCE"
  | "RATE_LIMIT_ONCE"
  | "QUOTA_EXHAUSTED"
  | "REFUSAL_TEXT_ONLY"
  | "REGION_BLOCKED_403"
  | "CORRUPT_ARTIFACT"
  | "SPLIT_SUBMIT_AND_POLL"
  | "FAIL_VIDEO_GENERATION";

interface StoredMockTask {
  id: string;
  kind: "image" | "video";
  req: ExtendedImageRequest | ExtendedVideoRequest;
  pollsRemainingBeforeReady: number;
  cancelled: boolean;
  media?: GeneratedMedia;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ (buf[i] ?? 0)) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildPngTextChunk(keyword: string, value: string): Buffer {
  const typeBuf = Buffer.from("tEXt", "ascii");
  const dataBuf = Buffer.concat([
    Buffer.from(keyword, "latin1"),
    Buffer.from([0x00]),
    Buffer.from(value, "latin1"),
  ]);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(computeCrc32(Buffer.concat([typeBuf, dataBuf])), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

/**
 * Injects RFC-2083 valid PNG `tEXt` chunks stamping `MOCK` classification and forbidding
 * artistic quality claims directly inside the binary PNG stream right before `IEND`.
 */
export function stampPngBufferWithMockChunks(pngBuf: Buffer): Buffer {
  if (
    pngBuf.length < 24 ||
    pngBuf[0] !== 0x89 ||
    pngBuf[1] !== 0x50 ||
    pngBuf[2] !== 0x4e ||
    pngBuf[3] !== 0x47
  ) {
    return pngBuf;
  }
  const iendOffset = pngBuf.lastIndexOf(Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44]));
  if (iendOffset < 8) return pngBuf;
  const chunks = Buffer.concat([
    buildPngTextChunk("moonreel_artifact_class", "MOCK"),
    buildPngTextChunk("moonreel_artistic_claim", "FORBIDDEN_MOCK_OUTPUT"),
    buildPngTextChunk("moonreel_provider", "mock-deterministic:studio-v5"),
  ]);
  return Buffer.concat([pngBuf.subarray(0, iendOffset), chunks, pngBuf.subarray(iendOffset)]);
}

/**
 * Remuxes an MP4 container in-place (stream copy, zero re-encode loss) with explicit
 * `MOCK` container metadata tags so `ffprobe` and independent QA tools always identify it as `MOCK`.
 */
export function stampMp4FileWithMockMetadata(inputMp4Path: string, outputMp4Path?: string): void {
  const targetPath = outputMp4Path ?? inputMp4Path;
  const tmpOut = path.join(os.tmpdir(), `moonreel-mock-tag-${crypto.randomUUID()}.mp4`);
  try {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputMp4Path,
        "-map",
        "0",
        "-c",
        "copy",
        "-metadata",
        "moonreel_artifact_class=MOCK",
        "-metadata",
        "title=MOCK_OFFLINE_VERIFICATION_ARTIFACT",
        "-metadata",
        "comment=MOCK_DETERMINISTIC_DO_NOT_CLAIM_ARTISTIC_QUALITY",
        "-metadata",
        "artist=MOCK_PROVIDER_MOONREEL",
        "-movflags",
        "+faststart",
        tmpOut,
      ],
      { stdio: "ignore", timeout: 20_000 },
    );
    fs.copyFileSync(tmpOut, targetPath);
  } finally {
    if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
  }
}

export interface MockArtifactProvenanceReport {
  isMock: boolean;
  label: "MOCK" | "LIVE_OR_OTHER";
  artisticQualityClaimable: boolean;
  detectionSignals: string[];
}

/**
 * Inspects any PNG/MP4 file path or Buffer for `MOCK` provenance markers:
 * - Filename prefix/marker (`MOCK_`, `.mock.`)
 * - Companion `.mock.json` provenance sidecar
 * - PNG `tEXt` chunk (`moonreel_artifact_class\0MOCK`)
 * - MP4 container tags via `ffprobe` (`moonreel_artifact_class=MOCK` / `MOCK_OFFLINE_VERIFICATION_ARTIFACT`)
 */
export function inspectMockArtifactProvenance(
  filePathOrBuffer: string | Buffer,
): MockArtifactProvenanceReport {
  const signals: string[] = [];
  let buf: Buffer | null = null;
  let filePath: string | null = null;

  if (typeof filePathOrBuffer === "string") {
    filePath = filePathOrBuffer;
    const base = path.basename(filePath);
    if (/^MOCK[_-]|[_.-]MOCK[_.-]/i.test(base)) {
      signals.push(`filename_mock_label:${base}`);
    }
    if (fs.existsSync(/*turbopackIgnore: true*/ `${filePath}.mock.json`)) {
      signals.push("sidecar_mock_json_present");
    }
    if (fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
      const stat = fs.statSync(/*turbopackIgnore: true*/ filePath);
      if (stat.size <= 8 * 1024 * 1024) {
        buf = fs.readFileSync(/*turbopackIgnore: true*/ filePath);
      }
    }
  } else {
    buf = filePathOrBuffer;
  }

  if (buf && buf.length >= 16) {
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (isPng && buf.includes(Buffer.from("moonreel_artifact_class\0MOCK", "latin1"))) {
      signals.push("png_tEXt_chunk:moonreel_artifact_class=MOCK");
    }
    const isMp4 = buf.subarray(4, 8).toString("ascii") === "ftyp";
    if (
      isMp4 &&
      (buf.includes(Buffer.from("MOCK_OFFLINE_VERIFICATION_ARTIFACT", "ascii")) ||
        buf.includes(Buffer.from("MOCK_DETERMINISTIC_DO_NOT_CLAIM_ARTISTIC_QUALITY", "ascii")))
    ) {
      signals.push("mp4_atom_tag:MOCK_OFFLINE_VERIFICATION_ARTIFACT");
    }
  }

  if (filePath && fs.existsSync(/*turbopackIgnore: true*/ filePath) && /\.mp4$/i.test(filePath)) {
    try {
      const stdout = execFileSync(
        "ffprobe",
        ["-v", "error", "-show_entries", "format_tags", "-of", "json", filePath],
        { encoding: "utf8", timeout: 8_000 },
      );
      const tags = (JSON.parse(stdout) as { format?: { tags?: Record<string, string> } }).format?.tags ?? {};
      const joined = JSON.stringify(tags);
      if (/MOCK_OFFLINE_VERIFICATION_ARTIFACT|moonreel_artifact_class":"MOCK"|MOCK_PROVIDER_MOONREEL/i.test(joined)) {
        signals.push("ffprobe_format_tags:MOCK");
      }
    } catch {
      // ignore probe errors on intentionally corrupt test buffers
    }
  }

  const isMock = signals.length > 0;
  return {
    isMock,
    label: isMock ? "MOCK" : "LIVE_OR_OTHER",
    artisticQualityClaimable: !isMock,
    detectionSignals: signals,
  };
}

function dimensionsForAspect(aspectRatio: "9:16" | "16:9" | "1:1"): { width: number; height: number } {
  if (aspectRatio === "9:16") return { width: 720, height: 1280 };
  if (aspectRatio === "1:1") return { width: 1024, height: 1024 };
  return { width: 1280, height: 720 };
}

function extractRequestedHex(prompt: string): { hex: string; r: number; g: number; b: number } | null {
  const m =
    prompt.match(/(?:background|canvas|ground)[^#]{0,24}#([0-9A-Fa-f]{6})/i) ??
    prompt.match(/#(F8F6EF|FDFDFC|141824|0F172A)/i);
  if (!m) return null;
  const raw = m[1]!.toUpperCase();
  return {
    hex: `0x${raw}`,
    r: Number.parseInt(raw.slice(0, 2), 16),
    g: Number.parseInt(raw.slice(2, 4), 16),
    b: Number.parseInt(raw.slice(4, 6), 16),
  };
}

async function synthesizeDeterministicPng(
  prompt: string,
  aspectRatio: "9:16" | "16:9" | "1:1",
): Promise<Buffer> {
  const { width, height } = dimensionsForAspect(aspectRatio);
  const digest = crypto.createHash("sha256").update(prompt).digest();
  const explicit = extractRequestedHex(prompt);
  const bg = explicit
    ? { r: explicit.r, g: explicit.g, b: explicit.b }
    : {
        r: 36 + (digest[0] ?? 40) % 90,
        g: 48 + (digest[1] ?? 90) % 90,
        b: 64 + (digest[2] ?? 140) % 90,
      };
  const rawPng = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: bg,
    },
  })
    .png()
    .toBuffer();
  return stampPngBufferWithMockChunks(rawPng);
}

function synthesizeDeterministicMp4(
  prompt: string,
  aspectRatio: "9:16" | "16:9",
  durationSeconds: number,
): Buffer {
  const { width, height } = dimensionsForAspect(aspectRatio);
  const dur = Math.max(1.2, Math.min(10, Number((durationSeconds || 2).toFixed(2))));
  const explicit = extractRequestedHex(prompt);
  const colorHex = explicit ? explicit.hex : "0x243447";
  const tmpFile = path.join(os.tmpdir(), `moonreel-mock-${crypto.randomUUID()}.mp4`);
  try {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=${colorHex}:s=${width}x${height}:r=24:d=${dur}`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=260:duration=${dur}`,
        "-af",
        "volume=2.2",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-metadata",
        "moonreel_artifact_class=MOCK",
        "-metadata",
        "title=MOCK_OFFLINE_VERIFICATION_ARTIFACT",
        "-metadata",
        "comment=MOCK_DETERMINISTIC_DO_NOT_CLAIM_ARTISTIC_QUALITY",
        "-metadata",
        "artist=MOCK_PROVIDER_MOONREEL",
        "-movflags",
        "+faststart",
        tmpFile,
      ],
      { stdio: "ignore", timeout: 15_000 },
    );
    return fs.readFileSync(tmpFile);
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
}

/**
 * Deterministic offline Mock Provider for CI integration tests, recovery simulations,
 * and zero-cost Prompt Studio dry-runs. Never consumes live Muse quota.
 * All generated outputs carry explicit `MOCK` binary/container labels (`artisticQualityClaimable: false`).
 */
export class MockDeterministicProvider implements ExtendedGenerationProvider {
  readonly name = "mock-deterministic";
  readonly profileId = "mock-deterministic:studio-v5";

  private scenario: MockFaultScenario;
  private transientRemaining = 0;
  private readonly tasks = new Map<string, StoredMockTask>();
  public submissionCount = 0;
  public pollCount = 0;
  public cancelCount = 0;

  constructor(scenario: MockFaultScenario = "NONE") {
    this.scenario = scenario;
    if (scenario === "TRANSIENT_TIMEOUT_ONCE" || scenario === "RATE_LIMIT_ONCE") {
      this.transientRemaining = 1;
    }
  }

  setScenario(scenario: MockFaultScenario) {
    this.scenario = scenario;
    this.transientRemaining =
      scenario === "TRANSIENT_TIMEOUT_ONCE" || scenario === "RATE_LIMIT_ONCE" ? 1 : 0;
  }

  async health(): Promise<{ status: "ready" }> {
    return { status: "ready" };
  }

  async chat(prompt: string): Promise<string> {
    if (prompt.includes('"beats"') && prompt.includes('"beatRole"')) {
      const isVi = prompt.includes('"language":"vi"') || /Vietnamese/i.test(prompt);
      const countMatch = prompt.match(/exactly (\d+) beats/i);
      const count = Math.max(2, Number(countMatch?.[1] ?? 3));
      const isHorror = /horror_folklore|genreSlug=horror/i.test(prompt);
      const beats = Array.from({ length: count }, (_, idx) => ({
        beatRole: idx === 0 ? "golden_hook" : idx === count - 1 ? "clean_close" : "escalation",
        narration: isVi
          ? isHorror
            ? `Đêm sương mù cảnh ${idx + 1}: ngọn đèn dầu lay động trước hiên gỗ lạnh vắng.`
            : `Nhịp triển khai ${idx + 1}: hình ảnh trực quan làm sáng tỏ nội dung cốt lõi.`
          : isHorror
            ? `Foggy night beat ${idx + 1}: the oil lantern trembles beside the bolted timber door.`
            : `Narrative beat ${idx + 1}: concrete visual progression illustrates the core idea.`,
        visualDirection: "Locked composition matching Video DNA",
      }));
      return JSON.stringify({ language: isVi ? "vi" : "en", beats });
    }

    if (prompt.includes('"youtube"') && prompt.includes('"tiktok"')) {
      return JSON.stringify({
        youtube: {
          title: "MoonReel Studio Story",
          description: "Generated with MoonReel Studio.",
          tags: ["moonreel", "story"],
          chapters: [],
        },
        tiktok: { caption: "MoonReel Studio #story" },
        instagram: { caption: "MoonReel Studio #reels" },
        facebook: { caption: "MoonReel Studio" },
      });
    }

    if (prompt.includes('"scenes"') && prompt.includes('"visualPrompt"')) {
      const countMatch = prompt.match(/(\d+)\s+scenes/i);
      const count = Math.max(1, Math.min(8, Number(countMatch?.[1] ?? 2)));
      const isVi = /Vietnamese|Tiếng Việt/i.test(prompt);
      return JSON.stringify({
        title: isVi ? "Câu Chuyện Đêm Mưa" : "Midnight Rain Story",
        scenes: Array.from({ length: count }, (_, idx) => ({
          narration: isVi
            ? `Cảnh ${idx + 1}: Ánh đèn vàng phản chiếu trên mặt đường ướt mưa.`
            : `Scene ${idx + 1}: Warm lamplight reflects across the rain-slicked cobblestones.`,
          visualPrompt: `Cinematic atmospheric frame ${idx + 1}, warm lantern reflection on wet stone`,
          camera: "static",
          continuesPrevious: false,
          characters: [],
        })),
      });
    }

    return JSON.stringify({
      echo: prompt.slice(0, 120),
      provider: this.name,
      isMock: true,
    });
  }

  private maybeThrowFault(kind: "image" | "video") {
    if (kind === "video" && this.scenario === "FAIL_VIDEO_GENERATION") {
      throw new MuseError("Simulated terminal video generation failure (HTTP 500 upstream)");
    }
    if (this.scenario === "TRANSIENT_TIMEOUT_ONCE" && this.transientRemaining > 0) {
      this.transientRemaining -= 1;
      throw new MuseError("Timed out waiting for /v1/videos/mock-timeout");
    }
    if (this.scenario === "RATE_LIMIT_ONCE" && this.transientRemaining > 0) {
      this.transientRemaining -= 1;
      throw new MuseError("muse2api POST /v1/videos -> 429: rate_limit_error");
    }
    if (this.scenario === "QUOTA_EXHAUSTED") {
      throw new MuseError(
        "muse2api POST /v1/videos -> 402: insufficient_quota (weekly limit 100% used / 额度已用完)",
      );
    }
    if (this.scenario === "REFUSAL_TEXT_ONLY") {
      throw new MuseRefusedError("Sorry, policy restriction triggered on mock prompt");
    }
    if (this.scenario === "REGION_BLOCKED_403") {
      throw new MuseRefusedError("403 not available in your country / 地区限制");
    }
  }

  async submitImageTask(req: ExtendedImageRequest): Promise<ProviderTaskSubmission> {
    this.submissionCount += 1;
    this.maybeThrowFault("image");
    const providerTaskId = `mock-img-${crypto.randomUUID()}`;
    const data =
      this.scenario === "CORRUPT_ARTIFACT"
        ? Buffer.from("NOT_A_VALID_PNG_STREAM", "utf8")
        : await synthesizeDeterministicPng(req.prompt, req.aspectRatio);
    const task: StoredMockTask = {
      id: providerTaskId,
      kind: "image",
      req,
      pollsRemainingBeforeReady: this.scenario === "SPLIT_SUBMIT_AND_POLL" ? 1 : 0,
      cancelled: false,
      media: {
        data,
        ext: ".png",
        isMock: true,
        artifactClassification: "MOCK",
        artisticQualityClaimable: false,
      },
    };
    this.tasks.set(providerTaskId, task);
    return {
      providerTaskId,
      immediateMedia: task.pollsRemainingBeforeReady === 0 ? task.media : undefined,
    };
  }

  async pollImageTask(providerTaskId: string): Promise<ProviderTaskPollResult> {
    this.pollCount += 1;
    const task = this.tasks.get(providerTaskId);
    if (!task) return { status: "failed", error: `Unknown mock task ${providerTaskId}` };
    if (task.cancelled) return { status: "cancelled" };
    if (task.pollsRemainingBeforeReady > 0) {
      task.pollsRemainingBeforeReady -= 1;
      return { status: "running" };
    }
    return { status: "completed", media: task.media };
  }

  async submitVideoTask(req: ExtendedVideoRequest): Promise<ProviderTaskSubmission> {
    this.submissionCount += 1;
    this.maybeThrowFault("video");
    const providerTaskId = `mock-vid-${crypto.randomUUID()}`;
    const data =
      this.scenario === "CORRUPT_ARTIFACT"
        ? Buffer.from("CORRUPT_MP4_HEADER", "utf8")
        : synthesizeDeterministicMp4(req.prompt, req.aspectRatio, Math.min(2.2, req.durationSeconds));
    const task: StoredMockTask = {
      id: providerTaskId,
      kind: "video",
      req,
      pollsRemainingBeforeReady: this.scenario === "SPLIT_SUBMIT_AND_POLL" ? 1 : 0,
      cancelled: false,
      media: {
        data,
        ext: ".mp4",
        isMock: true,
        artifactClassification: "MOCK",
        artisticQualityClaimable: false,
      },
    };
    this.tasks.set(providerTaskId, task);
    return {
      providerTaskId,
      immediateMedia: task.pollsRemainingBeforeReady === 0 ? task.media : undefined,
    };
  }

  async pollVideoTask(providerTaskId: string): Promise<ProviderTaskPollResult> {
    this.pollCount += 1;
    const task = this.tasks.get(providerTaskId);
    if (!task) return { status: "failed", error: `Unknown mock task ${providerTaskId}` };
    if (task.cancelled) return { status: "cancelled" };
    if (task.pollsRemainingBeforeReady > 0) {
      task.pollsRemainingBeforeReady -= 1;
      return { status: "running" };
    }
    return { status: "completed", media: task.media };
  }

  async cancelTask(providerTaskId: string): Promise<{ cancelled: boolean; mechanism: string }> {
    this.cancelCount += 1;
    const task = this.tasks.get(providerTaskId);
    if (!task) return { cancelled: false, mechanism: "mock_memory_registry" };
    task.cancelled = true;
    return { cancelled: true, mechanism: "mock_memory_registry" };
  }

  async generateImage(req: ExtendedImageRequest): Promise<GeneratedMedia> {
    const sub = await this.submitImageTask(req);
    if (sub.immediateMedia) return sub.immediateMedia;
    for (let i = 0; i < 5; i++) {
      const polled = await this.pollImageTask(sub.providerTaskId);
      if (polled.status === "completed" && polled.media) return polled.media;
      if (polled.status === "cancelled") throw new MuseError("Mock image task cancelled");
    }
    throw new MuseError("Mock image task did not complete");
  }

  async generateVideo(req: ExtendedVideoRequest): Promise<GeneratedMedia> {
    const sub = await this.submitVideoTask(req);
    if (sub.immediateMedia) return sub.immediateMedia;
    for (let i = 0; i < 5; i++) {
      const polled = await this.pollVideoTask(sub.providerTaskId);
      if (polled.status === "completed" && polled.media) return polled.media;
      if (polled.status === "cancelled") throw new MuseError("Mock video task cancelled");
    }
    throw new MuseError("Mock video task did not complete");
  }
}
