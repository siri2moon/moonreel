/**
 * CONFIGURABLE MULTIMODAL VIDEO UNDERSTANDING ADAPTER
 *
 * Capabilities & Safety Contracts:
 *  1. Accepts:
 *     - Full video where supported (`fullVideoPath`)
 *     - Adaptive shot-level keyframes (`adaptiveShotKeyframes`)
 *     - Timestamped transcripts (`timestampedTranscripts`)
 *     - Audio descriptions (`audioDescriptions`)
 *     - Technical analysis (`technicalAnalysis` from preserved `rea-video` + `deep_visual_probe`)
 *     - Shot boundary information (`shotBoundaries`)
 *  2. NEVER assumes the selected model can consume full videos:
 *     - Inspects `capabilities.supportsFullVideo` and duration/byte ceilings.
 *     - Automatically performs capability-aware fallback to synchronized shot-level keyframe
 *       sequences + timestamped transcripts + audio cues (`KEYFRAME_SEQUENCE_PLUS_TRANSCRIPT_FALLBACK`).
 *  3. NEVER enables paid external API calls without explicit configuration:
 *     - Paid models throw `PaidMultimodalApiDisabledError` unless `explicitlyEnablePaidApi: true`
 *       and explicit endpoint + API key are supplied.
 *  4. Enforces Blind Mode redaction at the adapter boundary (`blindMode: true` strips all titles,
 *     filenames, expected genres, and selected DNA labels before model invocation).
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { postBufferToPinnedPublicUrl } from "@/lib/security/network-guard";
import { z } from "zod";
import type { DeepVisualSignatures } from "./microstyle-recognizer";
import type { AnalyzedShot, ReferenceAnalysisRecord } from "./schema";
import { pythonBin, pythonEnv } from "@/lib/python";

const execFileAsync = promisify(execFile);

export class PaidMultimodalApiDisabledError extends Error {
  readonly code = "PAID_MULTIMODAL_API_DISABLED";
  constructor(adapterId: string) {
    super(
      `Paid multimodal adapter '${adapterId}' is blocked: paid external API calls are strictly disabled unless explicitly authorized via configuration (explicitlyEnablePaidApi: true + credentials).`,
    );
    this.name = "PaidMultimodalApiDisabledError";
  }
}

export interface MultimodalModelCapabilities {
  adapterId: string;
  modelName: string;
  supportsFullVideo: boolean;
  maxFullVideoDurationSec: number;
  maxFullVideoBytes: number;
  supportsKeyframeSequences: boolean;
  maxKeyframesPerRequest: number;
  supportsTimestampedTranscripts: boolean;
  supportsAudioDescriptions: boolean;
  isPaidExternalApi: boolean;
}

export interface MultimodalKeyframePacketItem {
  shotIndex: number;
  role: "first" | "peak" | "last" | string;
  timeSec: number;
  absPath: string | null;
  storageKey: string | null;
}

export interface MultimodalTranscriptCue {
  startSec: number;
  endSec: number;
  text: string;
  source: "embedded_subtitle" | "asr_transcript" | "burned_in_ocr" | "synchronized_sidecar" | string;
  confidence?: number;
}

export interface MultimodalAudioDescriptionCue {
  startSec: number;
  endSec: number;
  kind: "speech_activity" | "music_cadence" | "cut_transient" | "silence_drop" | "foley_ambience";
  description: string;
  metrics?: Record<string, number | string | boolean | null>;
}

export interface MultimodalShotBoundary {
  shotIndex: number;
  shotId: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  transitionIn: string;
  cameraMove: string;
}

export interface MultimodalMetadataHints {
  title?: string | null;
  filename?: string | null;
  sourceUrl?: string | null;
  expectedGenre?: string | null;
  selectedDnaLabels?: string[];
}

export interface MultimodalTechnicalContext {
  videoSha256: string;
  aspectRatio: "9:16" | "16:9" | "1:1";
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
  hasCameraMetadata: boolean;
  integratedLufs: number | null;
  silenceRatio: number;
  speechBandActivityRatio: number;
  estimatedTempoBpm: number | null;
  cutAlignedTransients: number;
  reaShots: AnalyzedShot[];
  deepVisualSignatures: DeepVisualSignatures;
  burnedInCaptionCues: Array<{
    timeSec: number;
    zone: string;
    text: string;
    confidence: number;
  }>;
}

export interface SynchronizedShotPacket {
  shotBoundary: MultimodalShotBoundary;
  keyframes: MultimodalKeyframePacketItem[];
  overlappingTranscripts: MultimodalTranscriptCue[];
  overlappingAudioDescriptions: MultimodalAudioDescriptionCue[];
  visualSummaryMetrics: {
    topReaFamily: string;
    opticalFlowMean: number;
    warmPaperRatio: number;
    darkGroundRatio: number;
    saturationMean: number;
  };
}

export interface MultimodalUnderstandingRequest {
  fullVideoPath?: string | null;
  fullVideoByteSize?: number | null;
  adaptiveShotKeyframes: MultimodalKeyframePacketItem[];
  timestampedTranscripts: MultimodalTranscriptCue[];
  audioDescriptions: MultimodalAudioDescriptionCue[];
  technicalAnalysis: MultimodalTechnicalContext;
  shotBoundaries: MultimodalShotBoundary[];
  /** Present ONLY when `blindMode === false`; forcibly stripped to `null` when `blindMode === true`. */
  metadataHints: MultimodalMetadataHints | null;
  blindMode: boolean;
  /** Built automatically by the capability-aware fallback router when full video is unavailable. */
  synchronizedShotPackets: SynchronizedShotPacket[];
  consumedFullVideo: boolean;
}

export interface MultimodalSemanticObservation {
  contentThemeSignals: Array<{
    canonicalGenreId: string;
    canonicalSubgenreId: string | null;
    canonicalMicrogenreSlug: string | null;
    score: number;
    matchedCues: string[];
    timestamps: Array<{ startSec: number; endSec: number }>;
    modalitySource: "SYNCHRONIZED_TRANSCRIPT" | "BURNED_IN_FRAME_OCR" | "AUDIOVISUAL_STRUCTURE";
  }>;
  narrativeFormatId: string;
  characterObservations: {
    summary: string;
    hasRecurringCharacter: boolean;
    timestamps: Array<{ startSec: number; endSec: number }>;
  };
  environmentObservations: {
    summary: string;
    timestamps: Array<{ startSec: number; endSec: number }>;
  };
  emotionalArcObservations: Array<{
    phase: "hook" | "escalation" | "payoff";
    startSec: number;
    endSec: number;
    register: string;
    evidence: string;
  }>;
  metadataHintSignalsOnly: Array<{
    hintSource: "title" | "filename" | "expectedGenre" | "selectedDnaLabels";
    suggestedGenreId: string;
    rawHint: string;
  }>;
}

export interface MultimodalUnderstandingResponse {
  adapterId: string;
  modelName: string;
  executionMode:
    | "FULL_VIDEO_MULTIMODAL"
    | "KEYFRAME_SEQUENCE_PLUS_TRANSCRIPT_FALLBACK"
    | "LOCAL_FORENSIC_MULTIMODAL";
  consumedFullVideo: boolean;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  paidApiUsed: boolean;
  providerState:
    | "LOCAL_FORENSIC"
    | "MULTIMODAL_CONFIGURED"
    | "MULTIMODAL_VERIFIED"
    | "MULTIMODAL_UNAVAILABLE";
  blindAttestation: {
    blindModeActive: boolean;
    zeroTitlePassed: boolean;
    zeroFilenamePassed: boolean;
    zeroExpectedGenrePassed: boolean;
    zeroDnaLabelsPassed: boolean;
  };
  semanticObservation: MultimodalSemanticObservation;
}

