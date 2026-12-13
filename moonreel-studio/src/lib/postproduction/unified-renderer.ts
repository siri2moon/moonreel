import crypto from "node:crypto";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { postprodRenderJobs } from "@/db/schema-postproduction";
import { exec, probe } from "@/lib/pipeline/render";
import { resolveKey, saveFile } from "@/lib/storage";
import {
  measureAudioLoudnessEbur128,
  mixUnifiedAudioTracksToWavOrAac,
  resolveEffectivePanZoom,
} from "./audio-engine";
import {
  chapterArtifactRecordSchema,
  resourceUsageReportSchema,
  unifiedRenderJobSpecSchema,
  type ChapterArtifactRecord,
  type RenderQualityProfile,
  type ResourceUsageReport,
  type UnifiedRenderJobSpec,
  type UnifiedVisualTimelineItem,
} from "./schema";
import { assertStockMediaPolicy } from "./stock-media-adapter";

/**
 * UNIFIED TIMELINE RENDERER & LONG-FORM CHAPTERIZED ENGINE
 *
 * Directly extends MoonReel's existing `src/lib/pipeline/render.ts` (`exec`, `probe`) without
 * creating a competing project renderer:
 * - Resolves all 10 media types through one unified asset registry and timeline.
 * - Supports 16:9, 9:16, and 1:1 across PREVIEW_DRAFT, STANDARD_720P, and MASTER_1080P.
 * - Non-distorting framing (`CONTAIN_PAD_SAFE` and `BLURRED_BACKDROP_SAFE`) — NEVER stretches,
 *   crops, or distorts characters (`force_original_aspect_ratio=decrease` + `setsar=1`).
 * - Enforces Video DNA pan/zoom restrictions across the entire FFmpeg filtergraph.
 * - Supports shot trimming, approved transitions (`hard_cut`, `dissolve`, `fade_black`),
 *   soft `.srt` (`mov_text`) AND burned-in Vietnamese/multilingual captions, corner branding/watermark,
 *   and thumbnail export.
 * - Long-form chapterized incremental rendering: renders chapters individually on disk without
 *   loading video frames into Node.js memory, supports partial single-chapter regeneration via
 *   lossless concat demuxer, preserves exact audio timing, and emits ResourceUsageReport telemetry.
 */

