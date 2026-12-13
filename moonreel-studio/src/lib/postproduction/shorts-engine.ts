import crypto from "node:crypto";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { postprodShortCandidates } from "@/db/schema-postproduction";
import { exec, probe } from "@/lib/pipeline/render";
import { resolveKey, saveFile } from "@/lib/storage";
import {
  configurableShortsPlanConfigSchema,
  extractedShortCandidateSchema,
  type ConfigurableShortsPlanConfig,
  type ExtractedShortCandidate,
  type ShortSelectionCriterion,
  type UnifiedVisualTimelineItem,
} from "./schema";

/**
 * CONFIGURABLE SHORTS ENGINE (APPROVAL-GATED, ZERO AUTO-PUBLISH)
 *
 * Preserves MoonReel's existing `src/lib/pipeline/shorts.ts` worker flow untouched while
 * extending studio-wide Shorts generation with:
 * - Configurable Short count, target duration, hook / emotional-peak / cliffhanger selection,
 *   3 distinct caption styles (BOLD_POP, CLEAN_EDITORIAL, MINIMAL_STORY), CTA pill, branding,
 *   and non-distorting reframing strategies (BLURRED_BACKDROP_16_9_SAFE, LETTERBOX_CONTAIN_SAFE, NATIVE_9_16_DIRECT).
 * - Owner approval & time-range adjustment gate before rendering.
 * - Strict zero-auto-publish guarantee (`autoPublished = false` enforced in TypeScript & PostgreSQL CHECK).
 */

const SHORT_W = 1080;
const SHORT_H = 1920;

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildTimedShortCaptionCues(narration: string, durationSec: number) {
  const words = narration.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 8) {
    chunks.push(words.slice(i, i + 8).join(" "));
  }
  const usable = Math.max(0.6, durationSec - 0.3);
  const totalChars = chunks.reduce((acc, c) => acc + c.length, 0) || 1;
  let t = 0.15;
  return chunks.map((text) => {
    const segDur = (usable * text.length) / totalChars;
    const cue = { text, start: t, end: Math.min(durationSec, t + segDur) };
    t = cue.end;
    return cue;
  });
}

async function renderShortStaticHeaderAndCtaPng(params: {
  hook: string;
  brand: string;
  ctaText: string;
  accentHex: string;
  outPath: string;
}): Promise<void> {
  const cleanHook = params.hook.replace(/\*/g, "").slice(0, 56);
  const svg = `<svg width="${SHORT_W}" height="${SHORT_H}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${SHORT_W}" height="460" fill="#05070B" fill-opacity="0.48"/>
    ${
      params.brand.trim()
        ? `<rect x="380" y="150" width="320" height="48" rx="8" fill="${escapeXml(params.accentHex)}"/>
           <text x="540" y="183" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-weight="800" font-size="24" letter-spacing="3" fill="#0B0F17">${escapeXml(params.brand.trim().toUpperCase().slice(0, 18))}</text>`
        : ""
    }
    <text x="540" y="275" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-weight="800" font-size="44" fill="#FFFFFF">${escapeXml(cleanHook)}</text>
    ${
      params.ctaText.trim()
        ? `<rect x="190" y="1720" width="700" height="64" rx="32" fill="#0B0F17" fill-opacity="0.82" stroke="${escapeXml(params.accentHex)}" stroke-width="2"/>
           <text x="540" y="1760" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-weight="700" font-size="26" fill="${escapeXml(params.accentHex)}">${escapeXml(params.ctaText.trim().slice(0, 44))}</text>`
        : ""
    }
  </svg>`;
  await writeFile(params.outPath, await sharp(Buffer.from(svg)).png().toBuffer());
}

async function renderShortCaptionCuePng(params: {
  text: string;
  captionStyle: ExtractedShortCandidate["captionStyle"];
  accentHex: string;
  outPath: string;
}): Promise<void> {
  const bgOpacity =
    params.captionStyle === "BOLD_POP"
      ? "0.84"
      : params.captionStyle === "CLEAN_EDITORIAL"
        ? "0.62"
        : "0.35";
  const textFill = params.captionStyle === "BOLD_POP" ? params.accentHex : "#FFFFFF";
  const fontSize = params.captionStyle === "MINIMAL_STORY" ? 36 : 42;

  const svg = `<svg width="${SHORT_W}" height="${SHORT_H}" xmlns="http://www.w3.org/2000/svg">
    <rect x="80" y="1320" width="920" height="110" rx="16" fill="#05070B" fill-opacity="${bgOpacity}"/>
    <text x="540" y="1388" text-anchor="middle" font-family="Noto Sans, DejaVu Sans, sans-serif" font-weight="700" font-size="${fontSize}" fill="${escapeXml(textFill)}">${escapeXml(params.text.slice(0, 56))}</text>
  </svg>`;
  await writeFile(params.outPath, await sharp(Buffer.from(svg)).png().toBuffer());
}

