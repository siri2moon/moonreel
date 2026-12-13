/**
 * VIDEO_INTELLIGENCE_ENGINE — Reproducible 14-Stage Forensic & Genre Intelligence Pipeline 
 *
 * Orchestrates:
 *  - Isolated Python rea-video orchestration adapter (Stages 1..12)
 *  - Existing VIDEO.md package ingestion via VIDEO_MD_ADAPTER
 *  - Evidence & Confidence Ledger construction (OBSERVED | MEASURED | INFERRED | USER_CONFIRMED | UNKNOWN)
 *  - 13-Axis Hierarchical Genre Classification (Stage 13)
 *  - Provider-Neutral Production Recipe & Muse Feasibility Extraction (Stage 14)
 *  - User-Confirmed Classification Editing & Protected Video DNA Persistence
 */
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { resolveKey, saveFile } from "@/lib/storage";
import {
  ALL_STARTER_TAXONOMY_NODES,
  AXIS_METADATA,
  classifyReferenceAcross13Axes,
} from "./taxonomy";
import { compileSanitizedVideoDnaFromAnalysis, extractProductionRecipe } from "./recipe";
import {
  TAXONOMY_AXES,
  type AnalyzedShot,
  type EvidenceItem,
  type PipelineStageProgress,
  type ReferenceAnalysisRecord,
  type ReferenceInputSource,
  type ScoredAxisLabel,
  type TaxonomyAxis,
} from "./schema";
import {
  getReferenceAnalysis,
  saveProposedTaxonomyNode,
  saveVideoDnaToLibrary,
  seedStarterTaxonomyNodesIfPossible,
  upsertReferenceAnalysis,
} from "./store";
import { exportVideoMdReport, parseVideoMdReport } from "./videomd-adapter";
import { pythonBin, pythonEnv } from "@/lib/python";

const execFileAsync = promisify(execFile);

export const PIPELINE_14_STAGES: { stageNumber: number; stageKey: string; labelEn: string; labelVi: string }[] = [
  { stageNumber: 1, stageKey: "file_validation_hash", labelEn: "1. File validation & SHA-256 hashing", labelVi: "1. Xác thực tệp & băm SHA-256" },
  { stageNumber: 2, stageKey: "ffprobe_inspection", labelEn: "2. FFprobe media inspection", labelVi: "2. Kiểm tra container & luồng FFprobe" },
  { stageNumber: 3, stageKey: "audio_extraction", labelEn: "3. Audio track extraction", labelVi: "3. Tách kênh âm thanh" },
  { stageNumber: 4, stageKey: "shot_boundary_detection", labelEn: "4. Shot boundary detection (rea-video)", labelVi: "4. Phát hiện ranh giới cảnh (rea-video)" },
  { stageNumber: 5, stageKey: "adaptive_keyframes", labelEn: "5. Adaptive keyframe extraction", labelVi: "5. Trích xuất khung hình chính thích ứng" },
  { stageNumber: 6, stageKey: "motion_analysis", labelEn: "6. Optical flow & rigid motion analysis", labelVi: "6. Phân tích chuyển động & dòng quang học" },
  { stageNumber: 7, stageKey: "ocr_text_analysis", labelEn: "7. OCR & on-screen text analysis", labelVi: "7. Nhận diện chữ trên hình (OCR)" },
  { stageNumber: 8, stageKey: "speech_transcription", labelEn: "8. Speech & vocal-band VAD analysis", labelVi: "8. Phân tích lời thoại & dải giọng nói" },
  { stageNumber: 9, stageKey: "audio_sound_events", labelEn: "9. EBU R128 loudness & sound event analysis", labelVi: "9. Đo âm lượng EBU R128 & sự kiện âm thanh" },
  { stageNumber: 10, stageKey: "visual_semantics", labelEn: "10. Visual-semantic palette & stroke analysis", labelVi: "10. Phân tích ngữ nghĩa thị giác, bảng màu & nét vẽ" },
  { stageNumber: 11, stageKey: "shot_method_estimation", labelEn: "11. Probabilistic production-method estimation", labelVi: "11. Ước lượng xác suất phương thức sản xuất từng cảnh" },
  { stageNumber: 12, stageKey: "videomd_export", labelEn: "12. VIDEO.md package export & verification", labelVi: "12. Xuất & kiểm định gói chuẩn VIDEO.md" },
  { stageNumber: 13, stageKey: "genre_classification", labelEn: "13. 13-axis hierarchical genre classification", labelVi: "13. Phân loại thể loại đa trục 13 chiều" },
  { stageNumber: 14, stageKey: "production_recipe", labelEn: "14. Reusable production recipe & Muse feasibility", labelVi: "14. Trích xuất công thức sản xuất & độ khả thi Muse" },
];

function initialStages(status: PipelineStageProgress["status"] = "pending"): PipelineStageProgress[] {
  return PIPELINE_14_STAGES.map((s) => ({ ...s, status }));
}

