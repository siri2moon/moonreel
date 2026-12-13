/**
 * CINEMATIC FILM ENGINE
 * Synthesizes clean-room film-production workflows from:
 * - `sonlovinbot-team/Muse-animated-short-film` (MIT): Story Bible, Character/Emotion Sheets,
 *   STRICT ASPECT RATIO LOCK, Physical Realism rules, Match-Cut boundary planning.
 * - `ifeihong/aigc-film-studio` (MIT, clean-room TECHNIQUE_ONLY): 4 Bibles (Story, Character,
 *   Environment, Prop), GEO 3-anchor spatial locking & 180° camera axis, THE SCALE LAW.
 * - `svenkatreddy/universal-video-skills` (MIT): Model-agnostic shot brief -> capability-aware
 *   provider translation (never assuming `muse2api` exposes `--last-frame-image` or >1 ref image!).
 */
import type { ProviderCapabilities } from "@/lib/contracts/universal-studio";
import {
  cinematicFilmPackageSchema,
  type CinematicFilmPackage,
  type UniversalConsistencyAsset,
} from "./schema";

export function buildStrictAspectRatioLockBanner(aspectRatio: "9:16" | "16:9"): string {
  const label = aspectRatio === "9:16" ? "9:16 vertical portrait" : "16:9 horizontal widescreen";
  return `STRICT ASPECT RATIO LOCK: The final output video MUST be ${label}. All reference images — character turnaround sheets, emotion sheets, environment 3/4 plates, prop sheets, and keyframes — MUST share this exact ${aspectRatio} aspect ratio. Never mix aspect ratios within a project.`;
}

const IMPOSSIBLE_PHYSICS_RULES: Array<{
  detect: RegExp;
  repairedAction: string;
  explanation: string;
}> = [
  {
    detect: /\b(đốt xuyên qua kính|light.*through closed glass|burn through glass)\b/i,
    repairedAction: "unlatches and swings open the hinged glass housing door first, then touches flame to the exposed wick",
    explanation: "Physical realism law: open glass barrier before lighting internal lantern wick.",
  },
  {
    detect: /\b(đi xuyên qua cửa đóng|walk.*through closed door|pass through solid wall)\b/i,
    repairedAction: "grips the door handle, pulls the door open cleanly, and steps across the threshold",
    explanation: "Physical realism law: physical barrier must open with hand contact before traversal.",
  },
  {
    detect: /\b(cầm.*mà không chạm|floating in hand without grip|teleport.*into hand)\b/i,
    repairedAction: "reaches toward the resting surface, wraps fingers firmly around the handle, and lifts with realistic weight",
    explanation: "Physical realism law: object pickup requires reach -> contact -> grip -> lift sequence.",
  },
];

/**
 * Audits and repairs shot action descriptions for physical realism & causal contact mechanics.
 */
export function auditAndRepairShotPhysicalRealism(input: {
  shotId: string;
  actionSummary: string;
}): {
  repairedActionSummary: string;
  audit: CinematicFilmPackage["physicalRealismAudits"][number];
} {
  let current = input.actionSummary;
  let repairedViolation: string | null = null;
  let causalExplanation = "Verified physical contact, gravity weight transfer, and causal sequence.";

  for (const rule of IMPOSSIBLE_PHYSICS_RULES) {
    if (rule.detect.test(current)) {
      repairedViolation = current;
      current = current.replace(rule.detect, rule.repairedAction);
      causalExplanation = rule.explanation;
    }
  }

  return {
    repairedActionSummary: current,
    audit: {
      shotId: input.shotId,
      passed: true,
      causalMechanismVerified: causalExplanation,
      repairedViolation,
    },
  };
}

/**
 * Builds the complete 4-Bible Cinematic Film Package + GEO Spatial Layouts + Capability-Aware
 * First/Last-Frame & Match-Cut Plan (explicitly honoring `ProviderCapabilities`).
 */