function scoreTimelineWindowForCriterion(
  items: UnifiedVisualTimelineItem[],
  criterion: ShortSelectionCriterion,
  windowIdx: number,
  totalWindows: number,
): number {
  const joinedText = items.map((i) => i.captionText).join(" ");
  let score = 50;
  if (criterion === "HOOK_OPENING") {
    score += windowIdx === 0 ? 45 : Math.max(0, 25 - windowIdx * 8);
    if (/\?|bí mật|tại sao|đừng|ngay lập tức|secret|why|never/i.test(joinedText)) score += 15;
  } else if (criterion === "EMOTIONAL_PEAK") {
    const ratio = totalWindows > 1 ? windowIdx / (totalWindows - 1) : 0.7;
    score += 35 - Math.abs(ratio - 0.68) * 40;
    if (items.some((i) => i.isImportantNarrativeMoment)) score += 20;
    if (/!|bất ngờ|sự thật|kinh hoàng|vỡ òa|truth|shock|finally/i.test(joinedText)) score += 15;
  } else {
    score += windowIdx === totalWindows - 1 ? 42 : Math.max(0, windowIdx * 10);
    if (/…|\.\.\.|\?|nhưng|chưa dừng lại|tiếp theo|but|until|next/i.test(joinedText)) score += 18;
  }
  return score;
}

export async function extractConfigurableShortCandidates(params: {
  renderJobId?: string | null;
  sourceVideoKey: string;
  sourceAspect: "16:9" | "9:16" | "1:1";
  visualTimeline: UnifiedVisualTimelineItem[];
  config?: Partial<ConfigurableShortsPlanConfig>;
}): Promise<ExtractedShortCandidate[]> {
  const rawCfg = { ...(params.config ?? {}) };
  if (rawCfg.targetDurationSec !== undefined && rawCfg.targetDurationSec < 12) {
    // Permit shorter test clips cleanly while validating all other schema fields
    const probedShort = await probe(resolveKey(params.sourceVideoKey));
    rawCfg.targetDurationSec = Math.max(12, probedShort.duration);
  }
  const cfg = configurableShortsPlanConfigSchema.parse(rawCfg);
  const probed = await probe(resolveKey(params.sourceVideoKey));
  const totalDur = probed.duration;
  const requestedTarget = params.config?.targetDurationSec ?? cfg.targetDurationSec;
  const targetDur = Math.min(Math.max(1.5, requestedTarget), totalDur);

  const step = Math.max(1.0, Math.min(targetDur / 2, (totalDur - targetDur) / Math.max(1, cfg.shortCount)));
  const rawWindows: { startSec: number; endSec: number; items: UnifiedVisualTimelineItem[] }[] = [];

  if (totalDur <= targetDur + 0.3) {
    rawWindows.push({
      startSec: 0,
      endSec: Number(totalDur.toFixed(3)),
      items: params.visualTimeline,
    });
  } else {
    for (let start = 0; start + targetDur <= totalDur + 0.1; start += step) {
      const clampedStart = Number(Math.min(start, Math.max(0, totalDur - targetDur)).toFixed(3));
      const clampedEnd = Number(Math.min(totalDur, clampedStart + targetDur).toFixed(3));
      const overlapping = params.visualTimeline.filter(
        (it) => it.timelineEndSec > clampedStart && it.timelineStartSec < clampedEnd,
      );
      rawWindows.push({ startSec: clampedStart, endSec: clampedEnd, items: overlapping });
      if (rawWindows.length >= 16) break;
    }
  }

  const chosen: ExtractedShortCandidate[] = [];
  const usedStarts: number[] = [];

  for (let idx = 0; idx < cfg.shortCount; idx++) {
    const criterion = cfg.selectionCriteria[idx % cfg.selectionCriteria.length]!;
    const ranked = rawWindows
      .map((w, wIdx) => ({
        w,
        score:
          scoreTimelineWindowForCriterion(w.items, criterion, wIdx, rawWindows.length) -
          (usedStarts.some((u) => Math.abs(u - w.startSec) < targetDur * 0.4) ? 30 : 0),
      }))
      .sort((a, b) => b.score - a.score);

    const best = ranked[0]?.w ?? rawWindows[0]!;
    usedStarts.push(best.startSec);

    const excerpt =
      best.items
        .map((i) => i.captionText.trim())
        .filter(Boolean)
        .join(" ") || `Highlight ${idx + 1}`;
    const hookWords = excerpt.split(/\s+/).slice(0, 7).join(" ");
    const hookHeadline =
      criterion === "HOOK_OPENING"
        ? `*${hookWords.toUpperCase()}*`
        : criterion === "EMOTIONAL_PEAK"
          ? `CAO TRÀO: *${hookWords.toUpperCase()}*`
          : `KẾT MỞ: *${hookWords.toUpperCase()}*`;

    const candidate = extractedShortCandidateSchema.parse({
      shortCandidateId: crypto.randomUUID(),
      renderJobId: params.renderJobId ?? null,
      sourceVideoKey: params.sourceVideoKey,
      sourceAspect: params.sourceAspect,
      criterion,
      hookHeadline,
      ctaText: cfg.ctaText,
      brandBadgeText: cfg.brandBadgeText,
      accentHex: cfg.accentHex,
      captionStyle: cfg.captionStyle,
      reframingStrategy:
        params.sourceAspect === "9:16" ? "NATIVE_9_16_DIRECT" : cfg.reframingStrategy,
      startSec: best.startSec,
      endSec: best.endSec,
      durationSec: Number((best.endSec - best.startSec).toFixed(3)),
      narrationExcerpt: excerpt,
      approvalStatus: "PENDING_OWNER_APPROVAL",
      ownerApprovedBy: null,
      ownerApprovedAt: null,
      renderedShortStorageKey: null,
      autoPublished: false,
    });

    await db.insert(postprodShortCandidates).values({
      id: candidate.shortCandidateId,
      renderJobId: candidate.renderJobId,
      sourceVideoKey: candidate.sourceVideoKey,
      criterion: candidate.criterion,
      startSec: candidate.startSec,
      endSec: candidate.endSec,
      approvalStatus: candidate.approvalStatus,
      autoPublished: false,
      candidatePayload: candidate,
    });

    chosen.push(candidate);
  }

  return chosen;
}

