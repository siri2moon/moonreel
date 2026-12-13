/**
 * MULTI-LEVEL TIMELINE ENGINE
 * Strictly separates and maintains exact timestamp mappings across 5 distinct tiers:
 *   1. NarrativeBeatNode (story arc intervals)
 *   2. DirectorSceneNode (1 narrative scene -> 1..N planned shots; locked to audio cues in SCRIPT_LOCK_MODE)
 *   3. DirectorShotNode (individual planned camera setups)
 *   4. ProviderGenerationClipNode (1 generation call may cover 1 shot OR multiple continuous micro-shots,
 *      and may generate e.g. 10.0s raw media when only a sub-range is retained!)
 *   5. FinalEditSegmentNode (exact [sourceTrimInSec .. sourceTrimOutSec] -> [timelineStartSec .. timelineEndSec])
 */
import type { ProviderCapabilities } from "@/lib/contracts/universal-studio";
import {
  multiLevelTimelineSchema,
  type AudioCueTimestamp,
  type DirectorSceneNode,
  type DirectorShotNode,
  type FinalEditSegmentNode,
  type MultiLevelTimeline,
  type NarrativeBeatNode,
  type ProviderGenerationClipNode,
} from "./schema";

export interface TimelineValidationReport {
  valid: boolean;
  errors: string[];
  stats: {
    beatCount: number;
    sceneCount: number;
    shotCount: number;
    generationClipCount: number;
    finalSegmentCount: number;
    multiShotSceneCount: number;
    multiShotGenerationClipCount: number;
    trimmedSegmentCount: number;
    totalFinalDurationSec: number;
  };
}

/**
 * Constructs a decoupled 5-tier Multi-Level Timeline from planned scenes and shots,
 * respecting provider clip duration ceilings/floors (e.g. Muse 10s raw generation clips
 * trimmed cleanly to 4.5s edit segments, or bundling 2 short continuous shots into 1 clip
 * when supported!).
 */