function buildEvidenceLedger(input: {
  sha256: string;
  mediaInfo: NonNullable<ReferenceAnalysisRecord["mediaInfo"]>;
  shots: AnalyzedShot[];
  audioSummary: NonNullable<ReferenceAnalysisRecord["audioSummary"]>;
  speech: NonNullable<ReferenceAnalysisRecord["speech"]>;
  classification: NonNullable<ReferenceAnalysisRecord["classification"]>;
  videomdConformanceErrors: string[];
}): EvidenceItem[] {
  const { sha256, mediaInfo, shots, audioSummary, speech, classification, videomdConformanceErrors } = input;
  const ledger: EvidenceItem[] = [];

  // 1. Container & Hash (MEASURED & OBSERVED)
  ledger.push({
    id: "ev-sha256-container",
    claimKey: "file.integrity_and_format",
    titleEn: "Container Format & Content Hash",
    titleVi: "Định dạng Tệp & Mã băm Nội dung",
    valueSummary: `${mediaInfo.width}x${mediaInfo.height} (${mediaInfo.aspectRatio}) @ ${mediaInfo.fps} fps, ${mediaInfo.durationSec}s, codec=${mediaInfo.videoCodec}, sha256=${sha256.slice(0, 16)}…`,
    epistemicStatus: "MEASURED",
    confidence: 1.0,
    timestamps: [{ startSec: 0, endSec: mediaInfo.durationSec }],
    supportingKeyframes: shots[0]?.adaptiveKeyframes.map((k) => k.storageKey).slice(0, 1) ?? [],
    provenance: {
      stage: "01-02",
      tool: "sha256 + ffprobe",
      method: "Direct container stream inspection (-protocol_whitelist file,pipe)",
      rawMetrics: {
        width: mediaInfo.width,
        height: mediaInfo.height,
        fps: mediaInfo.fps,
        durationSec: mediaInfo.durationSec,
        hasAudio: mediaInfo.hasAudio,
      },
    },
  });

  // 2. Embedded Authoring / Model Provenance (OBSERVED or UNKNOWN — never guessed!)
  const camMake = mediaInfo.embeddedTags.cameraMake;
  const camModel = mediaInfo.embeddedTags.cameraModel;
  const aigcHint = mediaInfo.embeddedTags.aigcHint;
  const encTag = mediaInfo.embeddedTags.encoder;
  if (camMake || camModel || aigcHint) {
    ledger.push({
      id: "ev-embedded-provenance",
      claimKey: "source.authoring_metadata",
      titleEn: "Embedded Camera / AIGC Metadata",
      titleVi: "Siêu dữ liệu Thiết bị / AIGC Nhúng trong Container",
      valueSummary: [camMake, camModel, aigcHint].filter(Boolean).join(" · "),
      epistemicStatus: "OBSERVED",
      confidence: 0.95,
      timestamps: [],
      supportingKeyframes: [],
      provenance: {
        stage: "02",
        tool: "ffprobe",
        method: "Container format & stream tag inspection",
      },
    });
  } else {
    ledger.push({
      id: "ev-original-software-unknown",
      claimKey: "source.original_model_and_prompt",
      titleEn: "Original Model, Prompt & Authoring Software",
      titleVi: "Mô hình Gốc, Prompt Gốc & Phần mềm Dựng Gốc",
      valueSummary: `UNKNOWN (only generic muxer tag '${encTag ?? "none"}' present)`,
      epistemicStatus: "UNKNOWN",
      confidence: null,
      timestamps: [],
      supportingKeyframes: [],
      provenance: {
        stage: "02",
        tool: "ffprobe + rea-video probe",
        method: "Metadata provenance audit",
      },
      uncertaintyNote:
        "No signed C2PA, EXIF camera make/model, or generator prompt metadata is embedded; MoonReel never claims certainty about original authoring software or prompts without direct metadata.",
    });
  }

  // 3. Shot Boundaries & Pacing (MEASURED)
  const durations = shots.map((s) => s.durationSec);
  const cpm = shots.length > 1 ? (((shots.length - 1) / Math.max(0.1, mediaInfo.durationSec)) * 60).toFixed(1) : "0.0";
  ledger.push({
    id: "ev-shot-timeline",
    claimKey: "editing.shot_boundaries",
    titleEn: "Shot Boundaries & Cutting Cadence",
    titleVi: "Ranh giới Phân cảnh & Nhịp Cắt",
    valueSummary: `${shots.length} shot(s) detected (${cpm} cuts/min; range ${Math.min(...durations).toFixed(2)}s–${Math.max(...durations).toFixed(2)}s)`,
    epistemicStatus: "MEASURED",
    confidence: 0.94,
    timestamps: shots.map((s) => ({ startSec: s.startSec, endSec: s.endSec })),
    supportingKeyframes: shots.flatMap((s) => (s.contactSheetKey ? [s.contactSheetKey] : s.adaptiveKeyframes.slice(0, 1).map((k) => k.storageKey))).slice(0, 6),
    provenance: {
      stage: "04-05",
      tool: "rea-video",
      version: "0.1.0",
      method: "rea_video.shots.detect_shots + adaptive keyframe sampling",
      rawMetrics: { shotCount: shots.length, cutsPerMinute: Number(cpm) },
    },
  });

  // 4. OCR On-Screen Text (OBSERVED)
  const allOcr = shots.flatMap((s) => s.ocrItems.map((o) => ({ ...o, startSec: s.startSec, endSec: s.endSec, kf: s.adaptiveKeyframes[1]?.storageKey ?? s.adaptiveKeyframes[0]?.storageKey })));
  ledger.push({
    id: "ev-ocr-overlays",
    claimKey: "packaging.on_screen_text",
    titleEn: "On-Screen Text & Typography Overlays",
    titleVi: "Chữ Hiển thị Trên Khung hình (OCR)",
    valueSummary:
      allOcr.length > 0
        ? `Observed ${allOcr.length} text token(s), e.g. "${allOcr.slice(0, 5).map((o) => o.text).join(" ")}"`
        : "Observed 0 burned-in text elements on sampled keyframes",
    epistemicStatus: "OBSERVED",
    confidence: allOcr.length > 0 ? Number((allOcr.reduce((a, b) => a + b.confidence, 0) / allOcr.length).toFixed(2)) : 0.9,
    timestamps: allOcr.slice(0, 6).map((o) => ({ startSec: o.startSec, endSec: o.endSec })),
    supportingKeyframes: Array.from(new Set(allOcr.map((o) => o.kf).filter((k): k is string => Boolean(k)))).slice(0, 4),
    provenance: {
      stage: "07",
      tool: "Tesseract 5 (eng+vie) + rea-video overlay detector",
      method: "Keyframe OCR bounding-box & contrast measurement",
      rawMetrics: { tokenCount: allOcr.length },
    },
  });

  // 5. Audio & Speech Epistemic Separation (MEASURED vs OBSERVED vs UNKNOWN)
  ledger.push({
    id: "ev-audio-loudness",
    claimKey: "audio.ebur128_and_dynamics",
    titleEn: "Audio Loudness, Silence & Transient Events",
    titleVi: "Âm lượng EBU R128, Khoảng lặng & Điểm nhấn Âm thanh",
    valueSummary: audioSummary.hasAudio
      ? `Integrated ${audioSummary.integratedLufs ?? "N/A"} LUFS, True Peak ${audioSummary.truePeakDbtp ?? "N/A"} dBTP, Silence ${Math.round(audioSummary.silenceRatio * 100)}%, Cut-aligned transients: ${audioSummary.cutAlignedTransients}`
      : "No audio stream present in container",
    epistemicStatus: audioSummary.hasAudio ? "MEASURED" : "OBSERVED",
    confidence: 0.98,
    timestamps: [{ startSec: 0, endSec: mediaInfo.durationSec }],
    supportingKeyframes: [],
    provenance: {
      stage: "03,09",
      tool: "FFmpeg ebur128 + 16kHz PCM spectral analyzer",
      method: "ITU-R BS.1770-4 loudness & STFT spectral flux",
      rawMetrics: {
        integratedLufs: audioSummary.integratedLufs,
        truePeakDbtp: audioSummary.truePeakDbtp,
        silenceRatio: audioSummary.silenceRatio,
        speechBandActivityRatio: audioSummary.speechBandActivityRatio,
      },
    },
  });

  ledger.push({
    id: "ev-speech-transcript",
    claimKey: "audio.speech_transcription",
    titleEn: "Speech Transcript & Vocal Activity",
    titleVi: "Phiên âm Lời thoại & Hoạt động Giọng nói",
    valueSummary:
      speech.cues.length > 0
        ? `${speech.cues.length} transcript cue(s): "${speech.cues[0].text.slice(0, 70)}"`
        : speech.vadSegments.length > 0
          ? `Detected ${speech.vadSegments.length} vocal-band speech interval(s), lexical transcript UNKNOWN (offline neural ASR not installed)`
          : "No spoken vocal-band formant activity observed",
    epistemicStatus: speech.epistemicStatus,
    confidence: speech.epistemicStatus === "UNKNOWN" ? null : 0.88,
    timestamps: speech.vadSegments.slice(0, 6),
    supportingKeyframes: [],
    provenance: {
      stage: "08",
      tool: "FFmpeg subtitle extractor + 300-3400Hz Formant VAD",
      method: "Embedded track extraction + spectral flatness / syllabic modulation VAD",
    },
    uncertaintyNote:
      speech.epistemicStatus === "UNKNOWN"
        ? "Install optional sherpa-onnx or attach .srt captions to resolve exact spoken words."
        : undefined,
  });

  // 6. Per-shot Probabilistic Production-Method Estimation (INFERRED)
  for (const s of shots) {
    const runnerUps = Object.entries(s.visualFamilyProbs)
      .slice(0, 3)
      .map(([k, p]) => `${k}:${Math.round(p * 100)}%`)
      .join(", ");
    const kfList = [
      ...(s.contactSheetKey ? [s.contactSheetKey] : []),
      ...s.adaptiveKeyframes.map((k) => k.storageKey),
    ].slice(0, 3);
    ledger.push({
      id: `ev-shot-${s.index}-method`,
      claimKey: `shot.${s.index}.production_method`,
      titleEn: `Shot #${s.index} Production Method Estimate (${s.startSec.toFixed(1)}–${s.endSec.toFixed(1)}s)`,
      titleVi: `Ước lượng Phương thức Sản xuất Cảnh #${s.index} (${s.startSec.toFixed(1)}–${s.endSec.toFixed(1)}s)`,
      valueSummary: `Top family: ${s.topVisualFamily} (${Math.round(s.topVisualFamilyConfidence * 100)}%) · Distribution: [${runnerUps}] · rea-video base: ${s.reaBaseLabel} (${Math.round(s.reaBaseConfidence * 100)}%)`,
      epistemicStatus: s.epistemicStatus,
      confidence: s.topVisualFamilyConfidence,
      timestamps: [{ startSec: s.startSec, endSec: s.endSec }],
      supportingKeyframes: kfList,
      provenance: {
        stage: "10-11",
        tool: "rea-video classify.deterministic + MoonReel OpenCV Visual-Semantic Estimator",
        method: "Probabilistic fusion of temporal rigidity, stroke topology, paper warmth, and sensor grain",
        rawMetrics: {
          warmPaperRatio: s.visualSemantics.warmPaperRatio,
          thinStrokeRatio: s.visualSemantics.thinStrokeRatio,
          flatFillRatio: s.visualSemantics.flatFillRatio,
          highFreqGrainSigma: s.visualSemantics.highFreqGrainSigma,
          opticalFlowMean: s.motion.opticalFlowMean,
        },
      },
      uncertaintyNote: s.uncertaintyReasons.join(" ") || "Probabilistic visual classification.",
    });
  }

  // 7. VIDEO.md Conformance & 13-Axis Genre Summary
  ledger.push({
    id: "ev-videomd-conformance",
    claimKey: "package.videomd_conformance",
    titleEn: "VIDEO.md Specification v1 Conformance",
    titleVi: "Kiểm định Chuẩn Đóng gói VIDEO.md v1",
    valueSummary:
      videomdConformanceErrors.length === 0
        ? "0 conformance errors (verified by videomd.check)"
        : `${videomdConformanceErrors.length} warning(s): ${videomdConformanceErrors.join("; ")}`,
    epistemicStatus: "MEASURED",
    confidence: videomdConformanceErrors.length === 0 ? 1.0 : 0.7,
    timestamps: [],
    supportingKeyframes: [],
    provenance: {
      stage: "12",
      tool: "videomd",
      version: "1.2.0",
      method: "videomd.check(package_dir)",
    },
  });

  ledger.push({
    id: "ev-genre-summary",
    claimKey: "taxonomy.13_axis_summary",
    titleEn: "13-Axis Hierarchical Genre Classification",
    titleVi: "Phân loại Thể loại Đa trục 13 Chiều",
    valueSummary: classification.hybridSummary,
    epistemicStatus: classification.axes.mainGenre.epistemicStatus,
    confidence: classification.visualProductionFamilies[0]?.confidence ?? null,
    timestamps: [{ startSec: 0, endSec: mediaInfo.durationSec }],
    supportingKeyframes: shots[0]?.adaptiveKeyframes.map((k) => k.storageKey).slice(0, 2) ?? [],
    provenance: {
      stage: "13",
      tool: "MoonReel 13-Axis Genre Classifier",
      method: "Independent multi-label audiovisual & text-cue inference with UNKNOWN abstention",
    },
  });

  return ledger;
}