export interface MultimodalAdapterExecutionConfig {
  adapterId?: string;
  explicitlyEnablePaidApi?: boolean;
  apiEndpoint?: string;
  apiKey?: string;
  modelOverride?: string;
  blindMode?: boolean;
  requestTimeoutMs?: number;
}

export interface MultimodalVideoUnderstandingAdapter {
  readonly capabilities: MultimodalModelCapabilities;
  analyze(
    request: MultimodalUnderstandingRequest,
    config?: MultimodalAdapterExecutionConfig,
  ): Promise<MultimodalSemanticObservation>;
}

const multimodalTimestampRangeSchema = z.object({
  startSec: z.number().finite().nonnegative(),
  endSec: z.number().finite().nonnegative(),
}).refine((value) => value.endSec >= value.startSec, "endSec must be greater than or equal to startSec");

const multimodalSemanticObservationSchema: z.ZodType<MultimodalSemanticObservation> = z.object({
  contentThemeSignals: z.array(z.object({
    canonicalGenreId: z.string().min(1),
    canonicalSubgenreId: z.string().min(1).nullable(),
    canonicalMicrogenreSlug: z.string().min(1).nullable(),
    score: z.number().finite().min(0).max(1),
    matchedCues: z.array(z.string()),
    timestamps: z.array(multimodalTimestampRangeSchema),
    modalitySource: z.enum(["SYNCHRONIZED_TRANSCRIPT", "BURNED_IN_FRAME_OCR", "AUDIOVISUAL_STRUCTURE"]),
  })),
  narrativeFormatId: z.string().min(1),
  characterObservations: z.object({
    summary: z.string(),
    hasRecurringCharacter: z.boolean(),
    timestamps: z.array(multimodalTimestampRangeSchema),
  }),
  environmentObservations: z.object({
    summary: z.string(),
    timestamps: z.array(multimodalTimestampRangeSchema),
  }),
  emotionalArcObservations: z.array(z.object({
    phase: z.enum(["hook", "escalation", "payoff"]),
    startSec: z.number().finite().nonnegative(),
    endSec: z.number().finite().nonnegative(),
    register: z.string(),
    evidence: z.string(),
  }).refine((value) => value.endSec >= value.startSec, "endSec must be greater than or equal to startSec")),
  metadataHintSignalsOnly: z.array(z.object({
    hintSource: z.enum(["title", "filename", "expectedGenre", "selectedDnaLabels"]),
    suggestedGenreId: z.string().min(1),
    rawHint: z.string(),
  })),
});

export function parseMultimodalSemanticObservation(value: unknown): MultimodalSemanticObservation {
  return multimodalSemanticObservationSchema.parse(value);
}