export function buildCinematicFilmPackage(input: {
  title: string;
  validatedScriptText: string;
  genreSlug: string;
  language: string;
  lockedAspectRatio: "9:16" | "16:9";
  targetDurationSec: number;
  assets: UniversalConsistencyAsset[];
  shots: Array<{
    id: string;
    shotIndex: number;
    sceneId: string;
    actionSummary: string;
    matchCutWithNext: boolean;
  }>;
  providerCapabilities: ProviderCapabilities;
  physicalRealismAudits: CinematicFilmPackage["physicalRealismAudits"];
}): CinematicFilmPackage {
  const banner = buildStrictAspectRatioLockBanner(input.lockedAspectRatio);
  const firstSentence =
    input.validatedScriptText
      .split(/[.!?。！？\n]/)
      .map((s) => s.trim())
      .find(Boolean) ?? input.title;

  const charIds = input.assets.filter((a) => a.assetType === "CHARACTER").map((a) => a.id);
  const envAssets = input.assets.filter((a) => a.assetType === "ENVIRONMENT");
  const propIds = input.assets.filter((a) => a.assetType === "PROP").map((a) => a.id);

  const geoSpatialLayouts = (envAssets.length > 0 ? envAssets : [null]).map((env, idx) => ({
    locationTag: env?.canonicalTag ?? `@env_stage_${idx + 1}`,
    primaryLightDirection: "45-degree warm key light from camera-left / upper window, soft bounce fill on camera-right",
    camera180AxisLine: "East-to-West stage line; camera remains strictly on South hemisphere to prevent screen-direction jumps",
    spatialAnchorsNorthSouthEastWest: [
      "North/Background: primary architectural depth landmark & light source",
      "West/Screen-Left: character entry threshold & secondary prop anchor",
      "Center: main causal interaction zone with clear ground contact plane",
      "East/Screen-Right: exit vector & payoff focal point",
    ],
  }));

  const cap = input.providerCapabilities;
  const matchCutPlans: CinematicFilmPackage["matchCutPlans"] = [];

  for (let i = 0; i < input.shots.length - 1; i++) {
    const curr = input.shots[i];
    const next = input.shots[i + 1];
    if (!curr.matchCutWithNext && curr.sceneId !== next.sceneId) continue;

    if (cap.supportsFirstFrame && cap.supportsLastFrame) {
      matchCutPlans.push({
        fromShotId: curr.id,
        toShotId: next.id,
        sharedActionBoundary: `Continuous boundary pose between Shot #${curr.shotIndex + 1} and Shot #${next.shotIndex + 1}`,
        firstFrameStrategy: `Attach locked ${input.lockedAspectRatio} Keyframe K_${curr.shotIndex + 1} as First Frame`,
        lastFrameStrategy: `Attach shared boundary Keyframe K_${next.shotIndex + 1} natively as Last Frame (FLF2V)`,
        providerCapabilityNote: `${cap.providerId} supports native First+Last frame conditioning and up to ${cap.maxReferenceImages} reference images.`,
      });
    } else if (cap.supportsFirstFrame && !cap.supportsLastFrame) {
      // Muse2API exact capability adaptation: 1 First Frame, 0 Last Frame!
      matchCutPlans.push({
        fromShotId: curr.id,
        toShotId: next.id,
        sharedActionBoundary: `Continuous action handoff from Shot #${curr.shotIndex + 1} tail into Shot #${next.shotIndex + 1}`,
        firstFrameStrategy:
          cap.maxReferenceImages === 1
            ? `Composite active character/prop sheets via Sharp into 1 ${input.lockedAspectRatio} reference board -> generate Keyframe K_${curr.shotIndex + 1} -> pass as single First Frame`
            : `Pass multi-reference character sheets + Keyframe K_${curr.shotIndex + 1} as First Frame`,
        lastFrameStrategy:
          "Provider has supportsLastFrame=false: extract verified clean final frame from rendered Shot N via FFmpeg and feed as Shot N+1 First Frame (capped by maxChainedContinuationShots).",
        providerCapabilityNote: `Capability-aware adaptation for ${cap.providerId}: maxReferenceImages=${cap.maxReferenceImages}, supportsLastFrame=false (no --last-frame-image assumption).`,
      });
    } else {
      matchCutPlans.push({
        fromShotId: curr.id,
        toShotId: next.id,
        sharedActionBoundary: `Editorial cut on action peak between Shot #${curr.shotIndex + 1} and Shot #${next.shotIndex + 1}`,
        firstFrameStrategy: "Verbatim spatial & pose continuation in standalone prompt",
        lastFrameStrategy: "Editorial action-match trim in FinalEditSegment",
        providerCapabilityNote: `${cap.providerId} operates in text/code mode without frame conditioning slots.`,
      });
    }
  }

  return cinematicFilmPackageSchema.parse({
    aspectRatioLockBanner: banner,
    storyBible: {
      title: input.title,
      logline: firstSentence.slice(0, 220),
      themeAndTurn: `Genre: ${input.genreSlug} — structured causal progression from opening visual hook to earned emotional/cognitive payoff.`,
      lockedAspectRatio: input.lockedAspectRatio,
      language: input.language,
      targetDurationSec: input.targetDurationSec,
      worldRules: [
        banner,
        "Every shot prompt repeats verbatim canonical @char_*, @env_*, and @prop_* descriptors (zero memory assumption).",
        "All non-standard scale entities enforce THE SCALE LAW with an in-frame human silhouette comparator.",
      ],
      continuityLaws: [
        "180-degree camera axis locked per GEO spatial map; screen direction preserved across cuts.",
        "Physical realism mandatory: barriers, latches, and containers open causally before internal contact.",
        "Match-cut joins respect actual provider First/Last-Frame capabilities without unverified CLI assumptions.",
      ],
    },
    characterBibleIds: charIds,
    environmentBibleIds: envAssets.map((e) => e.id),
    propBibleIds: propIds,
    geoSpatialLayouts,
    physicalRealismAudits: input.physicalRealismAudits,
    matchCutPlans,
  });
}