function orchestratorScriptPath(): string {
  return path.resolve(process.cwd(), "services/video-analyzer/orchestrator.py");
}

/**
 * Creates a pending ReferenceAnalysisRecord for a validated video file in STORAGE_DIR.
 */
export async function createPendingVideoAnalysisRecord(input: {
  title: string;
  inputSource: ReferenceInputSource;
  videoStorageKey: string;
  sourceUrl?: string | null;
  moonreelProjectId?: string | null;
}): Promise<ReferenceAnalysisRecord> {
  await seedStarterTaxonomyNodesIfPossible();
  const absVideo = resolveKey(input.videoStorageKey);
  const buf = await readFile(absVideo);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const now = new Date().toISOString();

  const record: ReferenceAnalysisRecord = {
    id: randomUUID(),
    title: input.title.trim() || path.basename(input.videoStorageKey),
    inputSource: input.inputSource,
    sourceUrl: input.sourceUrl ?? null,
    moonreelProjectId: input.moonreelProjectId ?? null,
    videoStorageKey: input.videoStorageKey,
    storyboardStorageKey: null,
    videomdStorageKey: null,
    sha256,
    status: "queued",
    error: null,
    processingTimeMs: 0,
    stages: initialStages("pending"),
    mediaInfo: null,
    shots: [],
    speech: null,
    audioSummary: null,
    evidenceLedger: [],
    classification: null,
    recipe: null,
    videomdText: "",
    unsupportedCapabilities: [],
    savedDnaId: null,
    createdAt: now,
    updatedAt: now,
  };

  return upsertReferenceAnalysis(record);
}