export function resolveOutputDimensions(
  aspectRatio: "16:9" | "9:16" | "1:1",
  quality: RenderQualityProfile,
): { width: number; height: number; crf: number; preset: string } {
  const tier =
    quality === "PREVIEW_DRAFT"
      ? { shortEdge: 360, crf: 28, preset: "ultrafast" }
      : quality === "STANDARD_720P"
        ? { shortEdge: 720, crf: 21, preset: "veryfast" }
        : { shortEdge: 1080, crf: 18, preset: "veryfast" };

  if (aspectRatio === "9:16") {
    const width = tier.shortEdge;
    const height = Math.round((tier.shortEdge * 16) / 9 / 2) * 2;
    return { width, height, crf: tier.crf, preset: tier.preset };
  }
  if (aspectRatio === "1:1") {
    return { width: tier.shortEdge, height: tier.shortEdge, crf: tier.crf, preset: tier.preset };
  }
  const height = tier.shortEdge;
  const width = Math.round((tier.shortEdge * 16) / 9 / 2) * 2;
  return { width, height, crf: tier.crf, preset: tier.preset };
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function srtTimestamp(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

export function buildUnifiedSrt(items: UnifiedVisualTimelineItem[]): string {
  const cues = items.filter((item) => item.captionText.trim().length > 0);
  return cues
    .map(
      (item, idx) =>
        `${idx + 1}\n${srtTimestamp(item.timelineStartSec)} --> ${srtTimestamp(item.timelineEndSec)}\n${item.captionText.trim()}\n`,
    )
    .join("\n");
}

async function renderWatermarkPng(params: {
  width: number;
  height: number;
  text: string;
  position: "top_right" | "top_left" | "bottom_right";
  opacity: number;
  outPath: string;
}): Promise<void> {
  const badgeW = Math.min(params.width - 40, Math.max(180, Math.round(params.width * 0.24)));
  const badgeH = Math.max(36, Math.round(params.height * 0.045));
  const margin = Math.max(18, Math.round(params.width * 0.025));
  const x =
    params.position === "top_left" ? margin : params.width - badgeW - margin;
  const y =
    params.position === "bottom_right" ? params.height - badgeH - margin : margin;
  const fontSize = Math.max(14, Math.round(badgeH * 0.44));

  const svg = `<svg width="${params.width}" height="${params.height}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${x}" y="${y}" width="${badgeW}" height="${badgeH}" rx="8" fill="#0B0F17" fill-opacity="${(params.opacity * 0.65).toFixed(2)}" stroke="#F5B942" stroke-opacity="${params.opacity.toFixed(2)}" stroke-width="1.5"/>
    <text x="${x + badgeW / 2}" y="${y + badgeH * 0.65}" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-weight="700" font-size="${fontSize}" fill="#FFF5E1" fill-opacity="${params.opacity.toFixed(2)}">${escapeXml(params.text)}</text>
  </svg>`;

  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  await writeFile(params.outPath, buf);
}

async function renderBurnedCaptionOverlayPng(params: {
  width: number;
  height: number;
  text: string;
  fontSizePx: number;
  outPath: string;
}): Promise<void> {
  const scaledFont = Math.max(
    16,
    Math.round((params.fontSizePx * Math.min(params.width, params.height)) / 1080),
  );
  const boxW = Math.round(params.width * 0.86);
  const boxH = Math.max(48, Math.round(scaledFont * 2.4));
  const x = Math.round((params.width - boxW) / 2);
  const y = params.height - boxH - Math.round(params.height * 0.08);

  const svg = `<svg width="${params.width}" height="${params.height}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="10" fill="#05070B" fill-opacity="0.72"/>
    <text x="${params.width / 2}" y="${y + boxH * 0.63}" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-weight="700" font-size="${scaledFont}" fill="#FFFFFF">${escapeXml(params.text.slice(0, 96))}</text>
  </svg>`;

  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  await writeFile(params.outPath, buf);
}

/**
 * Renders a single visual timeline item into a normalized intermediate silent segment MP4
 * at exact target (width, height, fps, itemDuration) with ZERO aspect-ratio stretching or character cropping.
 */
async function renderNormalizedVisualSegment(params: {
  item: UnifiedVisualTimelineItem;
  sourceFilePath: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  dnaProhibitsPanZoom: boolean;
  strictRejectPanZoomViolation?: boolean;
  outSegmentPath: string;
}): Promise<{ ffmpegPasses: number; effectivePanZoom: UnifiedVisualTimelineItem["effectivePanZoom"] }> {
  const { item, width, height, fps } = params;
  const targetDur = Math.max(0.25, item.timelineEndSec - item.timelineStartSec);
  const effectivePanZoom = resolveEffectivePanZoom({
    dnaProhibitsPanZoom: params.dnaProhibitsPanZoom,
    requestedPanZoom: item.requestedPanZoom,
    strictRejectIfProhibited: params.strictRejectPanZoomViolation,
  });

  const isStillImage = item.sourceType === "GENERATED_STILL_IMAGE";
  const totalFrames = Math.max(2, Math.round(targetDur * fps));

  // Non-distorting base fit filter: NEVER crops or stretches characters!
  const containPadChain = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#0B0F17,setsar=1`;

  if (isStillImage) {
    let vf: string;
    if (effectivePanZoom === "NONE_LOCKED") {
      vf = `${containPadChain},fps=${fps},format=yuv420p`;
    } else if (effectivePanZoom === "GENTLE_PUSH_IN") {
      vf = `${containPadChain},zoompan=z='min(zoom+0.0008,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`;
    } else if (effectivePanZoom === "GENTLE_PULL_OUT") {
      vf = `${containPadChain},zoompan=z='if(eq(on,1),1.08,max(1.0,zoom-0.0008))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`;
    } else {
      vf = `${containPadChain},zoompan=z='1.05':x='(iw-iw/zoom)*(on/${totalFrames})':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`;
    }

    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      ...(effectivePanZoom === "NONE_LOCKED" ? ["-loop", "1"] : []),
      "-i",
      params.sourceFilePath,
      "-vf",
      vf,
      "-t",
      targetDur.toFixed(3),
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      params.preset,
      "-crf",
      String(params.crf),
      "-pix_fmt",
      "yuv420p",
      params.outSegmentPath,
    ]);
    return { ffmpegPasses: 1, effectivePanZoom };
  }

  // Video/Animation input (MUSE_VIDEO, COMFYUI_VIDEO, AUTHORIZED_STOCK_FOOTAGE, USER_UPLOADED_FOOTAGE, CODE_RENDERED_ANIMATION)
  const probed = await probe(params.sourceFilePath);
  const trimStart = Math.min(item.sourceTrimInSec, Math.max(0, probed.duration - 0.1));
  const trimEnd = Math.min(item.sourceTrimOutSec, probed.duration);
  const availableClipDur = Math.max(0.1, trimEnd - trimStart);
  const holdTailSec = Math.max(0, targetDur - availableClipDur);

  const filterComplex =
    item.fitStrategy === "BLURRED_BACKDROP_SAFE"
      ? `[0:v]trim=start=${trimStart.toFixed(3)}:end=${trimEnd.toFixed(3)},setpts=PTS-STARTPTS,split=2[s0][s1];` +
        `[s0]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=24,eq=brightness=-0.16[bg];` +
        `[s1]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos[fg];` +
        `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=${fps}${holdTailSec > 0.005 ? `,tpad=stop_mode=clone:stop_duration=${holdTailSec.toFixed(3)}` : ""},trim=0:${targetDur.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p[vout]`
      : `[0:v]trim=start=${trimStart.toFixed(3)}:end=${trimEnd.toFixed(3)},setpts=PTS-STARTPTS,${containPadChain},fps=${fps}${holdTailSec > 0.005 ? `,tpad=stop_mode=clone:stop_duration=${holdTailSec.toFixed(3)}` : ""},trim=0:${targetDur.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p[vout]`;

  await exec("ffmpeg", [
    "-y",
    "-hide_banner",
    "-i",
    params.sourceFilePath,
    "-filter_complex",
    filterComplex,
    "-map",
    "[vout]",
    "-t",
    targetDur.toFixed(3),
    "-an",
    "-c:v",
    "libx264",
    "-preset",
    params.preset,
    "-crf",
    String(params.crf),
    "-pix_fmt",
    "yuv420p",
    params.outSegmentPath,
  ]);

  return { ffmpegPasses: 1, effectivePanZoom: "NONE_LOCKED" };
}

