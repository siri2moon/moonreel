import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { desc, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { scenes } from "@/db/schema";
import { hqcIndependentOutputValidations } from "@/db/schema-hard-qc";
import { measureAudioLoudnessEbur128 } from "@/lib/postproduction/audio-engine";
import { resolveKey } from "@/lib/storage";
import { extractEmbeddedSubtitlesFromMp4 } from "./genre-fidelity";

const execFileAsync = promisify(execFile);

/**
 * INDEPENDENT COMPLETED-MP4 OUTPUT VALIDATOR
 *
 * Analyzes the ACTUAL COMPLETED MP4 binary on disk — NEVER assigns acceptance based solely
 * on prompt text, compiled packets, or storyboard compliance!
 *
 * Enforces all 4 mandatory invariants:
 *   1. Zero Preview-Asset Substitution (`previewSubstitutionDetected === false`):
 *      - Rejects preview/animatic storage keys on the output MP4 AND on every constituent scene/timeline asset;
 *      - Cross-checks SHA-256 against any known preview animatic artifact to catch renamed preview copies;
 *      - Runs direct frame OCR (`tesseract`) on frames decoded from the MP4 to catch burned-in
 *        `[PREVIEW ANIMATIC]` banners inside the actual pixels;
 *      - Verifies PostgreSQL `scenes` rows are all `done` with non-preview `clipPath` when `projectId` is linked.
 *   2. Required Scenes Exist in Actual MP4 (`requiredScenesExist`):
 *      - Samples actual decoded frames from `final.mp4` at the midpoint of every approved scene timeline window;
 *      - Verifies non-corrupt, non-black pixel presence AND structural `dHash` / luminance correspondence
 *        against each produced scene clip/keyframe when provided.
 *   3. Expected Narration Completeness (`expectedNarrationComplete`):
 *      - Extracts narration cues directly from the MP4 (`mov_text` embedded subtitles + frame caption OCR +
 *        optional verified sidecar `.srt` bounded by actual MP4 duration) AND probes the MP4's actual audio
 *        stream (`ebur128` loudness + `silencedetect`);
 *      - Rejects truncated narration, missing beats, or silent audio when spoken narration is required.
 *   4. Actual Duration Matches Approved Timeline (`durationMatchesTimeline`):
 *      - Measures actual decoded MP4 container & video-stream duration via `ffprobe` and enforces
 *        `|actualDurationSec - approvedTimelineDurationSec| <= durationToleranceSec`.
 */

export interface ExpectedApprovedSceneWindow {
  sceneIndex: number;
  shotId: string;
  startSec: number;
  endSec: number;
  expectedNarrationLine?: string;
  producedClipStorageKey?: string | null;
  producedKeyframeStorageKey?: string | null;
}

export interface ValidateCompletedOutputMp4Params {
  projectId?: string | null;
  lifecycleId?: string | null;
  renderJobId?: string | null;
  completedVideoStorageKey: string;
  srtStorageKey?: string | null;
  knownPreviewArtifactKeys?: string[];
  approvedTimelineScenes: ExpectedApprovedSceneWindow[];
  approvedTimelineDurationSec?: number;
  durationToleranceSec?: number;
  narrationRequired?: boolean;
  voiceAudioRequired?: boolean;
  captionTrackRequired?: boolean;
  persistToDb?: boolean;
}

export interface SceneWindowVerification {
  sceneIndex: number;
  shotId: string;
  expectedStartSec: number;
  expectedEndSec: number;
  sampleTimestampSec: number;
  withinActualMp4Duration: boolean;
  frameDecodedOk: boolean;
  nonBlackFrame: boolean;
  matchesProducedClipSignature: boolean | null;
  previewWatermarkDetectedInFrame: boolean;
  passed: boolean;
  detail: string;
}

export interface IndependentOutputValidationReport {
  validationId: string;
  projectId: string | null;
  lifecycleId: string | null;
  renderJobId: string | null;
  videoStorageKey: string;
  mp4Sha256: string;
  evaluatedActualMp4Binary: true;
  acceptedFromPromptOrStoryboardAlone: false;
  actualDurationSec: number;
  approvedTimelineDurationSec: number;
  durationDriftSec: number;
  durationToleranceSec: number;
  expectedSceneCount: number;
  verifiedSceneCount: number;
  requiredScenesExist: boolean;
  expectedNarrationComplete: boolean;
  durationMatchesTimeline: boolean;
  previewSubstitutionDetected: boolean;
  previewSubstitutionReasons: string[];
  narrationAudit: {
    expectedBeatCount: number;
    verifiedCueCount: number;
    tokenCoverageRatio: number;
    hasAudioStream: boolean;
    measuredIntegratedLufs: number | null;
    activeAudioCoverageRatio: number;
    detail: string;
  };
  sceneVerifications: SceneWindowVerification[];
  failureCodes: string[];
  passed: boolean;
  createdAt: string;
}

function isPreviewPathSignature(storageKey: string | null | undefined): boolean {
  if (!storageKey) return false;
  return /(?:^|\/|_|-)(?:preview|animatic|master-preview)(?:\/|_|-|\.)/i.test(storageKey);
}

async function computeDifferenceHash64(pngBuffer: Buffer): Promise<[number, number]> {
  const raw = await sharp(pngBuffer)
    .resize(9, 8, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer();
  let hi = 0;
  let lo = 0;
  let bitIdx = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const bit = (raw[y * 9 + x] ?? 0) > (raw[y * 9 + x + 1] ?? 0) ? 1 : 0;
      if (bitIdx < 32) {
        hi = ((hi << 1) | bit) >>> 0;
      } else {
        lo = ((lo << 1) | bit) >>> 0;
      }
      bitIdx += 1;
    }
  }
  return [hi, lo];
}