export function assembleMultiLevelTimeline(input: {
  clockMode: "voice" | "music_grid" | "reads";
  aspectRatio: "9:16" | "16:9";
  fps?: number;
  beats: NarrativeBeatNode[];
  scenes: Omit<DirectorSceneNode, "shotIds">[];
  shots: DirectorShotNode[];
  providerCapabilities: ProviderCapabilities;
  allowMultiShotSingleClipPacking?: boolean;
}): MultiLevelTimeline {
  const fps = input.fps ?? 24;
  const cap = input.providerCapabilities;

  // Wire shotIds onto each scene
  const scenesWithShots: DirectorSceneNode[] = input.scenes.map((sc) => ({
    ...sc,
    shotIds: input.shots.filter((sh) => sh.sceneId === sc.id).map((sh) => sh.id),
  }));

  const providerGenerationClips: ProviderGenerationClipNode[] = [];
  const finalEditSegments: FinalEditSegmentNode[] = [];

  let editCursorSec = 0;
  let shotIdx = 0;

  while (shotIdx < input.shots.length) {
    const shot = input.shots[shotIdx];

    if (shot.renderRoute === "CODE_SANDBOX") {
      // Deterministic code sandbox renders exact frame-accurate duration + small 0.2s handle
      const rawDur = Number((shot.plannedDurationSec + 0.2).toFixed(3));
      const clipId = `clip_${String(providerGenerationClips.length + 1).padStart(3, "0")}`;
      providerGenerationClips.push({
        id: clipId,
        clipIndex: providerGenerationClips.length,
        providerId: "code-motion",
        generationMode: "deterministic_code_sandbox",
        coveredShotIds: [shot.id],
        rawGeneratedDurationSec: rawDur,
        aspectRatio: input.aspectRatio,
        providerPrompt: shot.compiledMotionPrompt,
        providerAdaptationNote: "Deterministic frame-accurate code sandbox render with 0.20s tail handle.",
        status: "planned",
        artifactStorageKey: null,
      });

      const segStart = Number(editCursorSec.toFixed(3));
      const segEnd = Number((segStart + shot.plannedDurationSec).toFixed(3));
      finalEditSegments.push({
        id: `seg_${String(finalEditSegments.length + 1).padStart(3, "0")}`,
        segmentIndex: finalEditSegments.length,
        shotId: shot.id,
        sceneId: shot.sceneId,
        generationClipId: clipId,
        sourceTrimInSec: 0,
        sourceTrimOutSec: Number(shot.plannedDurationSec.toFixed(3)),
        timelineStartSec: segStart,
        timelineEndSec: segEnd,
        transitionIn: shot.matchCutWithNext ? "match_cut" : "hard_cut",
        captionText: shot.narrationExcerpt,
      });
      editCursorSec = segEnd;
      shotIdx++;
      continue;
    }

    // Check if two consecutive short shots in the SAME scene can share a single multi-shot provider generation clip
    const nextShot = input.shots[shotIdx + 1];
    const canPackTwoShots =
      Boolean(input.allowMultiShotSingleClipPacking) &&
      nextShot !== undefined &&
      nextShot.renderRoute === "PROVIDER_VIDEO_MODEL" &&
      nextShot.sceneId === shot.sceneId &&
      shot.plannedDurationSec + nextShot.plannedDurationSec + 0.8 <= cap.maxClipDurationSeconds;

    if (canPackTwoShots && nextShot) {
      const combinedNeeded = shot.plannedDurationSec + nextShot.plannedDurationSec + 0.8;
      const rawDur = Number(
        Math.max(cap.minClipDurationSeconds, Math.min(cap.maxClipDurationSeconds, Math.ceil(combinedNeeded))).toFixed(3),
      );
      const clipId = `clip_${String(providerGenerationClips.length + 1).padStart(3, "0")}`;
      const leadTrimPad = 0.25;

      providerGenerationClips.push({
        id: clipId,
        clipIndex: providerGenerationClips.length,
        providerId: cap.providerId,
        generationMode: "multi_shot_single_generation",
        coveredShotIds: [shot.id, nextShot.id],
        rawGeneratedDurationSec: rawDur,
        aspectRatio: input.aspectRatio,
        providerPrompt: [
          `[MULTI-BEAT CONTINUOUS TAKE — ${rawDur.toFixed(1)}s]`,
          `0.0s–${(leadTrimPad + shot.plannedDurationSec).toFixed(1)}s: ${shot.compiledMotionPrompt}`,
          `${(leadTrimPad + shot.plannedDurationSec).toFixed(1)}s–${(leadTrimPad + shot.plannedDurationSec + nextShot.plannedDurationSec).toFixed(1)}s: ${nextShot.compiledMotionPrompt}`,
        ].join(" "),
        providerAdaptationNote: `Packed 2 continuous shots (${shot.id}, ${nextShot.id}) into 1 ${rawDur}s ${cap.providerId} generation clip with sub-clip edit trims.`,
        status: "planned",
        artifactStorageKey: null,
      });

      // Segment 1 from [0.25 .. 0.25 + shot.plannedDurationSec]
      const s1In = leadTrimPad;
      const s1Out = Number((s1In + shot.plannedDurationSec).toFixed(3));
      const t1Start = Number(editCursorSec.toFixed(3));
      const t1End = Number((t1Start + shot.plannedDurationSec).toFixed(3));
      finalEditSegments.push({
        id: `seg_${String(finalEditSegments.length + 1).padStart(3, "0")}`,
        segmentIndex: finalEditSegments.length,
        shotId: shot.id,
        sceneId: shot.sceneId,
        generationClipId: clipId,
        sourceTrimInSec: s1In,
        sourceTrimOutSec: s1Out,
        timelineStartSec: t1Start,
        timelineEndSec: t1End,
        transitionIn: "hard_cut",
        captionText: shot.narrationExcerpt,
      });

      // Segment 2 from [s1Out + 0.15 .. s1Out + 0.15 + nextShot.plannedDurationSec]
      const s2In = Number((s1Out + 0.15).toFixed(3));
      const s2Out = Number((s2In + nextShot.plannedDurationSec).toFixed(3));
      const t2Start = t1End;
      const t2End = Number((t2Start + nextShot.plannedDurationSec).toFixed(3));
      finalEditSegments.push({
        id: `seg_${String(finalEditSegments.length + 1).padStart(3, "0")}`,
        segmentIndex: finalEditSegments.length,
        shotId: nextShot.id,
        sceneId: nextShot.sceneId,
        generationClipId: clipId,
        sourceTrimInSec: s2In,
        sourceTrimOutSec: s2Out,
        timelineStartSec: t2Start,
        timelineEndSec: t2End,
        transitionIn: "match_cut",
        captionText: nextShot.narrationExcerpt,
      });

      editCursorSec = t2End;
      shotIdx += 2;
      continue;
    }

    // Standard single-shot generation clip: provider often generates e.g. 8s or 10s raw media
    // while the FinalEditSegment trims out the cleanest [sourceTrimInSec .. sourceTrimOutSec] window!
    const defaultProviderDuration =
      cap.providerId === "muse2api"
        ? Math.max(cap.minClipDurationSeconds, Math.min(cap.maxClipDurationSeconds, Math.max(8, Math.ceil(shot.plannedDurationSec + 1.0))))
        : Math.max(cap.minClipDurationSeconds, Math.min(cap.maxClipDurationSeconds, Number((shot.plannedDurationSec + 0.6).toFixed(2))));

    const effectivePlanned = Math.min(shot.plannedDurationSec, defaultProviderDuration - 0.2);
    const trimIn = defaultProviderDuration - effectivePlanned >= 0.5 ? 0.25 : 0;
    const trimOut = Number((trimIn + effectivePlanned).toFixed(3));
    const clipId = `clip_${String(providerGenerationClips.length + 1).padStart(3, "0")}`;

    providerGenerationClips.push({
      id: clipId,
      clipIndex: providerGenerationClips.length,
      providerId: cap.providerId,
      generationMode: cap.supportsLastFrame ? "flf2v_bounded" : "single_shot_keyframe_i2v",
      coveredShotIds: [shot.id],
      rawGeneratedDurationSec: Number(defaultProviderDuration.toFixed(3)),
      aspectRatio: input.aspectRatio,
      providerPrompt: shot.compiledMotionPrompt,
      providerAdaptationNote: `Generated ${defaultProviderDuration.toFixed(1)}s raw clip on ${cap.providerId}; FinalEditSegment retains [${trimIn.toFixed(2)}s..${trimOut.toFixed(2)}s] (${effectivePlanned.toFixed(2)}s).`,
      status: "planned",
      artifactStorageKey: null,
    });

    const segStart = Number(editCursorSec.toFixed(3));
    const segEnd = Number((segStart + effectivePlanned).toFixed(3));
    finalEditSegments.push({
      id: `seg_${String(finalEditSegments.length + 1).padStart(3, "0")}`,
      segmentIndex: finalEditSegments.length,
      shotId: shot.id,
      sceneId: shot.sceneId,
      generationClipId: clipId,
      sourceTrimInSec: trimIn,
      sourceTrimOutSec: trimOut,
      timelineStartSec: segStart,
      timelineEndSec: segEnd,
      transitionIn: shot.matchCutWithNext ? "match_cut" : "hard_cut",
      captionText: shot.narrationExcerpt,
    });

    editCursorSec = segEnd;
    shotIdx++;
  }

  return multiLevelTimelineSchema.parse({
    schemaVersion: "4.0",
    clockMode: input.clockMode,
    aspectRatio: input.aspectRatio,
    fps,
    totalDurationSec: Number(Math.max(0.5, editCursorSec).toFixed(3)),
    narrativeBeats: input.beats,
    scenes: scenesWithShots,
    shots: input.shots,
    providerGenerationClips,
    finalEditSegments,
  });
}