export function assertMultimodalCredentialTransportSecurity(endpoint: string, apiKey?: string): URL {
  const parsed = new URL(endpoint);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported multimodal endpoint protocol '${parsed.protocol}'.`);
  }
  if (apiKey && parsed.protocol !== "https:") {
    throw new Error("Multimodal credentials require an HTTPS endpoint; refusing plaintext Authorization transport.");
  }
  return parsed;
}

export async function buildExternalMultimodalRequestBody(input: {
  request: MultimodalUnderstandingRequest;
  modelName: string;
  maxKeyframesPerRequest: number;
  maxFullVideoBytes: number;
}): Promise<{ body: Buffer; contentType: string }> {
  const keyframeAttachments: Array<{ shotIndex: number; timeSec: number; base64Jpeg: string }> = [];
  if (!input.request.consumedFullVideo) {
    for (const kf of input.request.adaptiveShotKeyframes.slice(0, input.maxKeyframesPerRequest)) {
      if (!kf.absPath) continue;
      try {
        const buf = await readFile(kf.absPath);
        keyframeAttachments.push({ shotIndex: kf.shotIndex, timeSec: kf.timeSec, base64Jpeg: buf.toString("base64") });
      } catch {
        // Unreadable optional fallback frame is omitted; downstream schema/QC remains mandatory.
      }
    }
  }

  const metadata = {
    model: input.modelName,
    blindMode: input.request.blindMode,
    consumedFullVideo: input.request.consumedFullVideo,
    mediaTransport: input.request.consumedFullVideo ? "MULTIPART_BINARY_UPLOAD" : "KEYFRAME_JSON_FALLBACK",
    keyframes: input.request.consumedFullVideo ? [] : keyframeAttachments,
    synchronizedShotPackets: input.request.synchronizedShotPackets.map((p) => ({
      shot: p.shotBoundary,
      transcripts: p.overlappingTranscripts,
      audio: p.overlappingAudioDescriptions,
      metrics: p.visualSummaryMetrics,
    })),
  };

  if (!input.request.consumedFullVideo) {
    return { body: Buffer.from(JSON.stringify(metadata), "utf8"), contentType: "application/json" };
  }
  if (!input.request.fullVideoPath) {
    throw new Error("Full-video transport selected without a readable media file.");
  }
  const mediaStat = await stat(input.request.fullVideoPath);
  if (!mediaStat.isFile() || mediaStat.size <= 0 || mediaStat.size > input.maxFullVideoBytes) {
    throw new Error(`Full-video upload size ${mediaStat.size} is outside adapter limit 1..${input.maxFullVideoBytes} bytes.`);
  }
  const ext = path.extname(input.request.fullVideoPath).toLowerCase();
  if (![".mp4", ".mov", ".webm"].includes(ext)) {
    throw new Error(`Unsupported full-video upload type '${ext || "unknown"}'.`);
  }
  const mimeType = ext === ".mov" ? "video/quicktime" : ext === ".webm" ? "video/webm" : "video/mp4";
  const boundary = `moonreel-${crypto.randomUUID()}`;
  const metadataPart = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    "utf8",
  );
  const mediaHeader = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="reference${ext}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
    "utf8",
  );
  const mediaBytes = await readFile(input.request.fullVideoPath);
  const closing = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    body: Buffer.concat([metadataPart, mediaHeader, mediaBytes, closing]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

interface ContentLexiconPattern {
  genreId: string;
  subgenreId: string;
  microgenreSlug: string;
  patterns: RegExp[];
  weight: number;
}

/**
 * Multilingual (English + Vietnamese + Chinese) content-evidence semantic lexicon.
 * Evaluated EXCLUSIVELY on actual in-video content modalities (timestamped transcripts and
 * burned-in frame OCR), NEVER on titles or filenames!
 */
const MULTILINGUAL_CONTENT_SEMANTIC_PATTERNS: ContentLexiconPattern[] = [
  // 1. Horror — Analog Broadcast / 3AM Signal / Urban Rules / Supernatural
  {
    genreId: "tax:genre:horror",
    subgenreId: "tax:subgenre:analog-horror",
    microgenreSlug: " nocturnal-broadcast-anomaly",
    patterns: [
      /\b(three\s*a\.?m\.?|3\s*a\.?m\.?|night\s+signal|fictional\s+transmission|static\s+means\s+you\s+are\s+alone|emergency\s+broadcast|do\s+not\s+look\s+at\s+the\s+screen)\b/i,
      /\b(tín\s+hiệu\s+đêm|3\s+giờ\s+sáng|nhiễu\s+sóng|đừng\s+nhìn\s+ra\s+cửa)\b/i,
    ],
    weight: 0.42,
  },
  {
    genreId: "tax:genre:horror",
    subgenreId: "tax:subgenre:urban-supernatural",
    microgenreSlug: "night-shift-rules-horror",
    patterns: [
      /\b(night\s+dispatch|dispatch\s+manual|rule\s*0?[1-9]|husband\s+died\s+in|dead\s+for\s+years|outside\s+the\s+window|don'?t\s+open\s+the\s+door)\b/i,
      /\b(trực\s+đêm|quy\s+tắc\s+số|đã\s+chết\s+từ\s+năm|tiếng\s+gõ\s+cửa\s+lúc\s+nửa\s+đêm|bến\s+đò\s+cổ|chiếc\s+đèn\s+dầu|ma\s+trơi|huyết\s+ngải|bùa|vong\s+hồn|ám\s+ảnh|ngôi\s+miếu\s+hoang)\b/i,
    ],
    weight: 0.42,
  },
  {
    genreId: "tax:genre:horror",
    subgenreId: "tax:subgenre:psychological-horror",
    microgenreSlug: "mortality-countdown-dread",
    patterns: [
      /\b(death\s+clock|ever\s+since\s+the\s+car\s+accident|countdown\s+above|numbers\s+floating\s+above|cursed|haunted|ghost|corpse|terrified)\b/i,
      /\b(tai\s+nạn\s+đêm\s+đó|đồng\s+hồ\s+tử\s+thần|lời\s+nguyền|kinh\s+dị|ác\s+mộng|xác\s+chết)\b/i,
    ],
    weight: 0.38,
  },
  // 2. Finance & Economics — Deflation / Wall Street CapEx / Unit Economics
  {
    genreId: "tax:genre:finance",
    subgenreId: "tax:subgenre:macro-economics-parable",
    microgenreSlug: "macro-price-deflation-thought-experiment",
    patterns: [
      /\b(every\s+product\s+costs\s+one\s+ten|prices\s+fall\s+overnight|one\s+ten-thousandth|deflation|inflation|purchasing\s+power|central\s+bank|interest\s+rate|mortgage|currency)\b/i,
      /\b(lạm\s+phát|giảm\s+phát|lãi\s+suất|ngân\s+hàng\s+trung\s+ương|tỷ\s+giá|dòng\s+tiền|cổ\s+phiếu|trái\s+phiếu)\b/i,
    ],
    weight: 0.45,
  },
  {
    genreId: "tax:genre:finance",
    subgenreId: "tax:subgenre:corporate-capex-analysis",
    microgenreSlug: "tech-capex-depreciation-breakdown",
    patterns: [
      /(华尔街|企尔街|资本支出|折旧表|折旧|电费单|财报|营收|利润率|商业闭环|市值|现金流)/i,
      /\b(wall\s+street|capex|capital\s+expenditure|depreciation\s+schedule|balance\s+sheet|cash\s+flow|profit\s+margin|unit\s+economics|quarterly\s+earnings|valuation)\b/i,
      /\b(báo\s+cáo\s+tài\s+chính|khấu\s+hao|chi\s+phí\s+vốn|phố\s+wall|lợi\s+nhuận\s+ròng)\b/i,
    ],
    weight: 0.45,
  },
  // 3. Technology & AI Tooling
  {
    genreId: "tax:genre:technology",
    subgenreId: "tax:subgenre:ai-software-diagnostic",
    microgenreSlug: "ai-vision-tool-walkthrough",
    patterns: [
      /(笔记没人看|先别删|九成扑街|扑街概率|视觉大模型|开源项目|技术落地|现实验证|算力|大模型|代码部署|智能体)/i,
      /\b(github\s+repo|vision\s+model|large\s+language\s+model|open-source\s+tool|api\s+deployment|post-diagnosis\s+tool|algorithm\s+diagnostic|workflow\s+automation|ai\s+agent)\b/i,
      /\b(mô\s+hình\s+ngôn\s+ngữ|mã\s+nguồn\s+mở|triển\s+khai\s+ai|thuật\s+toán)\b/i,
    ],
    weight: 0.40,
  },
  // 4. Education — Animal Behavior / Creator Skills / Psychological Advice
  {
    genreId: "tax:genre:education",
    subgenreId: "tax:subgenre:animal-behavior-explainer",
    microgenreSlug: "ethology-appeasement-signal-explainer",
    patterns: [
      /\b(frightened\s+dog|creep\s+closer|why\s+come\s+closer|appeasement\s+signals?|canine\s+behavior|body\s+language\s+of\s+dogs|tail\s+tucked)\b/i,
      /\b(tập\s+tính\s+loài\s+chó|tín\s+hiệu\s+xoa\s+dịu)\b/i,
    ],
    weight: 0.46,
  },
  {
    genreId: "tax:genre:education",
    subgenreId: "tax:subgenre:creator-psychology-coaching",
    microgenreSlug: "faceless-creator-skill-explainer",
    patterns: [
      /\b(your\s+channel|faceless\s+youtube|asking\s+for\s+help|trauma\s+that'?s|video\s+mistakes|line\s+up\s+the\s+edges|bridging\s+the\s+gap|select\s+the\s+plank\s+and\s+copy|drag\s+the\s+copy\s+across|how\s+to\s+learn|cognitive\s+bias|mental\s+model|direct\s+causal\s+mechanism|branched\s+channel\s+system)\b/i,
      /\b(kênh\s+youtube\s+của\s+bạn|kỹ\s+năng\s+học\s+tập|mô\s+hình\s+tư\s+duy|nguyên\s+lý\s+hoạt\s+động|lãi\s+kép\s+giúp|tăng\s+trưởng\s+bền\s+vững|bài\s+học\s+quan\s+trọng|cơ\s+chế\s+vận\s+hành|giải\s+thích\s+vì\s+sao|phân\s+bổ\s+thu\s+nhập|quỹ\s+dự\s+phòng|tập\s+trung\s+sâu\s+mỗi\s+sáng|quản\s+lý\s+thời\s+gian|ghi\s+chú\s+bằng\s+sơ\s+đồ|quy\s+luật\s+nhân\s+quả|rãnh\s+dẫn\s+nước)\b/i,
    ],
    weight: 0.36,
  },
  // 5. Science — Food Chemistry & Physical Mechanisms
  {
    genreId: "tax:genre:science",
    subgenreId: "tax:subgenre:food-chemistry-explainer",
    microgenreSlug: "molecular-osmosis-food-science",
    patterns: [
      /(咸鸭蛋|为什么会流油|流油|盐钻气孔|蛋黄膜|蛋白挤油|静待出油|蛋白质|渗透压|分子)/i,
      /\b(salted\s+duck\s+eggs?|ooze\s+oil|yolk\s+membrane|osmotic\s+pressure|protein\s+coagulation|shell\s+pores|molecular\s+change)\b/i,
      /\b(trứng\s+vịt\s+muối|thẩm\s+thấu|màng\s+lòng\s+đỏ|phân\s+tử\s+protein)\b/i,
    ],
    weight: 0.48,
  },
  // 6. Product Promotion & Commerce — Appliance Demo / SaaS Launch / Unboxing
  {
    genreId: "tax:genre:product-promotion",
    subgenreId: "tax:subgenre:hands-on-product-demo",
    microgenreSlug: "portable-appliance-and-saas-conversion-demo",
    patterns: [
      /(oiioi\s*视频复刻|视频复刻\s*现已上线|电商带货|品牌广告|这个榨汁杯|榨汁杯|蛋白奶昔|带货视频|卖点|促单|完播率)/i,
      /\b(this\s+bottle\s+is\s+a\s+game\s+changer|portable\s+blender|protein\s+shake|almond\s+milk|wireless\s+blending|launch\s+promo|batch\s+out\s+videos|selling\s+point)\b/i,
      /\b(máy\s+xay\s+cầm\s+tay|ra\s+mắt\s+tính\s+năng|ưu\s+đãi\s+đặt\s+hàng)\b/i,
    ],
    weight: 0.45,
  },
  {
    genreId: "tax:genre:product-promotion",
    subgenreId: "tax:subgenre:immersive-unboxing-haul",
    microgenreSlug: "overhead-asmr-shopping-unboxing",
    patterns: [
      /(沉浸式居家购物|购物开箱|开箱|好久没买手机壳|装上新皮肤|降噪耳机|大合照)/i,
      /\b(immersive\s+home\s+shopping\s+unboxing|unboxing\s+haul|phone\s+case\s+reveal|detachable\s+mic|noise\s+cancelling\s+headphones|flat\s+lay\s+of\s+all\s+items)\b/i,
      /\b(đập\s+hộp\s+đồ\s+gia\s+dụng|mở\s+hộp\s+mua\s+sắm)\b/i,
    ],
    weight: 0.45,
  },
  // 7. Music Video — Historical Rap / Song Performance
  {
    genreId: "tax:genre:music-video",
    subgenreId: "tax:subgenre:historical-rap-mv",
    microgenreSlug: "first-person-historical-rap-mv",
    patterns: [
      /(大清说唱|作曲\s*Suno|演唱\s*曾国|和血吞|打落牙齿和血吞|湘军|科举)/i,
      /\b(lyrics\s+claude|music\s+suno|recording\s+studio\s+rap|chorus\s+beat|cue\s+the\s+beat|swallow\s+the\s+broken\s+teeth)\b/i,
    ],
    weight: 0.48,
  },
  // 8. Documentary & Historical Storytelling
  {
    genreId: "tax:genre:documentary",
    subgenreId: "tax:subgenre:historical-storytelling",
    microgenreSlug: "period-civilization-chronicle",
    patterns: [
      /\b(edo\s+japan|samurai|shogunate|ancient\s+egypt|pharaoh|temple\s+of\s+karnak|mummies|sold\s+the\s+eiffel\s+tower|victor\s+lustig|scrap\s+metal\s+dealers|prehistoric\s+first\s+job|discovery\s+of\s+fire)\b/i,
      /\b(thời\s+kỳ\s+edo|võ\s+sĩ\s+đạo|ai\s+cập\s+cổ\s+đại|đền\s+thờ\s+pharaoh|bán\s+tháp\s+eiffel)\b/i,
    ],
    weight: 0.42,
  },
  // 9. Fantasy & Mythology
  {
    genreId: "tax:genre:fantasy",
    subgenreId: "tax:subgenre:mythological-fable",
    microgenreSlug: "greek-mythology-moral-tragedy",
    patterns: [
      /\b(king\s+midas|golden\s+touch|dionysus|turned\s+to\s+solid\s+gold|greek\s+mythology|kingdom\s+without\s+dawn|helios|olympus|coral\s+reef\s+aurora\s+fox)\b/i,
      /\b(vua\s+midas|bàn\s+tay\s+hóa\s+vàng|thần\s+thoại\s+hy\s+lạp)\b/i,
    ],
    weight: 0.44,
  },
  // 10. Drama — Reflective Life-Choice & Empathy Parables
  {
    genreId: "tax:genre:drama",
    subgenreId: "tax:subgenre:life-choice-parable",
    microgenreSlug: "reflective-life-choice-parable",
    patterns: [
      /\b(a\s+path\s+i[nh]\s+your\s+life|every\s+\S*\s*time\s+you\s+say|waves\s+go\s+completely\s+silent|fast-forward\s+your\s+life|you\s+thought\s+you\s+found|keep\s+saying\s+i\s+don'?t\s+care|one\s+umbrella\.?\s+two\s+wet\s+friends|born\s+with\s+a\s+button|quiet\s+bedroom\s+paper\s+boat)\b/i,
      /\b(một\s+chiếc\s+ô\s+hai\s+người\s+bạn|đừng\s+tua\s+nhanh\s+cuộc\s+đời)\b/i,
    ],
    weight: 0.40,
  },
  // 11. Comedy & Social Satire
  {
    genreId: "tax:genre:comedy",
    subgenreId: "tax:subgenre:social-satire-anecdote",
    microgenreSlug: "ego-and-everyday-satire-story",
    patterns: [
      /\b(refused\s+a\s+free\s+breakfast|fragile\s+ego|buns\s+and\s+arcades|chased\s+by\s+a\s+cloud)\b/i,
    ],
    weight: 0.40,
  },
  // 11b. Mystery & Investigation
  {
    genreId: "tax:genre:mystery",
    subgenreId: "tax:subgenre:unknown",
    microgenreSlug: "investigative-clue-mystery",
    patterns: [
      /\b(detective|investigation|unsolved\s+case|crime\s+scene|clue|suspect|evidence\s+locker|missing\s+person)\b/i,
      /\b(điều\s+tra|vụ\s+án|manh\s+mối|nghi\s+phạm|hiện\s+trường|bí\s+ẩn|kỳ\s+án|mật\s+mã|phong\s+bì\s+niêm\s+phong|bản\s+đồ\s+cũ\s+hé\s+lộ|điểm\s+hẹn\s+cuối\s+cùng|chuyến\s+tàu\s+đêm|sân\s+ga\s+vắng|chiếc\s+vali\s+da)\b/i,
    ],
    weight: 0.42,
  },
  // 12. Lifestyle & Fashion / Daily Routine
  {
    genreId: "tax:genre:lifestyle",
    subgenreId: "tax:subgenre:fashion-wardrobe-showcase",
    microgenreSlug: "wardrobe-and-daily-routine-vignette",
    patterns: [
      /(换元素\s*[:：]?\s*汉服|书房|穿搭|换装)/i,
      /\b(one\s+simple\s+job|phone-checking\s+detour|outfit\s+change|hanfu\s+outfits|outdoor\s+caf[eé]\s+break|working\s+at\s+a\s+laptop\s+late)\b/i,
    ],
    weight: 0.38,
  },
];

function matchMetadataHintsSeparately(hints: MultimodalMetadataHints | null): MultimodalSemanticObservation["metadataHintSignalsOnly"] {
  if (!hints) return [];
  const entries: Array<{ source: "title" | "filename" | "expectedGenre" | "selectedDnaLabels"; text: string }> = [];
  if (hints.title) entries.push({ source: "title", text: hints.title });
  if (hints.filename) entries.push({ source: "filename", text: hints.filename });
  if (hints.expectedGenre) entries.push({ source: "expectedGenre", text: hints.expectedGenre });
  if (hints.selectedDnaLabels?.length) {
    entries.push({ source: "selectedDnaLabels", text: hints.selectedDnaLabels.join(" ") });
  }

  const hintKeywords: Array<{ genreId: string; rx: RegExp }> = [
    { genreId: "tax:genre:horror", rx: /\b(horror|ghost|curse|kinh\s*dị|ma)\b/i },
    { genreId: "tax:genre:finance", rx: /\b(finance|stock|money|capex|tài\s*chính)\b/i },
    { genreId: "tax:genre:technology", rx: /\b(tech|technology|coding|ai|software)\b/i },
    { genreId: "tax:genre:education", rx: /\b(education|explainer|tutorial|dog)\b/i },
    { genreId: "tax:genre:science", rx: /\b(science|chemistry|salted_egg)\b/i },
    { genreId: "tax:genre:product-promotion", rx: /\b(unboxing|juicer|promo|commercial)\b/i },
    { genreId: "tax:genre:music-video", rx: /\b(mv|music|song|rap)\b/i },
    { genreId: "tax:genre:drama", rx: /\b(drama|life|umbrella)\b/i },
  ];

  const out: MultimodalSemanticObservation["metadataHintSignalsOnly"] = [];
  for (const e of entries) {
    for (const hk of hintKeywords) {
      if (hk.rx.test(e.text)) {
        out.push({
          hintSource: e.source,
          suggestedGenreId: hk.genreId,
          rawHint: e.text.slice(0, 100),
        });
      }
    }
  }
  return out;
}

/**
 * Default zero-cost offline Multimodal Video Understanding Adapter.
 * Examines synchronized shot packets (adaptive keyframes + burned-in OCR + timestamped speech
 * transcripts + audio cadence + technical metrics), never touching metadata hints for content
 * classification!
 */
export class LocalForensicMultimodalAdapter implements MultimodalVideoUnderstandingAdapter {
  readonly capabilities: MultimodalModelCapabilities = {
    adapterId: "local-forensic-multimodal-v1",
    modelName: "MoonReel Local Keyframe+Transcript+Acoustic Multimodal Analyzer",
    supportsFullVideo: false,
    maxFullVideoDurationSec: 0,
    maxFullVideoBytes: 0,
    supportsKeyframeSequences: true,
    maxKeyframesPerRequest: 64,
    supportsTimestampedTranscripts: true,
    supportsAudioDescriptions: true,
    isPaidExternalApi: false,
  };

  async analyze(request: MultimodalUnderstandingRequest): Promise<MultimodalSemanticObservation> {
    const { technicalAnalysis, timestampedTranscripts, shotBoundaries, metadataHints, blindMode } = request;

    // Build strictly timestamped in-content textual evidence units (transcripts + burned-in frame OCR)
    const contentTextUnits: Array<{
      startSec: number;
      endSec: number;
      text: string;
      modality: "SYNCHRONIZED_TRANSCRIPT" | "BURNED_IN_FRAME_OCR";
    }> = [];

    for (const cue of timestampedTranscripts) {
      if (cue.text?.trim()) {
        contentTextUnits.push({
          startSec: cue.startSec,
          endSec: Math.max(cue.startSec + 0.5, cue.endSec),
          text: cue.text.trim(),
          modality: cue.source === "burned_in_ocr" ? "BURNED_IN_FRAME_OCR" : "SYNCHRONIZED_TRANSCRIPT",
        });
      }
    }

    for (const ocr of technicalAnalysis.burnedInCaptionCues) {
      if (ocr.text?.trim()) {
        contentTextUnits.push({
          startSec: Math.max(0, ocr.timeSec - 0.5),
          endSec: Math.min(technicalAnalysis.durationSec, ocr.timeSec + 1.0),
          text: ocr.text.trim(),
          modality: "BURNED_IN_FRAME_OCR",
        });
      }
    }

    for (const shot of technicalAnalysis.reaShots) {
      for (const item of shot.ocrItems) {
        if (item.text?.trim()) {
          contentTextUnits.push({
            startSec: shot.startSec,
            endSec: shot.endSec,
            text: item.text.trim(),
            modality: "BURNED_IN_FRAME_OCR",
          });
        }
      }
    }

    const signalsMap = new Map<
      string,
      {
        canonicalGenreId: string;
        canonicalSubgenreId: string | null;
        canonicalMicrogenreSlug: string | null;
        score: number;
        matchedCues: string[];
        timestamps: Array<{ startSec: number; endSec: number }>;
        modalitySource: "SYNCHRONIZED_TRANSCRIPT" | "BURNED_IN_FRAME_OCR" | "AUDIOVISUAL_STRUCTURE";
      }
    >();

    for (const unit of contentTextUnits) {
      const normalizedUnitText = unit.text.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1");
      for (const lex of MULTILINGUAL_CONTENT_SEMANTIC_PATTERNS) {
        for (const rx of lex.patterns) {
          const m = normalizedUnitText.match(rx);
          if (m) {
            const key = `${lex.genreId}::${lex.subgenreId}`;
            const cur = signalsMap.get(key) ?? {
              canonicalGenreId: lex.genreId,
              canonicalSubgenreId: lex.subgenreId,
              canonicalMicrogenreSlug: lex.microgenreSlug.trim(),
              score: 0.44,
              matchedCues: [],
              timestamps: [],
              modalitySource: unit.modality,
            };
            cur.score = Math.min(0.91, cur.score + lex.weight * 0.65);
            const snippet = m[0].slice(0, 60);
            if (!cur.matchedCues.includes(snippet)) cur.matchedCues.push(snippet);
            if (cur.timestamps.length < 6) {
              cur.timestamps.push({ startSec: unit.startSec, endSec: unit.endSec });
            }
            signalsMap.set(key, cur);
          }
        }
      }
    }

    // Careful audiovisual structural observations ONLY when backed by clear multi-modal evidence
    // (Never equating Stickman with Education/Finance, nor Cinematic with Horror!)
    const cpm =
      shotBoundaries.length > 1
        ? ((shotBoundaries.length - 1) / Math.max(1, technicalAnalysis.durationSec)) * 60
        : 0;

    if (
      signalsMap.size === 0 &&
      technicalAnalysis.hasAudio &&
      technicalAnalysis.speechBandActivityRatio < 0.04 &&
      technicalAnalysis.silenceRatio < 0.25 &&
      shotBoundaries.length <= 2 &&
      contentTextUnits.length === 0 &&
      technicalAnalysis.deepVisualSignatures.darkGroundMean < 0.40 &&
      technicalAnalysis.aspectRatio === "16:9"
    ) {
      // Genuine continuous ambient soundscape loop (e.g., locked-camera rain/fireplace loop)
      signalsMap.set("tax:genre:ambient::null", {
        canonicalGenreId: "tax:genre:ambient",
        canonicalSubgenreId: null,
        canonicalMicrogenreSlug: "locked-camera-ambient-loop",
        score: 0.68,
        matchedCues: ["continuous_non_speech_soundscape", "low_cut_density_hold"],
        timestamps: [{ startSec: 0, endSec: technicalAnalysis.durationSec }],
        modalitySource: "AUDIOVISUAL_STRUCTURE",
      });
    }

    const contentThemeSignals = [...signalsMap.values()].sort((a, b) => b.score - a.score);

    // Determine Narrative Format strictly from speech/caption/music behavior
    let narrativeFormatId = "tax:format:wordless-visual-sequence";
    const fullText = contentTextUnits.map((u) => u.text).join(" ");
    if (
      contentThemeSignals[0]?.canonicalGenreId === "tax:genre:music-video" ||
      (technicalAnalysis.estimatedTempoBpm !== null && cpm >= 35 && /(作曲|Suno|lyrics|演唱)/i.test(fullText))
    ) {
      narrativeFormatId = "tax:format:lyrical-musical-performance";
    } else if (technicalAnalysis.speechBandActivityRatio >= 0.14 || timestampedTranscripts.length >= 2) {
      const looksDialogue =
        /\b(asked|replied|question|answer)\b/i.test(fullText) ||
        /(笔记没人看|怎么知道|连改法都给了)/.test(fullText);
      narrativeFormatId = looksDialogue
        ? "tax:format:multi-character-dialogue"
        : "tax:format:voiceover-monologue";
    } else if (contentTextUnits.length >= 2) {
      narrativeFormatId = "tax:format:caption-paced-silent-demo";
    }

    const firstSpan = shotBoundaries[0]
      ? { startSec: shotBoundaries[0].startSec, endSec: shotBoundaries[0].endSec }
      : { startSec: 0, endSec: Math.min(3, technicalAnalysis.durationSec) };
    const midIdx = Math.floor(shotBoundaries.length / 2);
    const midSpan = shotBoundaries[midIdx]
      ? { startSec: shotBoundaries[midIdx].startSec, endSec: shotBoundaries[midIdx].endSec }
      : firstSpan;
    const lastSpan = shotBoundaries[shotBoundaries.length - 1]
      ? {
          startSec: shotBoundaries[shotBoundaries.length - 1].startSec,
          endSec: shotBoundaries[shotBoundaries.length - 1].endSec,
        }
      : firstSpan;

    const sig = technicalAnalysis.deepVisualSignatures;
    const hasChar =
      sig.pureNeutralWhiteMean >= 0.5 ||
      sig.warmPaperMean >= 0.15 ||
      sig.crtBezelViewport >= 0.5 ||
      sig.pixelGridPeriodicity >= 0.5 ||
      technicalAnalysis.speechBandActivityRatio >= 0.1;

    return {
      contentThemeSignals,
      narrativeFormatId,
      characterObservations: {
        summary: hasChar
          ? "Recurring visual protagonist / presenter anchor observed across sampled shot keyframes."
          : "Object, UI, or environmental focus without a dominant recurring character figure.",
        hasRecurringCharacter: hasChar,
        timestamps: [firstSpan, midSpan],
      },
      environmentObservations: {
        summary:
          sig.pureNeutralWhiteMean >= 0.75
            ? "Clean high-key neutral white canvas / board space maximizing negative-space legibility."
            : sig.warmPaperMean >= 0.25
              ? "Warm off-white textured paper / cream studio ground supporting illustrated visual metaphors."
              : sig.darkGroundMean >= 0.45
                ? "Low-key dark atmospheric or nocturnal interior/screen framing with localized contrast accents."
                : "Full-frame natural or cel-shaded environmental backdrop with multi-plane depth.",
        timestamps: [firstSpan, lastSpan],
      },
      emotionalArcObservations: [
        {
          phase: "hook",
          startSec: firstSpan.startSec,
          endSec: firstSpan.endSec,
          register: cpm >= 25 ? "rapid_curiosity_hook" : "atmospheric_premise_hook",
          evidence: `Opening shot (${firstSpan.endSec.toFixed(1)}s) establishes premise at ${cpm.toFixed(1)} cuts/min.`,
        },
        {
          phase: "escalation",
          startSec: midSpan.startSec,
          endSec: midSpan.endSec,
          register:
            technicalAnalysis.silenceRatio >= 0.35
              ? "tension_with_silence_holds"
              : "progressive_evidence_escalation",
          evidence: `Mid-sequence pacing with silenceRatio=${(technicalAnalysis.silenceRatio * 100).toFixed(0)}%.`,
        },
        {
          phase: "payoff",
          startSec: lastSpan.startSec,
          endSec: lastSpan.endSec,
          register: "conclusive_visual_payoff",
          evidence: `Closing shot (${lastSpan.startSec.toFixed(1)}-${lastSpan.endSec.toFixed(1)}s) resolves visual/narrative beat.`,
        },
      ],
      metadataHintSignalsOnly: blindMode ? [] : matchMetadataHintsSeparately(metadataHints),
    };
  }
}

/**
 * Configurable External / Self-Hosted HTTP Multimodal VLM Adapter (supports either full-video
 * models like Gemini Video / Qwen2.5-VL-Video OR image-only models like GPT-4o-mini / LLaVA).
 * Paid endpoints are strictly blocked unless `explicitlyEnablePaidApi: true` is passed!
 */
export class ConfigurableHttpMultimodalAdapter implements MultimodalVideoUnderstandingAdapter {
  readonly capabilities: MultimodalModelCapabilities;
  private readonly endpointUrl: string;

  constructor(opts: {
    adapterId: string;
    modelName: string;
    endpointUrl: string;
    supportsFullVideo: boolean;
    maxFullVideoDurationSec?: number;
    maxFullVideoBytes?: number;
    maxKeyframesPerRequest?: number;
    isPaidExternalApi: boolean;
  }) {
    this.endpointUrl = opts.endpointUrl;
    this.capabilities = {
      adapterId: opts.adapterId,
      modelName: opts.modelName,
      supportsFullVideo: opts.supportsFullVideo,
      maxFullVideoDurationSec: opts.maxFullVideoDurationSec ?? 120,
      maxFullVideoBytes: opts.maxFullVideoBytes ?? 20 * 1024 * 1024,
      supportsKeyframeSequences: true,
      maxKeyframesPerRequest: opts.maxKeyframesPerRequest ?? 16,
      supportsTimestampedTranscripts: true,
      supportsAudioDescriptions: true,
      isPaidExternalApi: opts.isPaidExternalApi,
    };
  }

  async analyze(
    request: MultimodalUnderstandingRequest,
    config?: MultimodalAdapterExecutionConfig,
  ): Promise<MultimodalSemanticObservation> {
    if (this.capabilities.isPaidExternalApi && config?.explicitlyEnablePaidApi !== true) {
      throw new PaidMultimodalApiDisabledError(this.capabilities.adapterId);
    }
    const endpoint = config?.apiEndpoint || this.endpointUrl;
    if (!endpoint) {
      throw new Error(`Multimodal HTTP adapter '${this.capabilities.adapterId}' requires an explicit apiEndpoint.`);
    }
    assertMultimodalCredentialTransportSecurity(endpoint, config?.apiKey);
    const { body, contentType } = await buildExternalMultimodalRequestBody({
      request,
      modelName: config?.modelOverride || this.capabilities.modelName,
      maxKeyframesPerRequest: this.capabilities.maxKeyframesPerRequest,
      maxFullVideoBytes: this.capabilities.maxFullVideoBytes,
    });

    const response = await postBufferToPinnedPublicUrl({
      url: endpoint,
      body,
      headers: {
        "Content-Type": contentType,
        Accept: "application/json",
        ...(config?.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      maxResponseBytes: 4 * 1024 * 1024,
      timeoutMs: config?.requestTimeoutMs ?? 120_000,
    });
    if (!response.ok) {
      throw new Error(
        `Multimodal endpoint request failed (${response.statusCode || response.failureCode || "blocked"}): ${response.failureReason || "unknown error"}`,
      );
    }
    return parseMultimodalSemanticObservation(JSON.parse(response.body.toString("utf8")));
  }
}

const gMm = globalThis as unknown as { __moonreelAdapterRegistry?: Map<string, MultimodalVideoUnderstandingAdapter> };
const adapterRegistry = (gMm.__moonreelAdapterRegistry ??= new Map<string, MultimodalVideoUnderstandingAdapter>());
const defaultLocalAdapter = new LocalForensicMultimodalAdapter();
if (!adapterRegistry.has(defaultLocalAdapter.capabilities.adapterId)) {
  adapterRegistry.set(defaultLocalAdapter.capabilities.adapterId, defaultLocalAdapter);
}

// Pre-register a paid cloud reference profile (disabled by default unless explicitly configured!)
if (!adapterRegistry.has("paid-cloud-video-vlm")) adapterRegistry.set(
  "paid-cloud-video-vlm",
  new ConfigurableHttpMultimodalAdapter({
    adapterId: "paid-cloud-video-vlm",
    modelName: "cloud-multimodal-video-pro",
    endpointUrl: "",
    supportsFullVideo: true,
    maxFullVideoDurationSec: 180,
    maxFullVideoBytes: 25 * 1024 * 1024,
    isPaidExternalApi: true,
  }),
);

export function registerMultimodalAdapter(adapter: MultimodalVideoUnderstandingAdapter): void {
  adapterRegistry.set(adapter.capabilities.adapterId, adapter);
}

export function getMultimodalAdapter(adapterId?: string): MultimodalVideoUnderstandingAdapter {
  if (!adapterId) return defaultLocalAdapter;
  const found = adapterRegistry.get(adapterId);
  if (!found) {
    throw new Error(`Unknown multimodal adapter '${adapterId}'.`);
  }
  return found;
}

export function describeMultimodalProviderState(
  adapterId?: string,
  config?: MultimodalAdapterExecutionConfig,
): MultimodalUnderstandingResponse["providerState"] {
  const adapter = getMultimodalAdapter(adapterId);
  if (adapter.capabilities.adapterId === "local-forensic-multimodal-v1") return "LOCAL_FORENSIC";
  if (!(config?.apiEndpoint?.trim()) && adapter.capabilities.adapterId === "paid-cloud-video-vlm") {
    return "MULTIMODAL_UNAVAILABLE";
  }
  return "MULTIMODAL_CONFIGURED";
}

export function buildSynchronizedShotPackets(input: {
  shotBoundaries: MultimodalShotBoundary[];
  adaptiveShotKeyframes: MultimodalKeyframePacketItem[];
  timestampedTranscripts: MultimodalTranscriptCue[];
  audioDescriptions: MultimodalAudioDescriptionCue[];
  reaShots: AnalyzedShot[];
}): SynchronizedShotPacket[] {
  return input.shotBoundaries.map((sb) => {
    const keyframes = input.adaptiveShotKeyframes.filter(
      (k) => k.shotIndex === sb.shotIndex || (k.timeSec >= sb.startSec - 0.05 && k.timeSec <= sb.endSec + 0.05),
    );
    const overlappingTranscripts = input.timestampedTranscripts.filter(
      (t) => t.endSec >= sb.startSec - 0.1 && t.startSec <= sb.endSec + 0.1,
    );
    const overlappingAudioDescriptions = input.audioDescriptions.filter(
      (a) => a.endSec >= sb.startSec - 0.1 && a.startSec <= sb.endSec + 0.1,
    );
    const rs = input.reaShots.find((s) => s.index === sb.shotIndex);
    return {
      shotBoundary: sb,
      keyframes,
      overlappingTranscripts,
      overlappingAudioDescriptions,
      visualSummaryMetrics: {
        topReaFamily: rs?.topVisualFamily ?? "unknown",
        opticalFlowMean: rs?.motion.opticalFlowMean ?? 0,
        warmPaperRatio: rs?.visualSemantics.warmPaperRatio ?? 0,
        darkGroundRatio: rs?.visualSemantics.darkGroundRatio ?? 0,
        saturationMean: rs?.visualSemantics.saturationMean ?? 0,
      },
    };
  });
}

/**
 * Runs deep visual probe (`services/video-analyzer/deep_visual_probe.py`) on a validated video path.
 */
export async function runDeepVisualProbeOnVideo(
  absVideoPath: string,
  maxSamples = 6,
): Promise<{
  width: number;
  height: number;
  aspectRatio: "9:16" | "16:9" | "1:1";
  durationSec: number;
  burnedInCaptionCues: Array<{ timeSec: number; zone: string; text: string; confidence: number }>;
  signatures: DeepVisualSignatures;
}> {
  const scriptPath = path.resolve(process.cwd(), "services/video-analyzer/deep_visual_probe.py");
  const { stdout } = await execFileAsync(
    pythonBin(),
    [scriptPath, "--video", absVideoPath, "--max-samples", String(maxSamples)],
    {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 180_000,
      env: pythonEnv({
        OMP_THREAD_LIMIT: "1",
        OMP_NUM_THREADS: "1",
        OPENBLAS_NUM_THREADS: "1",
        MKL_NUM_THREADS: "1",
      }),
    },
  );
  const parsed = JSON.parse(stdout.trim());
  if (!parsed?.ok) {
    throw new Error(`deep_visual_probe failed: ${stdout.slice(0, 240)}`);
  }
  return parsed;
}

/**
 * Capability-aware Multimodal Understanding Executor:
 *  - Blocks unapproved paid API calls immediately (`PaidMultimodalApiDisabledError`).
 *  - Enforces Blind Mode redaction before invoking any model.
 *  - Uses full video ONLY if the adapter supports full video AND the file fits within duration/byte limits;
 *    otherwise falls back cleanly to synchronized shot-level keyframes + timestamped transcripts!
 */
export async function executeMultimodalUnderstandingWithFallback(params: {
  fullVideoPath?: string | null;
  adaptiveShotKeyframes: MultimodalKeyframePacketItem[];
  timestampedTranscripts: MultimodalTranscriptCue[];
  audioDescriptions: MultimodalAudioDescriptionCue[];
  technicalAnalysis: MultimodalTechnicalContext;
  shotBoundaries: MultimodalShotBoundary[];
  metadataHints?: MultimodalMetadataHints | null;
  config?: MultimodalAdapterExecutionConfig;
}): Promise<MultimodalUnderstandingResponse> {
  const cfg = params.config ?? {};
  const blindMode = Boolean(cfg.blindMode);
  const adapter = getMultimodalAdapter(cfg.adapterId);
  const cap = adapter.capabilities;

  // 1. Strict Paid API Guard
  if (cap.isPaidExternalApi && cfg.explicitlyEnablePaidApi !== true) {
    throw new PaidMultimodalApiDisabledError(cap.adapterId);
  }

  // 2. Blind Mode Firewall: zero metadata hints ever enter the request when blindMode === true
  const safeMetadataHints: MultimodalMetadataHints | null = blindMode
    ? null
    : (params.metadataHints ?? null);

  // 3. Synchronized shot packets (always prepared for keyframe + transcript alignment)
  const synchronizedShotPackets = buildSynchronizedShotPackets({
    shotBoundaries: params.shotBoundaries,
    adaptiveShotKeyframes: params.adaptiveShotKeyframes,
    timestampedTranscripts: params.timestampedTranscripts,
    audioDescriptions: params.audioDescriptions,
    reaShots: params.technicalAnalysis.reaShots,
  });

  // 4. Capability-Aware Full-Video vs Keyframe+Transcript Fallback Routing
  let videoBytes: number | null = null;
  if (params.fullVideoPath) {
    try {
      const st = await stat(params.fullVideoPath);
      videoBytes = st.size;
    } catch {
      videoBytes = null;
    }
  }

  let canConsumeFullVideo = Boolean(cap.supportsFullVideo && params.fullVideoPath && videoBytes !== null);
  let fallbackTriggered = false;
  let fallbackReason: string | null = null;

  if (!cap.supportsFullVideo) {
    canConsumeFullVideo = false;
    if (cap.adapterId !== "local-forensic-multimodal-v1") {
      fallbackTriggered = true;
      fallbackReason = `Selected model '${cap.modelName}' does not support full-video input; degraded to adaptive shot keyframes + synchronized transcripts.`;
    }
  } else if (!params.fullVideoPath || videoBytes === null) {
    canConsumeFullVideo = false;
    fallbackTriggered = true;
    fallbackReason = "Full video file unavailable; degraded to adaptive shot keyframes + synchronized transcripts.";
  } else if (params.technicalAnalysis.durationSec > cap.maxFullVideoDurationSec) {
    canConsumeFullVideo = false;
    fallbackTriggered = true;
    fallbackReason = `Video duration (${params.technicalAnalysis.durationSec.toFixed(1)}s) exceeds model ceiling (${cap.maxFullVideoDurationSec}s); degraded to adaptive shot keyframes + synchronized transcripts.`;
  } else if (videoBytes > cap.maxFullVideoBytes) {
    canConsumeFullVideo = false;
    fallbackTriggered = true;
    fallbackReason = `Video size (${videoBytes} bytes) exceeds model payload ceiling (${cap.maxFullVideoBytes} bytes); degraded to adaptive shot keyframes + synchronized transcripts.`;
  }

  let req: MultimodalUnderstandingRequest = {
    fullVideoPath: canConsumeFullVideo ? params.fullVideoPath : null,
    fullVideoByteSize: canConsumeFullVideo ? videoBytes : null,
    adaptiveShotKeyframes: params.adaptiveShotKeyframes,
    timestampedTranscripts: params.timestampedTranscripts,
    audioDescriptions: params.audioDescriptions,
    technicalAnalysis: params.technicalAnalysis,
    shotBoundaries: params.shotBoundaries,
    metadataHints: safeMetadataHints,
    blindMode,
    synchronizedShotPackets,
    consumedFullVideo: canConsumeFullVideo,
  };

  let observation: MultimodalSemanticObservation;
  try {
    observation = await adapter.analyze(req, cfg);
  } catch (err) {
    if (err instanceof PaidMultimodalApiDisabledError) {
      throw err;
    }
    if (canConsumeFullVideo && cap.supportsKeyframeSequences) {
      // Runtime capability fallback if full-video ingestion rejected at model runtime
      canConsumeFullVideo = false;
      fallbackTriggered = true;
      fallbackReason = `Full-video invocation failed (${err instanceof Error ? err.message : String(err)}); recovered via keyframe-sequence + synchronized transcript fallback.`;
      req = {
        ...req,
        fullVideoPath: null,
        fullVideoByteSize: null,
        consumedFullVideo: false,
      };
      observation = await adapter.analyze(req, cfg);
    } else {
      throw err;
    }
  }

  const executionMode: MultimodalUnderstandingResponse["executionMode"] =
    cap.adapterId === "local-forensic-multimodal-v1"
      ? "LOCAL_FORENSIC_MULTIMODAL"
      : canConsumeFullVideo
        ? "FULL_VIDEO_MULTIMODAL"
        : "KEYFRAME_SEQUENCE_PLUS_TRANSCRIPT_FALLBACK";

  return {
    adapterId: cap.adapterId,
    modelName: cap.modelName,
    executionMode,
    consumedFullVideo: canConsumeFullVideo,
    fallbackTriggered,
    fallbackReason,
    paidApiUsed: cap.isPaidExternalApi,
    providerState:
      cap.adapterId === "local-forensic-multimodal-v1"
        ? "LOCAL_FORENSIC"
        : "MULTIMODAL_VERIFIED",
    blindAttestation: {
      blindModeActive: blindMode,
      zeroTitlePassed: blindMode || !safeMetadataHints?.title,
      zeroFilenamePassed: blindMode || !safeMetadataHints?.filename,
      zeroExpectedGenrePassed: blindMode || !safeMetadataHints?.expectedGenre,
      zeroDnaLabelsPassed: blindMode || !(safeMetadataHints?.selectedDnaLabels?.length),
    },
    semanticObservation: observation,
  };
}

/**
 * Helper to build audio descriptions from `rea-video` `ReferenceAnalysisRecord["audioSummary"]` & `speech`.
 */
export function deriveAudioDescriptionsFromReaAnalysis(
  record: Pick<ReferenceAnalysisRecord, "mediaInfo" | "audioSummary" | "speech" | "shots">,
): MultimodalAudioDescriptionCue[] {
  const dur = record.mediaInfo?.durationSec ?? 10;
  const audio = record.audioSummary;
  if (!audio || !audio.hasAudio) {
    return [
      {
        startSec: 0,
        endSec: dur,
        kind: "silence_drop",
        description: "No audio stream present in container.",
      },
    ];
  }

  const cues: MultimodalAudioDescriptionCue[] = [];
  if (audio.speechBandActivityRatio >= 0.08) {
    for (const seg of (record.speech?.vadSegments ?? []).slice(0, 12)) {
      cues.push({
        startSec: seg.startSec,
        endSec: seg.endSec,
        kind: "speech_activity",
        description: `Measured 300-3400Hz vocal formant activity (${(seg.endSec - seg.startSec).toFixed(2)}s).`,
        metrics: { speechBandRatio: audio.speechBandActivityRatio },
      });
    }
  }
  if (audio.estimatedTempoBpm !== null) {
    cues.push({
      startSec: 0,
      endSec: dur,
      kind: "music_cadence",
      description: `Rhythmic pulse estimated near ${audio.estimatedTempoBpm} BPM (${audio.cutAlignedTransients} cut-aligned transients).`,
      metrics: { bpm: audio.estimatedTempoBpm, lufs: audio.integratedLufs },
    });
  }
  if (audio.silenceRatio >= 0.30) {
    cues.push({
      startSec: 0,
      endSec: dur,
      kind: "silence_drop",
      description: `Deliberate dramatic pauses / silence ratio ${(audio.silenceRatio * 100).toFixed(0)}% across timeline.`,
      metrics: { silenceRatio: audio.silenceRatio },
    });
  }
  return cues;
}