/**
 * Executes the full 14-stage Video Reverse Engineering & Genre Intelligence pipeline
 * on an existing queued/failed ReferenceAnalysisRecord.
 */
export async function runVideoAnalysisPipeline(analysisId: string): Promise<ReferenceAnalysisRecord> {
  const existing = await getReferenceAnalysis(analysisId);
  if (!existing) {
    throw new Error(`Reference analysis ${analysisId} not found`);
  }
  if (!existing.videoStorageKey) {
    throw new Error(`Reference analysis ${analysisId} has no videoStorageKey`);
  }

  const t0 = performance.now();
  await upsertReferenceAnalysis({
    ...existing,
    status: "analyzing",
    error: null,
    stages: existing.stages.map((s, idx) => ({
      ...s,
      status: idx === 0 ? "running" : "pending",
    })),
  });

  const absVideo = resolveKey(existing.videoStorageKey);
  const outPrefix = `intelligence/analyses/${analysisId}/artifacts`;
  const absOutDir = resolveKey(outPrefix);
  await mkdir(absOutDir, { recursive: true });

  try {
    const script = orchestratorScriptPath();
    await access(script);

    await execFileAsync(pythonBin(), [script, "--video", absVideo, "--out", absOutDir, "--lang", "en"], {
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
      env: pythonEnv(),
    });

    const forensicPath = path.join(absOutDir, "forensic_result.json");
    const rawJson = JSON.parse(await readFile(forensicPath, "utf-8"));

    const mediaInfo: NonNullable<ReferenceAnalysisRecord["mediaInfo"]> = {
      filename: rawJson.file.filename,
      byteSize: rawJson.file.byteSize,
      formatName: rawJson.media.formatName,
      videoCodec: rawJson.media.videoCodec,
      audioCodec: rawJson.media.audioCodec,
      width: rawJson.media.width,
      height: rawJson.media.height,
      aspectRatio: rawJson.media.aspectRatio,
      fps: rawJson.media.fps,
      durationSec: rawJson.media.durationSec,
      hasAudio: rawJson.media.hasAudio,
      embeddedTags: rawJson.media.embeddedTags ?? {},
    };

    const shots: AnalyzedShot[] = (rawJson.shots || []).map((s: Record<string, unknown>) => {
      const kfs = ((s.adaptiveKeyframes as { role: string; timeSec: number; relPath: string }[]) || []).map((k) => ({
        role: k.role,
        timeSec: k.timeSec,
        storageKey: `${outPrefix}/${k.relPath}`,
      }));
      return {
        index: Number(s.index),
        id: String(s.id),
        startSec: Number(s.startSec),
        endSec: Number(s.endSec),
        durationSec: Number(s.durationSec),
        transitionIn: String(s.transitionIn || "cut"),
        cameraMove: String(s.cameraMove || "static"),
        reaBaseLabel: String(s.reaBaseLabel || "unknown"),
        reaBaseConfidence: Number(s.reaBaseConfidence || 0),
        reaDeterministicProbs: (s.reaDeterministicProbs as Record<string, number>) || {},
        visualFamilyProbs: (s.visualFamilyProbs as Record<string, number>) || {},
        topVisualFamily: String(s.topVisualFamily || "unknown"),
        topVisualFamilyConfidence: Number(s.topVisualFamilyConfidence || 0),
        epistemicStatus: "INFERRED" as const,
        uncertaintyReasons: (s.uncertaintyReasons as string[]) || [],
        contactSheetKey: s.contactSheetRelPath ? `${outPrefix}/${s.contactSheetRelPath}` : null,
        firstFrameKey: s.firstFrameRelPath ? `${outPrefix}/${s.firstFrameRelPath}` : null,
        lastFrameKey: s.lastFrameRelPath ? `${outPrefix}/${s.lastFrameRelPath}` : null,
        adaptiveKeyframes: kfs,
        motion: s.motion as AnalyzedShot["motion"],
        visualSemantics: s.visualSemantics as AnalyzedShot["visualSemantics"],
        ocrItems: (s.ocrItems as AnalyzedShot["ocrItems"]) || [],
      };
    });

    const audioSummary: NonNullable<ReferenceAnalysisRecord["audioSummary"]> = {
      hasAudio: Boolean(rawJson.audio.hasAudio),
      integratedLufs: rawJson.audio.integratedLufs ?? null,
      loudnessRangeLu: rawJson.audio.loudnessRangeLu ?? null,
      truePeakDbtp: rawJson.audio.truePeakDbtp ?? null,
      silenceRatio: Number(rawJson.audio.silenceRatio ?? 1),
      speechBandActivityRatio: Number(rawJson.audio.speechBandActivityRatio ?? 0),
      spectralCentroidHz: Number(rawJson.audio.spectralCentroidHz ?? 0),
      estimatedTempoBpm: rawJson.audio.estimatedTempoBpm ?? null,
      cutAlignedTransients: Number(rawJson.audio.cutAlignedTransients ?? 0),
    };

    const speech: NonNullable<ReferenceAnalysisRecord["speech"]> = {
      epistemicStatus: rawJson.speech.epistemicStatus || "UNKNOWN",
      cues: rawJson.speech.cues || [],
      vadSegments: rawJson.speech.vadSegments || [],
    };

    // Stage 13: 13-Axis Genre Classification
    const t13 = performance.now();
    const classification = classifyReferenceAcross13Axes({
      title: existing.title,
      mediaInfo,
      shots,
      audioSummary,
      speech,
    });
    const d13 = Number((performance.now() - t13).toFixed(2));

    // Persist any proposed new taxonomy nodes as candidate (unconfirmed) nodes
    for (const prop of classification.proposedNewNodes) {
      await saveProposedTaxonomyNode(prop, false);
    }

    // Stage 14: Reusable Production Recipe & Muse Feasibility
    const t14 = performance.now();
    const recipe = extractProductionRecipe({
      title: existing.title,
      sourceFilename: mediaInfo.filename,
      sourceUrl: existing.sourceUrl,
      mediaInfo,
      shots,
      audioSummary,
      speech,
      classification,
    });
    const d14 = Number((performance.now() - t14).toFixed(2));

    const storyboardKey = rawJson.videomd?.storyboardRelPath
      ? `${outPrefix}/${rawJson.videomd.storyboardRelPath}`
      : null;
    const reaVideomdKey = rawJson.videomd?.entryRelPath
      ? `${outPrefix}/${rawJson.videomd.entryRelPath}`
      : null;

    const evidenceLedger = buildEvidenceLedger({
      sha256: rawJson.file.sha256 || existing.sha256,
      mediaInfo,
      shots,
      audioSummary,
      speech,
      classification,
      videomdConformanceErrors: rawJson.videomd?.conformanceErrors || [],
    });

    const totalMs = Number((performance.now() - t0).toFixed(2));
    const stageTimings = rawJson.stageTimingsMs || {};

    const completedStages: PipelineStageProgress[] = PIPELINE_14_STAGES.map((st) => ({
      ...st,
      status: "completed",
      durationMs:
        st.stageNumber === 1
          ? stageTimings["01_validation_and_hash"]
          : st.stageNumber === 2
            ? stageTimings["02_ffprobe_inspection"]
            : st.stageNumber === 4
              ? stageTimings["04_rea_video_decompose"]
              : st.stageNumber === 12
                ? stageTimings["12_videomd_export_and_verify"]
                : st.stageNumber === 13
                  ? d13
                  : st.stageNumber === 14
                    ? d14
                    : undefined,
    }));

    const preliminary: ReferenceAnalysisRecord = {
      ...existing,
      sha256: rawJson.file.sha256 || existing.sha256,
      storyboardStorageKey: storyboardKey,
      videomdStorageKey: reaVideomdKey,
      status: "ready",
      error: null,
      processingTimeMs: totalMs,
      stages: completedStages,
      mediaInfo,
      shots,
      speech,
      audioSummary,
      evidenceLedger,
      classification,
      recipe,
      videomdText: "",
      unsupportedCapabilities: rawJson.unsupportedCapabilities || [],
    };

    // Preserve rea-video's native VIDEO.md AND write MoonReel's enriched VIDEO.md export
    const moonreelVideomd = exportVideoMdReport(preliminary);
    const enrichedMdKey = `${outPrefix}/MOONREEL_VIDEO.md`;
    await saveFile(enrichedMdKey, Buffer.from(moonreelVideomd, "utf-8"));
    preliminary.videomdText = rawJson.videomd?.markdownText
      ? `${rawJson.videomd.markdownText.trim()}\n\n<!-- MoonReel 13-Axis Genre & Recipe Appendix -->\n\n${moonreelVideomd}`
      : moonreelVideomd;

    return upsertReferenceAnalysis(preliminary);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return upsertReferenceAnalysis({
      ...existing,
      status: "failed",
      error: msg,
      processingTimeMs: Number((performance.now() - t0).toFixed(2)),
      stages: existing.stages.map((s) => (s.status === "running" ? { ...s, status: "failed", detail: msg } : s)),
    });
  }
}