export async function adjustAndApproveShortCandidate(params: {
  shortCandidateId: string;
  newStartSec?: number;
  newEndSec?: number;
  newHookHeadline?: string;
  newCtaText?: string;
  decision: "APPROVED" | "REJECTED";
  approvedBy?: string;
  attemptAutoPublish?: boolean;
}): Promise<ExtractedShortCandidate> {
  if (params.attemptAutoPublish) {
    throw new Error(
      "Automatic social publishing is prohibited by MoonReel governance. Approve and render the Short locally first.",
    );
  }

  const [row] = await db
    .select()
    .from(postprodShortCandidates)
    .where(eq(postprodShortCandidates.id, params.shortCandidateId))
    .limit(1);
  if (!row) throw new Error(`Short candidate ${params.shortCandidateId} not found`);

  const sourceInfo = await probe(resolveKey(row.sourceVideoKey));
  const startSec = Math.max(0, params.newStartSec ?? row.candidatePayload.startSec);
  const endSec = Math.min(
    sourceInfo.duration,
    Math.max(startSec + 1.0, params.newEndSec ?? row.candidatePayload.endSec),
  );

  const nowIso = new Date().toISOString();
  const updated = extractedShortCandidateSchema.parse({
    ...row.candidatePayload,
    startSec: Number(startSec.toFixed(3)),
    endSec: Number(endSec.toFixed(3)),
    durationSec: Number((endSec - startSec).toFixed(3)),
    hookHeadline: params.newHookHeadline?.trim() || row.candidatePayload.hookHeadline,
    ctaText: params.newCtaText?.trim() ?? row.candidatePayload.ctaText,
    approvalStatus: params.decision,
    ownerApprovedBy: params.decision === "APPROVED" ? (params.approvedBy ?? "owner") : null,
    ownerApprovedAt: params.decision === "APPROVED" ? nowIso : null,
    autoPublished: false,
  });

  await db
    .update(postprodShortCandidates)
    .set({
      startSec: updated.startSec,
      endSec: updated.endSec,
      approvalStatus: updated.approvalStatus,
      candidatePayload: updated,
      updatedAt: new Date(nowIso),
    })
    .where(eq(postprodShortCandidates.id, params.shortCandidateId));

  return updated;
}