/**
 * Joins normalized silent segments inside a single chapter, applying approved transitions
 * (`hard_cut` via lossless concat demuxer, or `dissolve` / `fade_black` via FFmpeg `xfade`).
 */
async function joinChapterVisualSegments(params: {
  segmentFiles: string[];
  items: UnifiedVisualTimelineItem[];
  crf: number;
  preset: string;
  outChapterVideoPath: string;
}): Promise<{ ffmpegPasses: number }> {
  const { segmentFiles, items } = params;
  if (segmentFiles.length === 1) {
    fs.copyFileSync(segmentFiles[0]!, params.outChapterVideoPath);
    return { ffmpegPasses: 0 };
  }

  const hasTransitions = items
    .slice(1)
    .some((it) => it.transitionIn !== "hard_cut" && it.transitionDurationSec > 0.05);

  if (!hasTransitions) {
    const listFile = `${params.outChapterVideoPath}.concat.txt`;
    await writeFile(
      listFile,
      segmentFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"),
      "utf8",
    );
    try {
      await exec("ffmpeg", [
        "-y",
        "-hide_banner",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-c",
        "copy",
        params.outChapterVideoPath,
      ]);
      return { ffmpegPasses: 1 };
    } finally {
      if (fs.existsSync(listFile)) fs.unlinkSync(listFile);
    }
  }

  // Apply approved xfade transitions (dissolve -> fade, fade_black -> fadeblack) while preserving exact chapter duration via tpad tail compensation
  const durations = items.map((it) => Math.max(0.25, it.timelineEndSec - it.timelineStartSec));
  const filters: string[] = [];
  let prevLabel = "0:v";
  let accumulatedDuration = durations[0]!;

  for (let i = 1; i < segmentFiles.length; i++) {
    const transType = items[i]!.transitionIn === "fade_black" ? "fadeblack" : "fade";
    const fadeDur =
      items[i]!.transitionIn === "hard_cut"
        ? 0.04
        : Math.min(items[i]!.transitionDurationSec || 0.4, Math.min(accumulatedDuration, durations[i]!) / 3);
    // Pad outgoing clip by fadeDur so total chapter timeline length stays synchronized with audio!
    const paddedPrev = `padprev${i}`;
    filters.push(`[${prevLabel}]tpad=stop_mode=clone:stop_duration=${fadeDur.toFixed(3)}[${paddedPrev}]`);
    const outLabel = `xf${i}`;
    filters.push(
      `[${paddedPrev}][${i}:v]xfade=transition=${transType}:duration=${fadeDur.toFixed(3)}:offset=${accumulatedDuration.toFixed(3)}[${outLabel}]`,
    );
    prevLabel = outLabel;
    accumulatedDuration += durations[i]!;
  }

  await exec("ffmpeg", [
    "-y",
    "-hide_banner",
    ...segmentFiles.flatMap((f) => ["-i", f]),
    "-filter_complex",
    filters.join(";"),
    "-map",
    `[${prevLabel}]`,
    "-an",
    "-c:v",
    "libx264",
    "-preset",
    params.preset,
    "-crf",
    String(params.crf),
    "-pix_fmt",
    "yuv420p",
    params.outChapterVideoPath,
  ]);
  return { ffmpegPasses: 1 };
}