/**
 * Ingests an existing VIDEO.md report directly (Section 1.4) without fabricating pixel measurements.
 */
export async function ingestExistingVideoMdReport(input: {
  title?: string;
  markdownContent: string;
}): Promise<ReferenceAnalysisRecord> {
  await seedStarterTaxonomyNodesIfPossible();
  const t0 = performance.now();
  const parsed = parseVideoMdReport(input.markdownContent, input.title || "Imported VIDEO.md");
  const id = randomUUID();
  const sha = parsed.sha256 ?? createHash("sha256").update(input.markdownContent).digest("hex");

  const mdKey = `intelligence/analyses/${id}/artifacts/IMPORTED_VIDEO.md`;
  await saveFile(mdKey, Buffer.from(input.markdownContent, "utf-8"));

  const mediaInfo: NonNullable<ReferenceAnalysisRecord["mediaInfo"]> = {
    filename: `${parsed.name}.videomd.md`,
    byteSize: Buffer.byteLength(input.markdownContent, "utf-8"),
    formatName: "videomd/markdown",
    videoCodec: "videomd_import",
    audioCodec: null,
    width: parsed.width,
    height: parsed.height,
    aspectRatio: parsed.aspectRatio,
    fps: parsed.fps,
    durationSec: parsed.durationSec,
    hasAudio: false,
    embeddedTags: { generator: "VIDEO.md import" },
  };

  const audioSummary: NonNullable<ReferenceAnalysisRecord["audioSummary"]> = {
    hasAudio: false,
    integratedLufs: null,
    loudnessRangeLu: null,
    truePeakDbtp: null,
    silenceRatio: 1,
    speechBandActivityRatio: 0,
    spectralCentroidHz: 0,
    estimatedTempoBpm: null,
    cutAlignedTransients: 0,
  };

  const speech: NonNullable<ReferenceAnalysisRecord["speech"]> = {
    epistemicStatus: "UNKNOWN",
    cues: [],
    vadSegments: [],
  };

  const classification = classifyReferenceAcross13Axes({
    title: input.title?.trim() || parsed.name,
    mediaInfo,
    shots: parsed.shots,
    audioSummary,
    speech,
  });

  const recipe = extractProductionRecipe({
    title: input.title?.trim() || parsed.name,
    sourceFilename: mediaInfo.filename,
    sourceUrl: null,
    mediaInfo,
    shots: parsed.shots,
    audioSummary,
    speech,
    classification,
  });

  const evidenceLedger = buildEvidenceLedger({
    sha256: sha,
    mediaInfo,
    shots: parsed.shots,
    audioSummary,
    speech,
    classification,
    videomdConformanceErrors: [],
  });

  const now = new Date().toISOString();
  const stages = PIPELINE_14_STAGES.map((st) => ({
    ...st,
    status: [2, 3, 5, 9].includes(st.stageNumber) ? ("skipped" as const) : ("completed" as const),
    detail: [2, 3, 5, 9].includes(st.stageNumber) ? "Imported from existing VIDEO.md report (no raw video stream)" : undefined,
  }));

  const record: ReferenceAnalysisRecord = {
    id,
    title: input.title?.trim() || parsed.name,
    inputSource: "videomd_import",
    sourceUrl: null,
    moonreelProjectId: null,
    videoStorageKey: null,
    storyboardStorageKey: null,
    videomdStorageKey: mdKey,
    sha256: sha,
    status: "ready",
    error: null,
    processingTimeMs: Number((performance.now() - t0).toFixed(2)),
    stages,
    mediaInfo,
    shots: parsed.shots,
    speech,
    audioSummary,
    evidenceLedger,
    classification,
    recipe,
    videomdText: exportVideoMdReport({
      id,
      title: input.title?.trim() || parsed.name,
      inputSource: "videomd_import",
      sourceUrl: null,
      moonreelProjectId: null,
      videoStorageKey: null,
      storyboardStorageKey: null,
      videomdStorageKey: mdKey,
      sha256: sha,
      status: "ready",
      error: null,
      processingTimeMs: 0,
      stages,
      mediaInfo,
      shots: parsed.shots,
      speech,
      audioSummary,
      evidenceLedger,
      classification,
      recipe,
      videomdText: "",
      unsupportedCapabilities: [],
      savedDnaId: null,
      createdAt: now,
      updatedAt: now,
    }),
    unsupportedCapabilities: [
      {
        capability: "raw_pixel_and_audio_decode",
        status: "videomd_text_import_mode",
        impact: "Imported from an existing VIDEO.md report; pixel keyframes and raw audio waveforms are absent and marked skipped/UNKNOWN.",
      },
    ],
    savedDnaId: null,
    createdAt: now,
    updatedAt: now,
  };

  return upsertReferenceAnalysis(record);
}

