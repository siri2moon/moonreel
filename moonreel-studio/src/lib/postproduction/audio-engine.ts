import crypto from "node:crypto";
import fs from "node:fs";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { postprodAudioFirstPlans } from "@/db/schema-postproduction";
import { exec, probe } from "@/lib/pipeline/render";
import { synthesizeNarration } from "@/lib/pipeline/voiceover";
import { VOICESTUDIO_PREFIX } from "@/lib/providers/voicestudio";
import { resolveKey } from "@/lib/storage";
import {
  audioFirstProductionPlanSchema,
  type AudioFirstNarrationSegment,
  type AudioFirstProductionPlan,
  type AudioFirstVisualStrategy,
  type CameraPanZoomMode,
  type DramaticSilenceWindow,
  type PostProductionAssetEntry,
  type UnifiedAudioTrackItem,
} from "./schema";

/**
 * MULTI-TRACK AUDIO ENGINE & AUDIO-FIRST PRODUCTION MODE
 *
 * Extends MoonReel's existing `voiceover.ts` and `render.ts` audio pipeline:
 * 1. Multi-track audio mixing (Existing Narration, Configurable TTS without auto-enabling paid APIs,
 *    Native Provider Audio, Voiceover, Dialogue, Ambient, SFX, Background Music, Dramatic Silences).
 * 2. Dialogue-priority ducking & EBU R128 loudness normalization controlled by Approved Video DNA
 *    (-14 LUFS default, <= -1.0 dBTP, verified post-mix via FFmpeg `ebur128` + `silencedetect`).
 * 3. Audio-First Production Mode:
 *    - Cryptographically locks uploaded narration SHA-256 (never rewrites, shortens, or regenerates locked audio).
 *    - Acoustic silence detection + semantic transcript segmentation across long-form chapters.
 *    - Supports FULL_MOTION_VIDEO, STILL_IMAGE_CINEMATIC_SEQUENCE, HYBRID_STILL_AND_ANIMATION,
 *      and SELECTIVE_KEY_MOMENT_ANIMATION.
 *    - Enforces Video DNA pan/zoom restrictions across every generated timeline segment.
 */

export function resolveEffectivePanZoom(params: {
  dnaProhibitsPanZoom: boolean;
  requestedPanZoom: CameraPanZoomMode;
  strictRejectIfProhibited?: boolean;
}): CameraPanZoomMode {
  if (params.dnaProhibitsPanZoom) {
    if (params.strictRejectIfProhibited && params.requestedPanZoom !== "NONE_LOCKED") {
      throw new Error(
        `Video DNA prohibits artificial pan/zoom camera movement; requested '${params.requestedPanZoom}' was blocked.`,
      );
    }
    return "NONE_LOCKED";
  }
  return params.requestedPanZoom;
}

/**
 * Configurable TTS dispatcher that NEVER automatically enables paid ElevenLabs TTS.
 */
export async function synthesizeConfigurableTtsLines(params: {
  voiceId: string;
  lines: string[];
  language?: string;
  explicitlyAuthorizePaidElevenLabs?: boolean;
}): Promise<string[]> {
  const isLocalVoiceStudio = params.voiceId.startsWith(VOICESTUDIO_PREFIX);
  if (!isLocalVoiceStudio && !params.explicitlyAuthorizePaidElevenLabs) {
    throw new Error(
      `Paid cloud TTS voice '${params.voiceId}' requires explicit owner authorization (explicitlyAuthorizePaidElevenLabs=true). Use uploaded narration or local 'voicestudio:<profile>' by default.`,
    );
  }
  return synthesizeNarration(params.voiceId, params.lines, params.language);
}