/**
 * Exact forward timestamp resolver: maps any timestamp `finalTimeSec` on the Final Master Edit
 * back to its exact FinalEditSegment, DirectorShot, DirectorScene, NarrativeBeat,
 * ProviderGenerationClip, and exact local `sourceClipTimeSec`!
 */
export function mapFinalTimelineTimestamp(
  timeline: MultiLevelTimeline,
  finalTimeSec: number,
): {
  beatId: string;
  sceneId: string;
  shotId: string;
  segmentId: string;
  generationClipId: string;
  sourceClipTimeSec: number;
  finalTimeSec: number;
} | null {
  if (finalTimeSec < 0 || finalTimeSec > timeline.totalDurationSec + 1e-4) return null;
  const clamped = Math.min(finalTimeSec, timeline.totalDurationSec);

  const seg =
    timeline.finalEditSegments.find(
      (s, idx) =>
        clamped >= s.timelineStartSec - 1e-6 &&
        (clamped < s.timelineEndSec - 1e-6 ||
          (idx === timeline.finalEditSegments.length - 1 && clamped <= s.timelineEndSec + 1e-4)),
    ) ?? null;
  if (!seg) return null;

  const offsetInSegment = Math.max(0, clamped - seg.timelineStartSec);
  const sourceClipTimeSec = Number((seg.sourceTrimInSec + offsetInSegment).toFixed(3));
  const scene = timeline.scenes.find((sc) => sc.id === seg.sceneId);
  const beatId = scene?.beatId ?? timeline.narrativeBeats[0].id;

  return {
    beatId,
    sceneId: seg.sceneId,
    shotId: seg.shotId,
    segmentId: seg.id,
    generationClipId: seg.generationClipId,
    sourceClipTimeSec,
    finalTimeSec: Number(clamped.toFixed(3)),
  };
}