export interface ExecuteUnifiedRenderOptions {
  spec: UnifiedRenderJobSpec;
  /** Optional partial chapter regeneration: only re-renders these chapter indices and reuses stored chapters for all others! */
  onlyRegenerateChapterIndices?: number[];
  existingChapters?: ChapterArtifactRecord[];
  strictRejectPanZoomViolation?: boolean;
}

export interface UnifiedRenderResult {
  renderJobId: string;
  outputVideoKey: string;
  outputSrtKey: string | null;
  outputThumbnailKey: string | null;
  chapters: ChapterArtifactRecord[];
  resourceReport: ResourceUsageReport;
  effectiveVisualTimeline: UnifiedVisualTimelineItem[];
}

/**
 * Executes a full or partial-chapter Unified Timeline Render Job, persisting chapter artifacts,
 * master MP4, sidecar `.srt`, hero thumbnail PNG, and resource/A-V sync telemetry in PostgreSQL.
 */
export async function executeUnifiedRenderJob(
  options: ExecuteUnifiedRenderOptions,
): Promise<UnifiedRenderResult> {
  const startedWall = Date.now();
  const startedCpu = process.cpuUsage();
  let peakRss = process.memoryUsage().rss;
  const trackRss = () => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  };

  const spec = unifiedRenderJobSpecSchema.parse(options.spec);
  const assetsById = new Map(spec.assets.map((a) => [a.assetId, a]));

  // 1. Validate all assets & enforce optional stock media attribution / anti-substitution rules
  for (const item of spec.visualTimeline) {
    const asset = assetsById.get(item.assetId);
    if (!asset) {
      throw new Error(`Visual timeline item '${item.itemId}' references missing asset '${item.assetId}'`);
    }
    if (item.sourceType === "AUTHORIZED_STOCK_FOOTAGE" || asset.sourceType === "AUTHORIZED_STOCK_FOOTAGE") {
      assertStockMediaPolicy({
        stockFootageEnabled: spec.stockFootageEnabled,
        requiresCinematicAnimationOnly: spec.requiresCinematicAnimationOnly,
        attribution: asset.stockAttribution,
      });
    }
  }

  const { width, height, crf, preset } = resolveOutputDimensions(
    spec.aspectRatio,
    spec.qualityProfile,
  );
  const workDir = await mkdtemp(path.join(os.tmpdir(), "moonreel-unified-render-"));
  let ffmpegPassCount = 0;
  let intermediateBytesWritten = 0;

  try {
    // 2. Group visual timeline items into resumable Long-Form Chapters (sorted by timelineStartSec)
    const sortedItems = [...spec.visualTimeline].sort(
      (a, b) => a.timelineStartSec - b.timelineStartSec,
    );
    const chapterMap = new Map<number, UnifiedVisualTimelineItem[]>();
    for (const item of sortedItems) {
      const list = chapterMap.get(item.chapterIndex) ?? [];
      list.push(item);
      chapterMap.set(item.chapterIndex, list);
    }
    const chapterIndices = [...chapterMap.keys()].sort((a, b) => a - b);
    const regenSet = options.onlyRegenerateChapterIndices
      ? new Set(options.onlyRegenerateChapterIndices)
      : null;
    const prevChapterByIdx = new Map(
      (options.existingChapters ?? []).map((c) => [c.chapterIndex, c]),
    );

    const chapterRecords: ChapterArtifactRecord[] = [];
    const chapterDiskFiles: string[] = [];
    const effectiveVisualTimeline: UnifiedVisualTimelineItem[] = [];

    for (const chIdx of chapterIndices) {
      const chItems = chapterMap.get(chIdx)!;
      const existingCh = prevChapterByIdx.get(chIdx);

      // Partial regeneration fast-path: reuse untouched chapter artifact on disk without decoding frames!
      if (regenSet && !regenSet.has(chIdx) && existingCh && fs.existsSync(resolveKey(existingCh.storageKey))) {
        chapterRecords.push(existingCh);
        chapterDiskFiles.push(resolveKey(existingCh.storageKey));
        for (const it of chItems) {
          effectiveVisualTimeline.push({
            ...it,
            effectivePanZoom: resolveEffectivePanZoom({
              dnaProhibitsPanZoom: spec.dnaProhibitsPanZoom,
              requestedPanZoom: it.requestedPanZoom,
              strictRejectIfProhibited: options.strictRejectPanZoomViolation,
            }),
          });
        }
        continue;
      }

      const segFiles: string[] = [];
      for (let sIdx = 0; sIdx < chItems.length; sIdx++) {
        const it = chItems[sIdx]!;
        const asset = assetsById.get(it.assetId)!;
        const segOut = path.join(workDir, `ch${chIdx}_seg${sIdx}.mp4`);
        const segRes = await renderNormalizedVisualSegment({
          item: it,
          sourceFilePath: resolveKey(asset.storageKey),
          width,
          height,
          fps: spec.targetFps,
          crf,
          preset,
          dnaProhibitsPanZoom: spec.dnaProhibitsPanZoom,
          strictRejectPanZoomViolation: options.strictRejectPanZoomViolation,
          outSegmentPath: segOut,
        });
        ffmpegPassCount += segRes.ffmpegPasses;
        intermediateBytesWritten += fs.statSync(segOut).size;
        segFiles.push(segOut);
        effectiveVisualTimeline.push({
          ...it,
          effectivePanZoom: segRes.effectivePanZoom,
        });
        trackRss();
      }

      const chLocalPath = path.join(workDir, `chapter_${String(chIdx).padStart(3, "0")}.mp4`);
      const joinRes = await joinChapterVisualSegments({
        segmentFiles: segFiles,
        items: chItems,
        crf,
        preset,
        outChapterVideoPath: chLocalPath,
      });
      ffmpegPassCount += joinRes.ffmpegPasses;

      const chBytes = fs.readFileSync(chLocalPath);
      intermediateBytesWritten += chBytes.byteLength;
      const chKey = `renders/${spec.renderJobId}/chapters/chapter_${String(chIdx).padStart(3, "0")}.mp4`;
      await saveFile(chKey, chBytes);

      const chProbed = await probe(chLocalPath);
      const chStart = chItems[0]!.timelineStartSec;
      const chEnd = chItems.at(-1)!.timelineEndSec;
      chapterRecords.push(
        chapterArtifactRecordSchema.parse({
          chapterIndex: chIdx,
          startSec: chStart,
          endSec: chEnd,
          expectedDurationSec: Number((chEnd - chStart).toFixed(3)),
          measuredDurationSec: Number(chProbed.duration.toFixed(3)),
          storageKey: chKey,
          sha256: crypto.createHash("sha256").update(chBytes).digest("hex"),
          regeneratedCount: existingCh ? existingCh.regeneratedCount + 1 : 0,
          renderedAt: new Date().toISOString(),
        }),
      );
      chapterDiskFiles.push(resolveKey(chKey));
      trackRss();
    }

    // 3. Concatenate all chapter artifacts losslessly via FFmpeg concat demuxer
    const stitchedVisualPath = path.join(workDir, "stitched_visual.mp4");
    if (chapterDiskFiles.length === 1) {
      fs.copyFileSync(chapterDiskFiles[0]!, stitchedVisualPath);
    } else {
      const concatListPath = path.join(workDir, "chapters_concat.txt");
      await writeFile(
        concatListPath,
        chapterDiskFiles.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"),
        "utf8",
      );
      await exec("ffmpeg", [
        "-y",
        "-hide_banner",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatListPath,
        "-c",
        "copy",
        stitchedVisualPath,
      ]);
      ffmpegPassCount += 1;
    }

    const totalExpectedDurationSec = Math.max(
      0.5,
      sortedItems.at(-1)!.timelineEndSec - sortedItems[0]!.timelineStartSec,
    );

    // 4. Optional Burned-in Subtitles & Branding Watermark visual finishing pass
    let finishedVisualPath = stitchedVisualPath;
    const burnCues = spec.subtitles.burnInSubtitles
      ? sortedItems.filter((it) => it.captionText.trim().length > 0)
      : [];

    if (spec.branding.enabled || burnCues.length > 0) {
      finishedVisualPath = path.join(workDir, "finished_visual.mp4");
      const overlayArgs: string[] = ["-y", "-hide_banner", "-i", stitchedVisualPath];
      const overlayFilters: string[] = [];
      let prevV = "0:v";
      let nextIn = 1;

      if (spec.branding.enabled) {
        const wmPath = path.join(workDir, "watermark.png");
        await renderWatermarkPng({
          width,
          height,
          text: spec.branding.watermarkText,
          position: spec.branding.position,
          opacity: spec.branding.opacity,
          outPath: wmPath,
        });
        overlayArgs.push("-loop", "1", "-i", wmPath);
        const outLbl = `vwm`;
        overlayFilters.push(`[${prevV}][${nextIn}:v]overlay=0:0:shortest=1[${outLbl}]`);
        prevV = outLbl;
        nextIn += 1;
      }

      for (let cIdx = 0; cIdx < burnCues.length; cIdx++) {
        const cue = burnCues[cIdx]!;
        const capPng = path.join(workDir, `burn_cap_${cIdx}.png`);
        await renderBurnedCaptionOverlayPng({
          width,
          height,
          text: cue.captionText,
          fontSizePx: spec.subtitles.fontSizePx,
          outPath: capPng,
        });
        overlayArgs.push("-loop", "1", "-i", capPng);
        const outLbl = `vcap${cIdx}`;
        overlayFilters.push(
          `[${prevV}][${nextIn}:v]overlay=0:0:shortest=1:enable='between(t,${cue.timelineStartSec.toFixed(3)},${cue.timelineEndSec.toFixed(3)})'[${outLbl}]`,
        );
        prevV = outLbl;
        nextIn += 1;
      }

      overlayArgs.push(
        "-filter_complex",
        overlayFilters.join(";"),
        "-map",
        `[${prevV}]`,
        "-t",
        totalExpectedDurationSec.toFixed(3),
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        String(crf),
        "-pix_fmt",
        "yuv420p",
        finishedVisualPath,
      );
      await exec("ffmpeg", overlayArgs);
      ffmpegPassCount += 1;
      trackRss();
    }

    // 5. Multi-Track Audio Mixing controlled by Approved Video DNA
    const mixedAudioPath = path.join(workDir, "master_audio.m4a");
    const audioMixRes = await mixUnifiedAudioTracksToWavOrAac({
      totalDurationSec: totalExpectedDurationSec,
      assetsById,
      audioTracks: spec.audioTracks,
      dramaticSilences: spec.dramaticSilences,
      dnaConfig: spec.audioMixDna,
      outAudioFilePath: mixedAudioPath,
    });
    ffmpegPassCount += audioMixRes.ffmpegPasses;

    // 6. Sidecar .srt + Final Master MP4 Muxing (Video + Audio + optional Soft mov_text Subtitles)
    const srtContent = buildUnifiedSrt(sortedItems);
    let outputSrtKey: string | null = null;
    let srtLocalPath: string | null = null;
    if (srtContent.trim().length > 0) {
      srtLocalPath = path.join(workDir, "master.srt");
      await writeFile(srtLocalPath, srtContent, "utf8");
      outputSrtKey = `renders/${spec.renderJobId}/master.srt`;
      await saveFile(outputSrtKey, Buffer.from(srtContent, "utf8"));
    }

    const attachSoftSrt = Boolean(spec.subtitles.embedSoftSubtitles && srtLocalPath);
    const finalMasterLocalPath = path.join(workDir, "master.mp4");
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-i",
      finishedVisualPath,
      "-i",
      mixedAudioPath,
      ...(attachSoftSrt && srtLocalPath ? ["-i", srtLocalPath] : []),
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      ...(attachSoftSrt ? ["-map", "2:s:0"] : []),
      "-c:v",
      "copy",
      "-c:a",
      "copy",
      ...(attachSoftSrt ? ["-c:s", "mov_text"] : []),
      "-t",
      totalExpectedDurationSec.toFixed(3),
      "-movflags",
      "+faststart",
      finalMasterLocalPath,
    ]);
    ffmpegPassCount += 1;

    const finalBytes = fs.readFileSync(finalMasterLocalPath);
    const outputVideoKey = `renders/${spec.renderJobId}/master_${spec.aspectRatio.replace(":", "x")}_${spec.qualityProfile.toLowerCase()}.mp4`;
    await saveFile(outputVideoKey, finalBytes);

    // 7. Optional Hero Thumbnail Export
    let outputThumbnailKey: string | null = null;
    if (spec.exportThumbnail) {
      const thumbLocalPath = path.join(workDir, "thumbnail.png");
      const heroTime = Math.min(1.0, totalExpectedDurationSec / 3);
      await exec("ffmpeg", [
        "-y",
        "-hide_banner",
        "-ss",
        heroTime.toFixed(3),
        "-i",
        finalMasterLocalPath,
        "-frames:v",
        "1",
        thumbLocalPath,
      ]);
      ffmpegPassCount += 1;
      outputThumbnailKey = `renders/${spec.renderJobId}/thumbnail.png`;
      await saveFile(outputThumbnailKey, fs.readFileSync(thumbLocalPath));
    }

    // 8. Post-Render A/V Synchronization & Loudness Verification
    const [videoProbed, audioProbed, loudness] = await Promise.all([
      probe(finishedVisualPath),
      probe(mixedAudioPath),
      measureAudioLoudnessEbur128(finalMasterLocalPath),
    ]);
    trackRss();

    const cpuDelta = process.cpuUsage(startedCpu);
    const avSyncDriftSec = Number(Math.abs(videoProbed.duration - audioProbed.duration).toFixed(4));

    const resourceReport = resourceUsageReportSchema.parse({
      schemaVersion: "6.0",
      renderJobId: spec.renderJobId,
      qualityProfile: spec.qualityProfile,
      aspectRatio: spec.aspectRatio,
      outputWidth: width,
      outputHeight: height,
      chapterCount: chapterRecords.length,
      regeneratedChaptersOnly: Boolean(regenSet),
      wallTimeMs: Math.max(1, Date.now() - startedWall),
      cpuUserMs: Number((cpuDelta.user / 1000).toFixed(2)),
      cpuSystemMs: Number((cpuDelta.system / 1000).toFixed(2)),
      peakRssBytes: peakRss,
      ffmpegPassCount,
      intermediateBytesWritten,
      finalOutputBytes: finalBytes.byteLength,
      expectedDurationSec: Number(totalExpectedDurationSec.toFixed(3)),
      measuredVideoDurationSec: Number(videoProbed.duration.toFixed(3)),
      measuredAudioDurationSec: Number(audioProbed.duration.toFixed(3)),
      avSyncDriftSec,
      measuredIntegratedLufs: loudness.integratedLufs,
      measuredTruePeakDbtp: loudness.truePeakDbtp,
      detectedSilenceCount: loudness.detectedSilences.length,
      createdAt: new Date().toISOString(),
    });

    const updatedSpec: UnifiedRenderJobSpec = {
      ...spec,
      visualTimeline: effectiveVisualTimeline,
    };

    await db
      .insert(postprodRenderJobs)
      .values({
        id: spec.renderJobId,
        projectId: spec.projectId,
        directorSessionId: spec.directorSessionId,
        dnaVersionId: spec.dnaVersionId,
        title: spec.title,
        aspectRatio: spec.aspectRatio,
        qualityProfile: spec.qualityProfile,
        status: "COMPLETED",
        outputVideoKey,
        outputSrtKey,
        outputThumbnailKey,
        specPayload: updatedSpec,
        chaptersPayload: chapterRecords,
        resourceReport,
      })
      .onConflictDoUpdate({
        target: postprodRenderJobs.id,
        set: {
          qualityProfile: spec.qualityProfile,
          status: "COMPLETED",
          outputVideoKey,
          outputSrtKey,
          outputThumbnailKey,
          specPayload: updatedSpec,
          chaptersPayload: chapterRecords,
          resourceReport,
          updatedAt: new Date(),
        },
      });

    return {
      renderJobId: spec.renderJobId,
      outputVideoKey,
      outputSrtKey,
      outputThumbnailKey,
      chapters: chapterRecords,
      resourceReport,
      effectiveVisualTimeline,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function listUnifiedRenderJobsFromDb(limit = 20) {
  try {
    return await db
      .select()
      .from(postprodRenderJobs)
      .orderBy(desc(postprodRenderJobs.updatedAt))
      .limit(limit);
  } catch {
    return [];
  }
}

export async function getUnifiedRenderJobById(renderJobId: string) {
  const [row] = await db
    .select()
    .from(postprodRenderJobs)
    .where(eq(postprodRenderJobs.id, renderJobId))
    .limit(1);
  return row ?? null;
}