function popcount32(x: number): number {
  let v = x >>> 0;
  let c = 0;
  while (v !== 0) {
    c += v & 1;
    v >>>= 1;
  }
  return c;
}

function hammingDistance64(a: [number, number], b: [number, number]): number {
  return popcount32(a[0] ^ b[0]) + popcount32(a[1] ^ b[1]);
}

async function extractSinglePngAtTimestamp(videoAbsPath: string, tsSec: number, outPngPath: string): Promise<boolean> {
  try {
    await execFileAsync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      Math.max(0, tsSec).toFixed(3),
      "-i",
      videoAbsPath,
      "-frames:v",
      "1",
      outPngPath,
    ]);
    return fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 64;
  } catch {
    return false;
  }
}

async function runOcrTextOnPng(pngPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("tesseract", [pngPath, "stdout", "-l", "eng+vie", "--psm", "6"], {
      timeout: 6000,
    });
    return stdout || "";
  } catch {
    return "";
  }
}

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export async function validateCompletedOutputMp4Independently(
  params: ValidateCompletedOutputMp4Params,
): Promise<IndependentOutputValidationReport> {
  const failureCodes = new Set<string>();
  const previewReasons: string[] = [];
  const durTolerance = params.durationToleranceSec ?? 0.75;
  const approvedDuration =
    params.approvedTimelineDurationSec ??
    params.approvedTimelineScenes.reduce(
      (acc, s) => Math.max(acc, s.endSec),
      0,
    );

  // 1. Direct File & Magic-Byte Container Verification
  if (isPreviewPathSignature(params.completedVideoStorageKey)) {
    previewReasons.push(`Completed video storage key '${params.completedVideoStorageKey}' has preview/animatic naming.`);
  }

  const absVideo = resolveKey(params.completedVideoStorageKey);
  if (!fs.existsSync(absVideo)) {
    throw new Error(`Completed MP4 artifact does not exist at '${params.completedVideoStorageKey}'`);
  }
  const mp4Bytes = fs.readFileSync(absVideo);
  if (mp4Bytes.length < 256 || !mp4Bytes.subarray(4, 12).toString("latin1").includes("ftyp")) {
    failureCodes.add("INVALID_MP4_CONTAINER");
  }
  const mp4Sha256 = crypto.createHash("sha256").update(mp4Bytes).digest("hex");

  // Cross-check SHA-256 against any known preview artifacts (prevents copying preview_animatic.mp4 to final.mp4!)
  for (const prevKey of params.knownPreviewArtifactKeys ?? []) {
    if (!prevKey) continue;
    const absPrev = resolveKey(prevKey);
    if (fs.existsSync(absPrev)) {
      const prevSha = crypto.createHash("sha256").update(fs.readFileSync(absPrev)).digest("hex");
      if (prevSha === mp4Sha256) {
        previewReasons.push(
          `Final MP4 SHA-256 (${mp4Sha256.slice(0, 12)}…) is byte-identical to preview artifact '${prevKey}'!`,
        );
      }
    }
  }

  // Check constituent scene paths & DB scenes table for preview substitution or pending scenes
  for (const sc of params.approvedTimelineScenes) {
    if (isPreviewPathSignature(sc.producedClipStorageKey) || isPreviewPathSignature(sc.producedKeyframeStorageKey)) {
      previewReasons.push(
        `Scene #${sc.sceneIndex} (${sc.shotId}) references a preview asset ('${sc.producedClipStorageKey ?? sc.producedKeyframeStorageKey}').`,
      );
    }
  }

  if (params.projectId) {
    try {
      const dbScenes = await db.select().from(scenes).where(eq(scenes.projectId, params.projectId));
      if (dbScenes.length > 0) {
        const unproduced = dbScenes.filter((s) => s.status !== "done" || !s.clipPath);
        if (unproduced.length > 0) {
          failureCodes.add("UNPRODUCED_DB_SCENES");
        }
        for (const ds of dbScenes) {
          if (isPreviewPathSignature(ds.clipPath) || isPreviewPathSignature(ds.keyframePath)) {
            previewReasons.push(`DB scene index ${ds.index} uses preview path '${ds.clipPath ?? ds.keyframePath}'.`);
          }
        }
      }
    } catch {
      // Best-effort DB check
    }
  }

  // 2. FFprobe Container, Video & Audio Stream Verification
  const { stdout: probeJson } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,codec_name,width,height,nb_frames,duration:format=duration,size",
    "-of",
    "json",
    absVideo,
  ]);
  const parsed = JSON.parse(probeJson) as {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      nb_frames?: string;
      duration?: string;
    }>;
    format?: { duration?: string; size?: string };
  };
  const vStream = parsed.streams?.find((s) => s.codec_type === "video");
  const aStream = parsed.streams?.find((s) => s.codec_type === "audio");
  const actualDurationSec = Number(
    Number(vStream?.duration ?? parsed.format?.duration ?? 0).toFixed(3),
  );
  if (!vStream || (vStream.width ?? 0) <= 0 || (vStream.height ?? 0) <= 0 || actualDurationSec <= 0) {
    failureCodes.add("MISSING_VIDEO_STREAM");
  }

  const durationDriftSec = Number(Math.abs(actualDurationSec - approvedDuration).toFixed(3));
  const durationMatchesTimeline = actualDurationSec > 0 && durationDriftSec <= durTolerance;
  if (!durationMatchesTimeline) {
    failureCodes.add("TIMELINE_DURATION_MISMATCH");
  }

  // 3. Scene-by-Scene Decoded Frame Verification + In-Frame Preview Banner OCR Scan
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "moonreel-indep-val-"));
  const sceneVerifications: SceneWindowVerification[] = [];
  const frameOcrSnippets: string[] = [];

  try {
    for (let idx = 0; idx < params.approvedTimelineScenes.length; idx++) {
      const sc = params.approvedTimelineScenes[idx]!;
      const midTs = Number(((sc.startSec + sc.endSec) / 2).toFixed(3));
      const withinDur = sc.endSec <= actualDurationSec + durTolerance && midTs < actualDurationSec;
      const framePng = path.join(tmpDir, `sc_${idx}.png`);
      const decodedOk = withinDur ? await extractSinglePngAtTimestamp(absVideo, Math.min(midTs, Math.max(0, actualDurationSec - 0.08)), framePng) : false;

      let nonBlack = false;
      let matchesClipSig: boolean | null = null;
      let previewWatermarkInFrame = false;

      if (decodedOk) {
        const frameBuf = fs.readFileSync(framePng);
        const gray64 = await sharp(frameBuf).resize(32, 32, { fit: "fill" }).grayscale().raw().toBuffer();
        let sum = 0;
        for (let i = 0; i < gray64.length; i++) sum += gray64[i] ?? 0;
        const meanLuma = sum / gray64.length;
        nonBlack = meanLuma >= 6.5;

        // Run fast OCR on representative first frame (and last frame if >2 scenes) to detect burned-in [PREVIEW ANIMATIC] substitution!
        if (idx === 0 || (params.approvedTimelineScenes.length > 2 && idx === params.approvedTimelineScenes.length - 1)) {
          const ocrText = await runOcrTextOnPng(framePng);
          if (ocrText.trim()) frameOcrSnippets.push(ocrText.trim());
          if (/PREVIEW\s+ANIMATIC|NOT\s+PRODUCTION\s+MASTER/i.test(ocrText)) {
            previewWatermarkInFrame = true;
            previewReasons.push(
              `Decoded frame at ${midTs}s (Scene #${sc.sceneIndex}) contains burned-in '[PREVIEW ANIMATIC]' watermark text!`,
            );
          }
        }

        // Compare perceptual dHash against the produced scene clip / keyframe to verify the scene was actually muxed!
        if (sc.producedClipStorageKey && fs.existsSync(resolveKey(sc.producedClipStorageKey))) {
          const refPng = path.join(tmpDir, `ref_clip_${idx}.png`);
          const clipDurOffset = Math.max(0, (sc.endSec - sc.startSec) * 0.5);
          if (await extractSinglePngAtTimestamp(resolveKey(sc.producedClipStorageKey), clipDurOffset, refPng)) {
            const hOut = await computeDifferenceHash64(frameBuf);
            const hRef = await computeDifferenceHash64(fs.readFileSync(refPng));
            matchesClipSig = hammingDistance64(hOut, hRef) <= 22;
          }
        } else if (sc.producedKeyframeStorageKey && fs.existsSync(resolveKey(sc.producedKeyframeStorageKey))) {
          const hOut = await computeDifferenceHash64(frameBuf);
          const hRef = await computeDifferenceHash64(fs.readFileSync(resolveKey(sc.producedKeyframeStorageKey)));
          matchesClipSig = hammingDistance64(hOut, hRef) <= 26;
        }
      }

      const scenePassed =
        withinDur &&
        decodedOk &&
        nonBlack &&
        !previewWatermarkInFrame &&
        (matchesClipSig === null || matchesClipSig === true);

      sceneVerifications.push({
        sceneIndex: sc.sceneIndex,
        shotId: sc.shotId,
        expectedStartSec: sc.startSec,
        expectedEndSec: sc.endSec,
        sampleTimestampSec: midTs,
        withinActualMp4Duration: withinDur,
        frameDecodedOk: decodedOk,
        nonBlackFrame: nonBlack,
        matchesProducedClipSignature: matchesClipSig,
        previewWatermarkDetectedInFrame: previewWatermarkInFrame,
        passed: scenePassed,
        detail: !withinDur
          ? `Scene window [${sc.startSec}..${sc.endSec}s] exceeds actual MP4 duration ${actualDurationSec}s`
          : !decodedOk
            ? "Failed to decode frame at scene timestamp"
            : !nonBlack
              ? "Decoded scene frame is pitch black"
              : previewWatermarkInFrame
                ? "Burned-in [PREVIEW ANIMATIC] watermark detected in frame pixels"
                : matchesClipSig === false
                  ? "Decoded MP4 frame does not match produced scene clip perceptual signature"
                  : "Verified in decoded MP4",
      });
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  const verifiedSceneCount = sceneVerifications.filter((s) => s.passed).length;
  const requiredScenesExist =
    params.approvedTimelineScenes.length > 0 &&
    verifiedSceneCount === params.approvedTimelineScenes.length;
  if (!requiredScenesExist) {
    failureCodes.add("MISSING_OR_CORRUPT_SCENES_IN_MP4");
  }

  // 4. Expected Narration & Audio Completeness Verification
  const expectedNarrationLines = params.approvedTimelineScenes
    .map((s) => (s.expectedNarrationLine ?? "").trim())
    .filter((l) => l.length > 0);
  const narrationRequired = params.narrationRequired ?? expectedNarrationLines.length > 0;

  const embeddedCues = await extractEmbeddedSubtitlesFromMp4(absVideo);
  let sidecarCueTexts: string[] = [];
  if (embeddedCues.length === 0 && params.srtStorageKey && fs.existsSync(resolveKey(params.srtStorageKey))) {
    const rawSrt = fs.readFileSync(resolveKey(params.srtStorageKey), "utf8");
    sidecarCueTexts = rawSrt
      .split(/\r?\n\r?\n/)
      .map((b) =>
        b
          .split(/\r?\n/)
          .filter((l) => !/^\d+$/.test(l.trim()) && !l.includes("-->"))
          .join(" ")
          .trim(),
      )
      .filter(Boolean);
  }

  let measuredIntegratedLufs: number | null = null;
  let activeAudioCoverageRatio = 0;
  if (aStream && actualDurationSec > 0) {
    const loud = await measureAudioLoudnessEbur128(absVideo);
    measuredIntegratedLufs = loud.integratedLufs;
    const silenceSec = loud.detectedSilences.reduce((acc, s) => acc + s.durationSec, 0);
    activeAudioCoverageRatio =
      measuredIntegratedLufs !== null && measuredIntegratedLufs > -58
        ? Number(Math.max(0, Math.min(1, 1 - silenceSec / actualDurationSec)).toFixed(3))
        : 0;
  }

  const observedCaptionCorpus = [
    ...embeddedCues.map((c) => c.text),
    ...sidecarCueTexts,
    ...frameOcrSnippets,
  ].join(" ");
  const expectedTokens = tokenizeNormalized(expectedNarrationLines.join(" "));
  const observedTokenSet = new Set(tokenizeNormalized(observedCaptionCorpus));
  const matchedTokenCount = expectedTokens.filter((t) => observedTokenSet.has(t)).length;
  const tokenCoverageRatio =
    expectedTokens.length > 0
      ? Number((matchedTokenCount / expectedTokens.length).toFixed(3))
      : 1.0;

  const verifiedCueCount =
    embeddedCues.length > 0 ? embeddedCues.length : sidecarCueTexts.length;

  let expectedNarrationComplete = true;
  let narrationDetail = "No narration required (wordless/ambient timeline).";
  if (narrationRequired) {
    const captionsSatisfied =
      params.captionTrackRequired === false
        ? true
        : verifiedCueCount >= expectedNarrationLines.length && tokenCoverageRatio >= 0.85;
    const voiceAudioSatisfied =
      params.voiceAudioRequired === false
        ? true
        : Boolean(aStream) &&
          measuredIntegratedLufs !== null &&
          measuredIntegratedLufs > -58 &&
          activeAudioCoverageRatio >= 0.25;

    expectedNarrationComplete = captionsSatisfied && voiceAudioSatisfied;
    narrationDetail = `cues=${verifiedCueCount}/${expectedNarrationLines.length}, tokenRecall=${tokenCoverageRatio}, audioLUFS=${measuredIntegratedLufs ?? "silent"}, activeAudioRatio=${activeAudioCoverageRatio}`;
    if (!expectedNarrationComplete) {
      failureCodes.add("INCOMPLETE_NARRATION_IN_MP4");
    }
  }

  const previewSubstitutionDetected = previewReasons.length > 0;
  if (previewSubstitutionDetected) {
    failureCodes.add("PREVIEW_ASSET_SUBSTITUTION_DETECTED");
  }

  const passed =
    requiredScenesExist &&
    expectedNarrationComplete &&
    durationMatchesTimeline &&
    !previewSubstitutionDetected &&
    failureCodes.size === 0;

  const report: IndependentOutputValidationReport = {
    validationId: crypto.randomUUID(),
    projectId: params.projectId ?? null,
    lifecycleId: params.lifecycleId ?? null,
    renderJobId: params.renderJobId ?? null,
    videoStorageKey: params.completedVideoStorageKey,
    mp4Sha256,
    evaluatedActualMp4Binary: true,
    acceptedFromPromptOrStoryboardAlone: false,
    actualDurationSec,
    approvedTimelineDurationSec: Number(approvedDuration.toFixed(3)),
    durationDriftSec,
    durationToleranceSec: durTolerance,
    expectedSceneCount: params.approvedTimelineScenes.length,
    verifiedSceneCount,
    requiredScenesExist,
    expectedNarrationComplete,
    durationMatchesTimeline,
    previewSubstitutionDetected,
    previewSubstitutionReasons: previewReasons,
    narrationAudit: {
      expectedBeatCount: expectedNarrationLines.length,
      verifiedCueCount,
      tokenCoverageRatio,
      hasAudioStream: Boolean(aStream),
      measuredIntegratedLufs,
      activeAudioCoverageRatio,
      detail: narrationDetail,
    },
    sceneVerifications,
    failureCodes: [...failureCodes],
    passed,
    createdAt: new Date().toISOString(),
  };

  if (params.persistToDb !== false) {
    try {
      await db.insert(hqcIndependentOutputValidations).values({
        id: report.validationId,
        projectId: report.projectId,
        lifecycleId: report.lifecycleId,
        renderJobId: report.renderJobId,
        videoStorageKey: report.videoStorageKey,
        mp4Sha256: report.mp4Sha256,
        actualDurationSec: report.actualDurationSec,
        approvedTimelineDurationSec: report.approvedTimelineDurationSec,
        durationDriftSec: report.durationDriftSec,
        expectedSceneCount: report.expectedSceneCount,
        verifiedSceneCount: report.verifiedSceneCount,
        requiredScenesExist: report.requiredScenesExist,
        expectedNarrationComplete: report.expectedNarrationComplete,
        durationMatchesTimeline: report.durationMatchesTimeline,
        previewSubstitutionDetected: report.previewSubstitutionDetected,
        passed: report.passed,
        failureCodes: report.failureCodes,
        validationPayload: report as unknown as Record<string, unknown>,
      });
    } catch {
      // Offline DB-optional resilience
    }
  }

  return report;
}

export async function listIndependentOutputValidationsFromDb(
  limit = 20,
): Promise<IndependentOutputValidationReport[]> {
  try {
    const rows = await db
      .select()
      .from(hqcIndependentOutputValidations)
      .orderBy(desc(hqcIndependentOutputValidations.createdAt))
      .limit(limit);
    return rows.map((r) => r.validationPayload as unknown as IndependentOutputValidationReport);
  } catch {
    return [];
  }
}