/**
 * Exact reverse timestamp resolver: maps a local timestamp inside a `ProviderGenerationClip`
 * to its corresponding FinalEditSegment timestamp (or `null` if that frame was trimmed out!).
 */
export function mapSourceClipTimestampToFinalTimeline(
  timeline: MultiLevelTimeline,
  generationClipId: string,
  sourceTimeSec: number,
): {
  retainedInFinalEdit: boolean;
  segmentId: string | null;
  shotId: string | null;
  finalTimelineTimeSec: number | null;
} {
  const matchingSeg = timeline.finalEditSegments.find(
    (s) =>
      s.generationClipId === generationClipId &&
      sourceTimeSec >= s.sourceTrimInSec - 1e-6 &&
      sourceTimeSec <= s.sourceTrimOutSec + 1e-6,
  );
  if (!matchingSeg) {
    return {
      retainedInFinalEdit: false,
      segmentId: null,
      shotId: null,
      finalTimelineTimeSec: null,
    };
  }
  const offset = Math.max(0, sourceTimeSec - matchingSeg.sourceTrimInSec);
  return {
    retainedInFinalEdit: true,
    segmentId: matchingSeg.id,
    shotId: matchingSeg.shotId,
    finalTimelineTimeSec: Number((matchingSeg.timelineStartSec + offset).toFixed(3)),
  };
}

/**
 * Programmatic 5-tier Timeline Integrity Checker (clean-room TypeScript counterpart of
 * `win4r/video-director/scripts/check_timeline.py`).
 */