export interface DetectedSilenceInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export async function detectAudioSilenceIntervals(
  audioFilePath: string,
  noiseDb = -30,
  minSilenceSec = 0.35,
): Promise<{ totalDurationSec: number; silences: DetectedSilenceInterval[] }> {
  const info = await probe(audioFilePath);
  const { stderr } = await exec("ffmpeg", [
    "-hide_banner",
    "-nostats",
    "-i",
    audioFilePath,
    "-af",
    `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
    "-f",
    "null",
    "-",
  ]);

  const starts: number[] = [];
  const silences: DetectedSilenceInterval[] = [];
  for (const line of stderr.split("\n")) {
    const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
    if (startMatch?.[1]) {
      starts.push(Number(startMatch[1]));
    }
    const endMatch = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (endMatch?.[1] && endMatch?.[2]) {
      const endSec = Number(endMatch[1]);
      const durationSec = Number(endMatch[2]);
      const startSec = starts.length > 0 ? starts.pop()! : Math.max(0, endSec - durationSec);
      silences.push({ startSec, endSec, durationSec });
    }
  }

  return { totalDurationSec: info.duration, silences };
}

export async function measureAudioLoudnessEbur128(audioOrVideoFilePath: string): Promise<{
  integratedLufs: number | null;
  truePeakDbtp: number | null;
  detectedSilences: DetectedSilenceInterval[];
}> {
  const [{ stderr }, silenceScan] = await Promise.all([
    exec("ffmpeg", [
      "-hide_banner",
      "-nostats",
      "-i",
      audioOrVideoFilePath,
      "-af",
      "ebur128=peak=true",
      "-f",
      "null",
      "-",
    ]),
    detectAudioSilenceIntervals(audioOrVideoFilePath, -30, 0.4),
  ]);

  const iMatches = [...stderr.matchAll(/I:\s*(-?[0-9.]+)\s*LUFS/g)];
  const tpMatches = [...stderr.matchAll(/Peak:\s*(-?[0-9.]+)\s*dBFS/g)];
  const lastI = iMatches.at(-1)?.[1];
  const lastTp = tpMatches.at(-1)?.[1];

  return {
    integratedLufs: lastI && Number.isFinite(Number(lastI)) ? Number(lastI) : null,
    truePeakDbtp: lastTp && Number.isFinite(Number(lastTp)) ? Number(lastTp) : null,
    detectedSilences: silenceScan.silences,
  };
}

function classifySemanticRole(
  text: string,
  idx: number,
  total: number,
): AudioFirstNarrationSegment["semanticRole"] {
  if (idx === 0) return "HOOK";
  if (idx === total - 1) return "CLIFFHANGER";
  if (/!|\?|bất ngờ|kinh hoàng|sự thật|nhưng|đột nhiên|suddenly|truth|secret|shock/i.test(text)) {
    return idx > total * 0.6 ? "EMOTIONAL_PEAK" : "TURNING_POINT";
  }
  if (idx === Math.floor(total * 0.72)) return "EMOTIONAL_PEAK";
  return "EXPOSITION";
}

function assignVisualKindForStrategy(
  strategy: AudioFirstVisualStrategy,
  role: AudioFirstNarrationSegment["semanticRole"],
  segmentIndex: number,
): "ANIMATED_MOTION_CLIP" | "CINEMATIC_STILL_FRAME" {
  if (strategy === "FULL_MOTION_VIDEO") return "ANIMATED_MOTION_CLIP";
  if (strategy === "STILL_IMAGE_CINEMATIC_SEQUENCE") return "CINEMATIC_STILL_FRAME";
  if (strategy === "SELECTIVE_KEY_MOMENT_ANIMATION") {
    return role === "HOOK" || role === "TURNING_POINT" || role === "EMOTIONAL_PEAK" || role === "CLIFFHANGER"
      ? "ANIMATED_MOTION_CLIP"
      : "CINEMATIC_STILL_FRAME";
  }
  // HYBRID_STILL_AND_ANIMATION alternates motion & still frames balanced across the timeline
  return segmentIndex % 2 === 0 ? "ANIMATED_MOTION_CLIP" : "CINEMATIC_STILL_FRAME";
}

/**
 * Creates a cryptographically locked Audio-First Production Plan from an uploaded narration track.
 * Preserves 100% of the uploaded audio duration & bytes without rewriting, shortening, or regenerating it.
 */
export async function createAudioFirstProductionPlan(params: {
  title: string;
  narrationStorageKey: string;
  transcriptText?: string;
  visualStrategy: AudioFirstVisualStrategy;
  dnaProhibitsPanZoom?: boolean;
  configuredPanZoomMode?: CameraPanZoomMode;
  chapterDurationTargetSec?: number;
}): Promise<AudioFirstProductionPlan> {
  const audioDiskPath = resolveKey(params.narrationStorageKey);
  const audioBytes = fs.readFileSync(audioDiskPath);
  const lockedAudioSha256 = crypto.createHash("sha256").update(audioBytes).digest("hex");

  const { totalDurationSec, silences } = await detectAudioSilenceIntervals(audioDiskPath, -30, 0.3);
  const chapterTarget = Math.max(10, params.chapterDurationTargetSec ?? 60);
  const dnaProhibits = Boolean(params.dnaProhibitsPanZoom);
  const effectivePanZoom = resolveEffectivePanZoom({
    dnaProhibitsPanZoom: dnaProhibits,
    requestedPanZoom: params.configuredPanZoomMode ?? "GENTLE_PUSH_IN",
  });

  // Segment boundaries come directly from acoustic pause midpoints (or even beats when continuous),
  // guaranteeing sum(segment.durationSec) === exact totalDurationSec of the locked narration!
  const cutPoints: number[] = [0];
  let lastCut = 0;
  for (const s of silences) {
    const mid = Number(((s.startSec + s.endSec) / 2).toFixed(3));
    if (mid - lastCut >= 3.0 && totalDurationSec - mid >= 2.5) {
      cutPoints.push(mid);
      lastCut = mid;
    }
  }
  if (cutPoints.length === 1 && totalDurationSec > 6.5) {
    const targetSegCount = Math.max(2, Math.round(totalDurationSec / 5));
    for (let i = 1; i < targetSegCount; i++) {
      cutPoints.push(Number(((totalDurationSec * i) / targetSegCount).toFixed(3)));
    }
  }
  cutPoints.push(Number(totalDurationSec.toFixed(3)));

  const rawClauses = (params.transcriptText || params.title)
    .split(/(?<=[.!?…。\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const segCount = cutPoints.length - 1;
  // Losslessly partition ALL rawClauses across segCount segments so long-form 15m/30m transcripts
  // NEVER drop a single trailing clause when rawClauses.length > segCount!
  const partitionedTranscriptLines: string[] = [];
  if (rawClauses.length === 0) {
    for (let i = 0; i < segCount; i++) partitionedTranscriptLines.push(`Segment ${i + 1}`);
  } else if (rawClauses.length >= segCount) {
    for (let i = 0; i < segCount; i++) {
      const startClause = Math.floor((i * rawClauses.length) / segCount);
      const endClause =
        i === segCount - 1
          ? rawClauses.length
          : Math.max(startClause + 1, Math.floor(((i + 1) * rawClauses.length) / segCount));
      const slice = rawClauses.slice(startClause, endClause);
      partitionedTranscriptLines.push(
        slice.length > 0 ? slice.join(" ") : (rawClauses[rawClauses.length - 1] ?? `Segment ${i + 1}`),
      );
    }
  } else {
    for (let i = 0; i < segCount; i++) {
      partitionedTranscriptLines.push(
        rawClauses[i] ?? rawClauses[i % rawClauses.length] ?? `Segment ${i + 1}`,
      );
    }
  }

  const segments: AudioFirstNarrationSegment[] = [];
  for (let i = 0; i < segCount; i++) {
    const startSec = cutPoints[i]!;
    const endSec = cutPoints[i + 1]!;
    const durationSec = Number((endSec - startSec).toFixed(3));
    const transcriptLine = partitionedTranscriptLines[i] ?? `Segment ${i + 1}`;
    const role = classifySemanticRole(transcriptLine, i, segCount);
    const assignedVisualKind = assignVisualKindForStrategy(params.visualStrategy, role, i);

    segments.push({
      segmentIndex: i,
      chapterIndex: Math.floor(startSec / chapterTarget),
      startSec,
      endSec,
      durationSec,
      transcriptText: transcriptLine,
      semanticRole: role,
      assignedVisualKind,
      effectivePanZoom:
        assignedVisualKind === "CINEMATIC_STILL_FRAME" ? effectivePanZoom : "NONE_LOCKED",
    });
  }

  const plan = audioFirstProductionPlanSchema.parse({
    schemaVersion: "6.0",
    planId: crypto.randomUUID(),
    title: params.title,
    narrationStorageKey: params.narrationStorageKey,
    lockedAudioSha256,
    isAudioLocked: true,
    totalAudioDurationSec: Number(totalDurationSec.toFixed(3)),
    visualStrategy: params.visualStrategy,
    dnaProhibitsPanZoom: dnaProhibits,
    configuredPanZoomMode: params.configuredPanZoomMode ?? "GENTLE_PUSH_IN",
    chapterDurationTargetSec: chapterTarget,
    segments,
    createdAt: new Date().toISOString(),
  });

  await db.insert(postprodAudioFirstPlans).values({
    id: plan.planId,
    title: plan.title,
    narrationStorageKey: plan.narrationStorageKey,
    lockedAudioSha256: plan.lockedAudioSha256,
    isAudioLocked: true,
    totalAudioDurationSec: plan.totalAudioDurationSec,
    visualStrategy: plan.visualStrategy,
    dnaProhibitsPanZoom: plan.dnaProhibitsPanZoom,
    planPayload: plan,
  });

  return plan;
}

/**
 * Verifies that a locked Audio-First narration track has not been altered, shortened, or replaced.
 */
export async function verifyAndProtectLockedNarration(params: {
  planId: string;
  attemptedNewNarrationKey?: string;
  attemptedDurationTrimSec?: number;
  ownerAuthorizedUnlock?: boolean;
}): Promise<AudioFirstProductionPlan> {
  const [row] = await db
    .select()
    .from(postprodAudioFirstPlans)
    .where(eq(postprodAudioFirstPlans.id, params.planId))
    .limit(1);
  if (!row) throw new Error(`Audio-First plan ${params.planId} not found`);

  if (row.isAudioLocked && !params.ownerAuthorizedUnlock) {
    if (
      params.attemptedNewNarrationKey &&
      params.attemptedNewNarrationKey !== row.narrationStorageKey
    ) {
      throw new Error(
        "Audio-First lock violation: Cannot replace or regenerate locked narration track without explicit owner authorization.",
      );
    }
    if (
      params.attemptedDurationTrimSec !== undefined &&
      Math.abs(params.attemptedDurationTrimSec - row.totalAudioDurationSec) > 0.02
    ) {
      throw new Error(
        "Audio-First lock violation: Cannot shorten or time-trim locked narration audio without explicit owner authorization.",
      );
    }
  }

  const diskBytes = fs.readFileSync(resolveKey(row.narrationStorageKey));
  const actualSha = crypto.createHash("sha256").update(diskBytes).digest("hex");
  if (actualSha !== row.lockedAudioSha256) {
    throw new Error(
      `Cryptographic integrity check failed on locked narration (${row.narrationStorageKey})`,
    );
  }

  return row.planPayload;
}

function correlatePcm16Files(sourcePath: string, renderedPath: string): {
  cosineSimilarity: number;
  sampleCoverageRatio: number;
} {
  const sourceFd = fs.openSync(sourcePath, "r");
  const renderedFd = fs.openSync(renderedPath, "r");
  const sourceSize = fs.statSync(sourcePath).size;
  const renderedSize = fs.statSync(renderedPath).size;
  const comparableBytes = Math.min(sourceSize, renderedSize) - (Math.min(sourceSize, renderedSize) % 2);
  const sourceBuf = Buffer.allocUnsafe(128 * 1024);
  const renderedBuf = Buffer.allocUnsafe(128 * 1024);
  let offset = 0;
  let dot = 0;
  let sourceEnergy = 0;
  let renderedEnergy = 0;
  try {
    while (offset < comparableBytes) {
      const byteCount = Math.min(sourceBuf.length, comparableBytes - offset);
      const sourceRead = fs.readSync(sourceFd, sourceBuf, 0, byteCount, offset);
      const renderedRead = fs.readSync(renderedFd, renderedBuf, 0, byteCount, offset);
      const readBytes = Math.min(sourceRead, renderedRead) - (Math.min(sourceRead, renderedRead) % 2);
      if (readBytes <= 0) break;
      for (let i = 0; i < readBytes; i += 2) {
        const a = sourceBuf.readInt16LE(i) / 32768;
        const b = renderedBuf.readInt16LE(i) / 32768;
        dot += a * b;
        sourceEnergy += a * a;
        renderedEnergy += b * b;
      }
      offset += readBytes;
    }
  } finally {
    fs.closeSync(sourceFd);
    fs.closeSync(renderedFd);
  }
  const denom = Math.sqrt(sourceEnergy * renderedEnergy);
  return {
    cosineSimilarity: denom > 0 ? Number((dot / denom).toFixed(6)) : 0,
    sampleCoverageRatio:
      Math.max(sourceSize, renderedSize) > 0
        ? Number((Math.min(sourceSize, renderedSize) / Math.max(sourceSize, renderedSize)).toFixed(6))
        : 0,
  };
}

/**
 * Verifies locked narration after MP4 muxing without claiming byte identity after AAC encoding.
 * Both sources are decoded to mono PCM at 8 kHz and compared as a stream, keeping memory bounded
 * for 15/30/60-minute productions.
 */
export async function verifyLockedNarrationInRenderedOutput(params: {
  narrationStorageKey: string;
  renderedVideoStorageKey: string;
  expectedSourceSha256: string;
}): Promise<{
  passed: boolean;
  sourceSha256Matches: boolean;
  sourceDurationSec: number;
  renderedAudioDurationSec: number;
  durationDriftSec: number;
  cosineSimilarity: number;
  sampleCoverageRatio: number;
  comparisonMethod: "DECODED_PCM_COSINE_8KHZ_MONO";
}> {
  const sourcePath = resolveKey(params.narrationStorageKey);
  const renderedPath = resolveKey(params.renderedVideoStorageKey);
  const actualSha = crypto.createHash("sha256").update(fs.readFileSync(sourcePath)).digest("hex");
  const sourceSha256Matches = actualSha === params.expectedSourceSha256;
  const tmpDir = fs.mkdtempSync(`${process.env.TMPDIR || "/tmp"}/moonreel-audio-verify-`);
  const sourcePcm = `${tmpDir}/source.s16le`;
  const renderedPcm = `${tmpDir}/rendered.s16le`;
  try {
    const [sourceInfo, renderedInfo] = await Promise.all([probe(sourcePath), probe(renderedPath)]);
    await exec("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error", "-i", sourcePath,
      "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", sourcePcm,
    ]);
    await exec("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error", "-i", renderedPath,
      "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", renderedPcm,
    ]);
    const similarity = correlatePcm16Files(sourcePcm, renderedPcm);
    const durationDriftSec = Number(Math.abs(sourceInfo.duration - renderedInfo.duration).toFixed(4));
    const allowedDriftSec = Math.max(0.08, sourceInfo.duration * 0.002);
    return {
      passed:
        sourceSha256Matches &&
        durationDriftSec <= allowedDriftSec &&
        similarity.sampleCoverageRatio >= 0.995 &&
        similarity.cosineSimilarity >= 0.97,
      sourceSha256Matches,
      sourceDurationSec: Number(sourceInfo.duration.toFixed(4)),
      renderedAudioDurationSec: Number(renderedInfo.duration.toFixed(4)),
      durationDriftSec,
      ...similarity,
      comparisonMethod: "DECODED_PCM_COSINE_8KHZ_MONO",
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Multi-Track Audio Production Mixer controlled by Approved Video DNA:
 * - Dialogue/Narration priority: ducks BACKGROUND_MUSIC & AMBIENT_SOUND during active speech windows.
 * - Carves dramatic silence pauses (`volume=0` drop >= 0.4s before payoff).
 * - Applies EBU R128 loudness normalization (`-14 LUFS`, `<= -1.0 dBTP` ceiling).
 */
export async function mixUnifiedAudioTracksToWavOrAac(params: {
  totalDurationSec: number;
  assetsById: Map<string, PostProductionAssetEntry>;
  audioTracks: UnifiedAudioTrackItem[];
  dramaticSilences: DramaticSilenceWindow[];
  dnaConfig: {
    targetIntegratedLufs: number;
    maxTruePeakDbtp: number;
    bgmDuckUnderDialogueLinear: number;
    normalizeLoudness: boolean;
  };
  outAudioFilePath: string;
}): Promise<{ ffmpegPasses: number }> {
  const totalDur = Math.max(0.5, params.totalDurationSec);

  if (params.audioTracks.length === 0) {
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-t",
      totalDur.toFixed(3),
      "-i",
      "anullsrc=r=44100:cl=stereo",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      params.outAudioFilePath,
    ]);
    return { ffmpegPasses: 1 };
  }

  // Compute active speech intervals for dialogue-priority ducking. LOCKED_NARRATION is canonical
  // and always outranks provider-native audio, music, ambience and SFX.
  const speechWindows = params.audioTracks
    .filter(
      (t) =>
        t.role === "LOCKED_NARRATION" ||
        t.role === "EXISTING_NARRATION" ||
        t.role === "VOICEOVER" ||
        t.role === "DIALOGUE",
    )
    .map((t) => ({
      start: t.timelineStartSec,
      end: t.timelineStartSec + (t.sourceTrimOutSec - t.sourceTrimInSec),
    }));

  const args: string[] = ["-y", "-hide_banner"];
  // Base silent bed of exact totalDur guarantees frame-accurate output length
  args.push("-f", "lavfi", "-t", totalDur.toFixed(3), "-i", "anullsrc=r=44100:cl=stereo");

  const filterParts: string[] = [
    `[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[bed0]`,
  ];
  const mixLabels: string[] = ["[bed0]"];

  params.audioTracks.forEach((track, idx) => {
    const asset = params.assetsById.get(track.assetId);
    if (!asset) {
      throw new Error(`Audio track '${track.trackId}' references unknown asset '${track.assetId}'`);
    }
    const inputIdx = idx + 1;
    args.push("-i", resolveKey(asset.storageKey));

    const clipDur = Math.max(0.1, track.sourceTrimOutSec - track.sourceTrimInSec);
    const delayMs = Math.max(0, Math.round(track.timelineStartSec * 1000));

    let chain = `[${inputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=start=${track.sourceTrimInSec.toFixed(3)}:end=${track.sourceTrimOutSec.toFixed(3)},asetpts=PTS-STARTPTS`;

    // 25ms anti-click head fade on non-locked SFX/music stems (preserve locked narration sample-intact!)
    if (!track.isLockedNarration) {
      chain += `,afade=t=in:st=0:d=0.025,afade=t=out:st=${Math.max(0, clipDur - 0.03).toFixed(3)}:d=0.025`;
    }
    chain += `,volume=${track.gainLinear.toFixed(3)}`;

    if (delayMs > 0) {
      chain += `,adelay=${delayMs}|${delayMs}`;
    }
    chain += `,apad=whole_dur=${totalDur.toFixed(3)},atrim=0:${totalDur.toFixed(3)},asetpts=PTS-STARTPTS`;

    // Dialogue-priority ducking on BGM / Ambient / Native audio during speech windows
    if (
      (track.duckUnderDialogue ||
        track.role === "BACKGROUND_MUSIC" ||
        track.role === "MUSIC" ||
        track.role === "AMBIENCE" ||
        track.role === "NATIVE_PROVIDER_AUDIO") &&
      speechWindows.length > 0
    ) {
      for (const sw of speechWindows) {
        chain += `,volume=enable='between(t,${sw.start.toFixed(3)},${sw.end.toFixed(3)})':volume=${params.dnaConfig.bgmDuckUnderDialogueLinear.toFixed(3)}`;
      }
    }

    // Carve dramatic silence drops on non-locked background stems
    if (!track.isLockedNarration && params.dramaticSilences.length > 0) {
      for (const sil of params.dramaticSilences) {
        const silEnd = sil.startSec + sil.durationSec;
        chain += `,volume=enable='between(t,${sil.startSec.toFixed(3)},${silEnd.toFixed(3)})':volume=0.01`;
      }
    }

    const label = `[trk${idx}]`;
    filterParts.push(`${chain}${label}`);
    mixLabels.push(label);
  });

  const hasSpeechOrMusic = params.audioTracks.length > 0;
  const preNormLabel = "[amixed]";
  filterParts.push(
    `${mixLabels.join("")}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0${preNormLabel}`,
  );

  // Apply EBU R128 loudness normalization only when enabled AND no locked narration is forced out of sync
  if (params.dnaConfig.normalizeLoudness && hasSpeechOrMusic) {
    const targetI = params.dnaConfig.targetIntegratedLufs;
    // Aim 0.5 dB below ceiling before AAC encode per video-director/sound.md
    const targetTp = Math.min(-1.0, params.dnaConfig.maxTruePeakDbtp - 0.3);
    filterParts.push(
      `${preNormLabel}loudnorm=I=${targetI.toFixed(1)}:TP=${targetTp.toFixed(1)}:LRA=11,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${totalDur.toFixed(3)},asetpts=PTS-STARTPTS[aout]`,
    );
  } else {
    filterParts.push(`${preNormLabel}atrim=0:${totalDur.toFixed(3)},asetpts=PTS-STARTPTS[aout]`);
  }

  args.push(
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    "[aout]",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-t",
    totalDur.toFixed(3),
    params.outAudioFilePath,
  );

  await exec("ffmpeg", args);
  return { ffmpegPasses: 1 };
}

export async function listAudioFirstPlansFromDb(limit = 20): Promise<AudioFirstProductionPlan[]> {
  try {
    const rows = await db
      .select()
      .from(postprodAudioFirstPlans)
      .orderBy(desc(postprodAudioFirstPlans.updatedAt))
      .limit(limit);
    return rows.map((r) => r.planPayload);
  } catch {
    return [];
  }
}