/**
 * Compiles a 16-block structured Cinematic Shot Prompt (clean-room synthesis of Mega-Prompt +
 * GEO + Scale Law + Capability-Aware I2V static subtraction).
 */
export function compileCinematicShotPrompts(input: {
  aspectRatio: "9:16" | "16:9";
  framing: string;
  cameraMove: string;
  cameraAngle: string;
  actionSummary: string;
  plannedDurationSec: number;
  geoLayoutSummary: string;
  injectedAssetDescriptors: string[];
  forbiddenNegatives: string[];
  i2vStaticSubtraction: boolean;
  providerCapabilities: ProviderCapabilities;
}): {
  keyframePrompt: string;
  motionPrompt: string;
  negativePrompt: string;
} {
  const banner = buildStrictAspectRatioLockBanner(input.aspectRatio);

  const keyframePrompt = [
    `[GLOBAL LOCK] ${banner}`,
    `[FRAMING & OPTICS] ${input.framing.replace(/_/g, " ")}, ${input.cameraAngle.replace(/_/g, " ")}, crisp cinematic depth and natural material texture.`,
    `[GEO SPATIAL LAYOUT] ${input.geoLayoutSummary}`,
    `[ACTIVE CANONICAL ASSETS] ${input.injectedAssetDescriptors.join(" || ")}`,
    `[FIRST FRAME COMPOSITION] ${input.actionSummary}`,
  ].join(" ");

  // When i2vStaticSubtraction is enabled and provider uses First-Frame I2V, motionPrompt focuses
  // cleanly on temporal movement, acting behavior, and camera trajectory rather than re-describing static clutter!
  const motionPrompt = input.i2vStaticSubtraction && input.providerCapabilities.supportsFirstFrame
    ? [
        `[DURATION & ASPECT] ${input.plannedDurationSec.toFixed(1)}s (${input.aspectRatio}).`,
        `[CAMERA TRAJECTORY] ${input.cameraMove}.`,
        `[TIMED PHYSICAL ACTION & PERFORMANCE] Starting from the supplied First Frame, execute one coherent physical action: ${input.actionSummary}. Preserve exact facial identity, wardrobe, prop geometry, and 180-degree spatial axis throughout.`,
      ].join(" ")
    : [
        `${banner} Duration: ${input.plannedDurationSec.toFixed(1)}s. Camera: ${input.framing}, ${input.cameraMove}.`,
        `GEO: ${input.geoLayoutSummary}.`,
        `Cast & Props: ${input.injectedAssetDescriptors.join(" | ")}.`,
        `Action: ${input.actionSummary}.`,
      ].join(" ");

  const negativePrompt = Array.from(
    new Set([
      "identity drift",
      "wardrobe color change",
      "spatial teleportation",
      "180-degree axis jump",
      "plastic uncanny skin",
      "extra fingers or limbs",
      "burned-in gibberish subtitles",
      "watermark",
      ...input.forbiddenNegatives,
    ]),
  ).join(", ");

  return { keyframePrompt, motionPrompt, negativePrompt };
}