export function validateMultiLevelTimeline(
  timeline: MultiLevelTimeline,
  lockedAudioCues?: AudioCueTimestamp[],
): TimelineValidationReport {
  const errors: string[] = [];
  const clipById = new Map(timeline.providerGenerationClips.map((c) => [c.id, c]));
  const shotById = new Map(timeline.shots.map((s) => [s.id, s]));

  let expectedCursor = 0;
  for (const seg of timeline.finalEditSegments) {
    if (seg.timelineEndSec <= seg.timelineStartSec) {
      errors.push(`Segment ${seg.id} has non-positive timeline duration.`);
    }
    if (Math.abs(seg.timelineStartSec - expectedCursor) > 0.02) {
      errors.push(
        `Segment ${seg.id} starts at ${seg.timelineStartSec}s instead of contiguous cursor ${expectedCursor}s.`,
      );
    }
    const clip = clipById.get(seg.generationClipId);
    if (!clip) {
      errors.push(`Segment ${seg.id} references missing generationClipId ${seg.generationClipId}.`);
    } else {
      if (seg.sourceTrimInSec < 0 || seg.sourceTrimOutSec <= seg.sourceTrimInSec) {
        errors.push(`Segment ${seg.id} has invalid source trim [${seg.sourceTrimInSec}, ${seg.sourceTrimOutSec}].`);
      }
      if (seg.sourceTrimOutSec > clip.rawGeneratedDurationSec + 0.01) {
        errors.push(
          `Segment ${seg.id} trimOut (${seg.sourceTrimOutSec}s) exceeds raw clip ${clip.id} duration (${clip.rawGeneratedDurationSec}s).`,
        );
      }
      if (!clip.coveredShotIds.includes(seg.shotId)) {
        errors.push(`Clip ${clip.id} coveredShotIds does not include segment shotId ${seg.shotId}.`);
      }
    }
    if (!shotById.has(seg.shotId)) {
      errors.push(`Segment ${seg.id} references unknown shotId ${seg.shotId}.`);
    }
    const segDur = seg.timelineEndSec - seg.timelineStartSec;
    const trimDur = seg.sourceTrimOutSec - seg.sourceTrimInSec;
    if (Math.abs(segDur - trimDur) > 0.02) {
      errors.push(`Segment ${seg.id} timeline duration (${segDur}s) mismatches source trim duration (${trimDur}s).`);
    }
    expectedCursor = seg.timelineEndSec;
  }

  if (Math.abs(expectedCursor - timeline.totalDurationSec) > 0.05) {
    errors.push(`Total timeline duration (${timeline.totalDurationSec}s) mismatches segment sum (${expectedCursor}s).`);
  }

  if (lockedAudioCues && lockedAudioCues.length > 0) {
    const audioSpan =
      Math.max(...lockedAudioCues.map((c) => c.endSec)) - Math.min(...lockedAudioCues.map((c) => c.startSec));
    if (Math.abs(timeline.totalDurationSec - audioSpan) > 0.25) {
      errors.push(
        `Locked audio cues span ${audioSpan.toFixed(2)}s, but timeline totalDurationSec is ${timeline.totalDurationSec.toFixed(2)}s.`,
      );
    }
  }

  const multiShotSceneCount = timeline.scenes.filter((sc) => sc.shotIds.length > 1).length;
  const multiShotGenerationClipCount = timeline.providerGenerationClips.filter(
    (c) => c.coveredShotIds.length > 1,
  ).length;
  const trimmedSegmentCount = timeline.finalEditSegments.filter((seg) => {
    const clip = clipById.get(seg.generationClipId);
    return clip ? seg.sourceTrimInSec > 0 || seg.sourceTrimOutSec < clip.rawGeneratedDurationSec - 0.05 : false;
  }).length;

  return {
    valid: errors.length === 0,
    errors,
    stats: {
      beatCount: timeline.narrativeBeats.length,
      sceneCount: timeline.scenes.length,
      shotCount: timeline.shots.length,
      generationClipCount: timeline.providerGenerationClips.length,
      finalSegmentCount: timeline.finalEditSegments.length,
      multiShotSceneCount,
      multiShotGenerationClipCount,
      trimmedSegmentCount,
      totalFinalDurationSec: timeline.totalDurationSec,
    },
  };
}