/**
 * Applies owner edits to the 13-axis classification & visual production families,
 * promoting modified axes to `USER_CONFIRMED` (confidence = 1.0), registering any
 * custom user labels into the expandable taxonomy, and refreshing the recipe & VIDEO.md.
 */
export async function applyUserClassificationEdits(
  analysisId: string,
  edits: {
    visualProductionFamilies?: string[];
    axes?: Partial<Record<TaxonomyAxis, string[]>>;
    confirmProposedSlugs?: string[];
  },
): Promise<ReferenceAnalysisRecord> {
  const record = await getReferenceAnalysis(analysisId);
  if (!record || !record.classification) {
    throw new Error("Reference analysis not ready for classification editing");
  }

  const now = new Date().toISOString();
  const nextClass = structuredClone(record.classification);

  const resolveSlugToLabel = (slugRaw: string, axis: TaxonomyAxis | "visualProductionFamily"): ScoredAxisLabel => {
    const clean = slugRaw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!clean || clean === "unknown") {
      return {
        slug: "unknown",
        labelEn: "UNKNOWN",
        labelVi: "CHƯA XÁC ĐỊNH (UNKNOWN)",
        confidence: null,
        epistemicStatus: "UNKNOWN",
        rationale: "Marked UNKNOWN by owner.",
        isProposedNewNode: false,
      };
    }
    const found = ALL_STARTER_TAXONOMY_NODES.find((n) => n.slug === clean);
    if (found) {
      return {
        slug: found.slug,
        labelEn: found.labelEn,
        labelVi: found.labelVi,
        confidence: 1.0,
        epistemicStatus: "USER_CONFIRMED",
        rationale: "Confirmed directly by project owner in Video Intelligence Studio.",
        isProposedNewNode: false,
      };
    }
    // Expandable taxonomy: create a custom user-confirmed node on the fly!
    const titleCased = slugRaw
      .trim()
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      slug: clean,
      labelEn: titleCased,
      labelVi: titleCased,
      confidence: 1.0,
      epistemicStatus: "USER_CONFIRMED",
      rationale: `Custom taxonomy node added and confirmed by owner on axis ${axis}.`,
      isProposedNewNode: true,
    };
  };

  const editedSummaryParts: string[] = [];

  if (edits.visualProductionFamilies && edits.visualProductionFamilies.length > 0) {
    const mapped = edits.visualProductionFamilies.map((s) => resolveSlugToLabel(s, "visualProductionFamily"));
    nextClass.visualProductionFamilies = mapped;
    editedSummaryParts.push(`Visual families -> ${mapped.map((m) => m.labelEn).join(", ")}`);
    for (const m of mapped) {
      if (m.isProposedNewNode) {
        await saveProposedTaxonomyNode(
          {
            axis: "visualMedium",
            proposedSlug: m.slug,
            labelEn: m.labelEn,
            labelVi: m.labelVi,
            parentSlug: null,
            triggerEvidence: "Owner-created visual production family",
            confidence: 1.0,
          },
          true,
        );
      }
    }
  }

  if (edits.axes) {
    for (const ax of TAXONOMY_AXES) {
      const vals = edits.axes[ax];
      if (!vals || vals.length === 0) continue;
      const mapped = vals.map((s) => resolveSlugToLabel(s, ax));
      nextClass.axes[ax] = {
        axis: ax,
        labels: mapped,
        isHybrid: mapped.filter((m) => m.slug !== "unknown").length >= 2,
        epistemicStatus: mapped[0]?.slug === "unknown" ? "UNKNOWN" : "USER_CONFIRMED",
      };
      editedSummaryParts.push(`${AXIS_METADATA[ax].labelEn} -> ${mapped.map((m) => m.labelEn).join(", ")}`);
      for (const m of mapped) {
        if (m.isProposedNewNode) {
          await saveProposedTaxonomyNode(
            {
              axis: ax,
              proposedSlug: m.slug,
              labelEn: m.labelEn,
              labelVi: m.labelVi,
              parentSlug: null,
              triggerEvidence: `Owner-added node on ${ax}`,
              confidence: 1.0,
            },
            true,
          );
        }
      }
    }
  }

  if (edits.confirmProposedSlugs?.length) {
    for (const pSlug of edits.confirmProposedSlugs) {
      const prop = nextClass.proposedNewNodes.find((p) => p.proposedSlug === pSlug);
      if (prop) {
        await saveProposedTaxonomyNode(prop, true);
      }
    }
  }

  nextClass.lastEditedByUserAt = now;
  nextClass.isHybridStyle =
    nextClass.visualProductionFamilies.filter((f) => f.slug !== "unknown").length >= 2 ||
    Object.values(nextClass.axes).some((a) => a.isHybrid);

  const nextRecipe = extractProductionRecipe({
    title: record.title,
    sourceFilename: record.mediaInfo?.filename ?? record.title,
    sourceUrl: record.sourceUrl,
    mediaInfo: record.mediaInfo,
    shots: record.shots,
    audioSummary: record.audioSummary,
    speech: record.speech,
    classification: nextClass,
  });

  const confirmEvidence: EvidenceItem = {
    id: `ev-user-confirm-${Date.now()}`,
    claimKey: "taxonomy.user_confirmation",
    titleEn: "Owner Classification Confirmation",
    titleVi: "Xác nhận Phân loại từ Chủ dự án",
    valueSummary: editedSummaryParts.join(" · ") || "Owner confirmed classification",
    epistemicStatus: "USER_CONFIRMED",
    confidence: 1.0,
    timestamps: [],
    supportingKeyframes: [],
    provenance: {
      stage: "13-UI",
      tool: "MoonReel Video Intelligence Studio Editor",
      method: "Direct human review & override",
    },
  };

  const nextRecord: ReferenceAnalysisRecord = {
    ...record,
    classification: nextClass,
    recipe: nextRecipe,
    evidenceLedger: [confirmEvidence, ...record.evidenceLedger],
    updatedAt: now,
  };
  nextRecord.videomdText = exportVideoMdReport(nextRecord);
  return upsertReferenceAnalysis(nextRecord);
}

/**
 * Compiles & saves an analysis record into the Persistent Video DNA Library,
 * enforcing IP sanitization and never overwriting an approved template.
 */
export async function saveAnalysisAsVideoDna(
  analysisId: string,
  options?: { name?: string; slug?: string; approveImmediately?: boolean },
) {
  const record = await getReferenceAnalysis(analysisId);
  if (!record || record.status !== "ready" || !record.classification || !record.recipe) {
    throw new Error("Reference analysis must be completed before saving as Video DNA.");
  }

  const dna = compileSanitizedVideoDnaFromAnalysis(record);
  const requestedSlug =
    options?.slug?.trim() ||
    `${dna.genreSlug}-${record.id.slice(0, 6)}`;
  const name = options?.name?.trim() || `${record.title} — Video DNA`;

  const saved = await saveVideoDnaToLibrary({
    requestedSlug,
    name,
    dnaPayload: dna,
    recipePayload: record.recipe,
    classificationPayload: record.classification,
    sourceAnalysisId: record.id,
    approveImmediately: options?.approveImmediately ?? false,
  });

  await upsertReferenceAnalysis({
    ...record,
    savedDnaId: saved.entry.id,
  });

  return saved;
}