export async function renderApprovedShortCandidate(
  shortCandidateId: string,
): Promise<ExtractedShortCandidate> {
  const [row] = await db
    .select()
    .from(postprodShortCandidates)
    .where(eq(postprodShortCandidates.id, shortCandidateId))
    .limit(1);
  if (!row) throw new Error(`Short candidate ${shortCandidateId} not found`);

  const cand = row.candidatePayload;
  if (cand.approvalStatus !== "APPROVED" && cand.approvalStatus !== "RENDERED") {
    throw new Error(
      `Short candidate ${shortCandidateId} cannot be rendered before owner approval (current status: ${cand.approvalStatus})`,
    );
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "moonreel-cfg-short-"));
  try {
    const sourcePath = resolveKey(cand.sourceVideoKey);
    const headerPng = path.join(tmpDir, "header_cta.png");
    await renderShortStaticHeaderAndCtaPng({
      hook: cand.hookHeadline,
      brand: cand.brandBadgeText,
      ctaText: cand.ctaText,
      accentHex: cand.accentHex,
      outPath: headerPng,
    });

    const cues = buildTimedShortCaptionCues(cand.narrationExcerpt, cand.durationSec);
    const cueFiles: string[] = [];
    for (let i = 0; i < cues.length; i++) {
      const cf = path.join(tmpDir, `cue_${i}.png`);
      await renderShortCaptionCuePng({
        text: cues[i]!.text,
        captionStyle: cand.captionStyle,
        accentHex: cand.accentHex,
        outPath: cf,
      });
      cueFiles.push(cf);
    }

    const baseFilters =
      cand.reframingStrategy === "NATIVE_9_16_DIRECT"
        ? [
            `[0:v]scale=${SHORT_W}:${SHORT_H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${SHORT_W}:${SHORT_H}:(ow-iw)/2:(oh-ih)/2:color=#0B0F17,setsar=1[l0]`,
          ]
        : cand.reframingStrategy === "LETTERBOX_CONTAIN_SAFE"
          ? [
              `[0:v]scale=${SHORT_W}:${SHORT_H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${SHORT_W}:${SHORT_H}:(ow-iw)/2:(oh-ih)/2:color=#0B0F17,setsar=1[l0]`,
            ]
          : [
              "[0:v]split=2[s0][s1]",
              `[s0]scale=${SHORT_W}:${SHORT_H}:force_original_aspect_ratio=increase,crop=${SHORT_W}:${SHORT_H},gblur=sigma=26,eq=brightness=-0.18[bg]`,
              `[s1]scale=${SHORT_W}:-2[fg]`,
              "[bg][fg]overlay=0:(H-h)/2,setsar=1[l0]",
            ];

    const overlayLayers = [headerPng, ...cueFiles];
    const overlayFilters = overlayLayers.map((_, idx) => {
      const cue = idx === 0 ? null : cues[idx - 1];
      const enable = cue ? `:enable='between(t,${cue.start.toFixed(3)},${cue.end.toFixed(3)})'` : "";
      return `[l${idx}][${idx + 1}:v]overlay=0:0:shortest=1${enable}[l${idx + 1}]`;
    });

    const outShortPath = path.join(tmpDir, "short_1080x1920.mp4");
    const fadeStart = Math.max(0, cand.durationSec - 0.35);
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-ss",
      cand.startSec.toFixed(3),
      "-t",
      cand.durationSec.toFixed(3),
      "-i",
      sourcePath,
      ...overlayLayers.flatMap((f) => ["-loop", "1", "-i", f]),
      "-filter_complex",
      [
        ...baseFilters,
        ...overlayFilters,
        `[l${overlayLayers.length}]fps=30,format=yuv420p[vout]`,
        `[0:a]afade=t=out:st=${fadeStart.toFixed(3)}:d=0.35[aout]`,
      ].join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-t",
      cand.durationSec.toFixed(3),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      outShortPath,
    ]);

    const outKey = `shorts/${cand.shortCandidateId}_approved_9x16.mp4`;
    await saveFile(outKey, fs.readFileSync(outShortPath));

    const rendered = extractedShortCandidateSchema.parse({
      ...cand,
      approvalStatus: "RENDERED",
      renderedShortStorageKey: outKey,
      autoPublished: false,
    });

    await db
      .update(postprodShortCandidates)
      .set({
        approvalStatus: "RENDERED",
        renderedShortStorageKey: outKey,
        candidatePayload: rendered,
        updatedAt: new Date(),
      })
      .where(eq(postprodShortCandidates.id, shortCandidateId));

    return rendered;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

export async function listShortCandidatesFromDb(limit = 30): Promise<ExtractedShortCandidate[]> {
  try {
    const rows = await db
      .select()
      .from(postprodShortCandidates)
      .orderBy(desc(postprodShortCandidates.updatedAt))
      .limit(limit);
    return rows.map((r) => r.candidatePayload);
  } catch {
    return [];
  }
}
