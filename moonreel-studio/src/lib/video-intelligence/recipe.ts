/**
 * Production Recipe Extraction & Muse Feasibility Assessment (Section 6)
 *
 * Extracts a provider-neutral ProductionRecipe separating reference-specific content
 * (quarantined literals, speech snippets, filenames, URLs) from abstract, reusable
 * stylistic & technical rules, and compiles IP-sanitized VideoDna payloads.
 */
import { validateSanitizedVideoDna, type VideoDna } from "@/lib/contracts/universal-studio";
import type {
  AnalyzedShot,
  HierarchicalGenreClassification,
  MuseFeasibilityReport,
  ProductionRecipe,
  ReferenceAnalysisRecord,
} from "./schema";

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function assessMuseFeasibility(input: {
  shots: AnalyzedShot[];
  classification: HierarchicalGenreClassification;
  audioSummary: ReferenceAnalysisRecord["audioSummary"];
}): MuseFeasibilityReport {
  const { shots, classification } = input;
  const primaryFam = classification.visualProductionFamilies[0]?.slug ?? "unknown";
  const durations = shots.map((s) => s.durationSec);
  const rapidShots = durations.filter((d) => d < 2.0).length;
  const over10sShots = durations.filter((d) => d > 10.2).length;

  let score = 84;
  const nativeStrengths: string[] = [
    "Muse generates 720p clips (4–10s) with synchronized ambient/dialogue sound and strong physical lighting.",
    "MoonReel's two-step Keyframe-First pipeline (Sharp multi-character composite sheet -> Keyframe -> I2V First Frame) preserves recurring character identity.",
  ];
  const muse2ApiConstraints: string[] = [
    "muse2api HTTP POST /v1/videos accepts only 1 reference_image (First Frame) and does NOT expose Muse Web's internal --last-frame-image flag.",
    "Chaining consecutive clips via extractLastFrame beyond MAX_CHAINED_SCENES = 3 causes cumulative identity/texture drift.",
  ];
  const recommendedWorkarounds: string[] = [
    "Compile composite character/prop sheets into a dedicated Keyframe image first, then pass that Keyframe as the single I2V First Frame.",
    "Reset to a freshly generated Keyframe every 2–3 chained shots instead of chaining an entire sequence end-to-end.",
  ];
  const recommendedCompanionEngines: string[] = ["muse_cinematic"];

  if (primaryFam === "kinetic-typography" || primaryFam === "motion-graphics" || primaryFam === "screen-recording") {
    score = 52;
    muse2ApiConstraints.push(
      "Generative diffusion video models cannot render pixel-exact multi-line typography, data charts, or UI screen captures reliably.",
    );
    recommendedWorkarounds.push(
      "Render crisp typography/charts deterministically via MoonReel's Satori/Resvg overlays or Code Motion Engine (seek(t)), using Muse only for background visual plates.",
    );
    recommendedCompanionEngines.push("code_motion_graphics");
  } else if (primaryFam === "stickman") {
    score = 88;
    nativeStrengths.push(
      "Stickman narratives work both via Muse Model Engine (Mode A: atmospheric Amber Noir / Cozy Storytelling) and deterministic local Code Engine (Mode B: zero quota).",
    );
    recommendedCompanionEngines.push("stickman_model_a", "stickman_code_b");
  } else if (primaryFam === "hand-drawn" || primaryFam === "whiteboard") {
    score = 86;
    nativeStrengths.push(
      "Locking warm-white paper hex #F8F6EF in every Keyframe prompt prevents background flicker across Muse I2V clips.",
    );
    recommendedWorkarounds.push(
      "Reserve the bottom 15% of the 9:16 frame completely empty in Keyframes and burn Vietnamese/English captions post-generation via Satori.",
    );
    recommendedCompanionEngines.push("stickman_model_a");
  } else if (primaryFam === "stock-footage" || primaryFam === "live-action") {
    score = 78;
    muse2ApiConstraints.push(
      "Real-world archival events, branded products, or specific real people cannot and should not be cloned by AI generation.",
    );
    recommendedWorkarounds.push(
      "Use Muse for stylized/cinematic atmospheric dramatizations or pair with MoonReel's optional Stock Media B-roll adapter (Pexels/Pixabay).",
    );
    recommendedCompanionEngines.push("stock_media_hybrid");
  } else if (primaryFam === "hybrid-media") {
    score = 74;
    recommendedWorkarounds.push(
      "Route narrative/character shots to Muse I2V and route typography/diagram beats to deterministic Satori/Code rendering before FFmpeg assembly.",
    );
    recommendedCompanionEngines.push("code_motion_graphics", "stock_media_hybrid");
  } else if (primaryFam === "unknown") {
    score = 60;
    recommendedWorkarounds.push("Confirm target visual production family in the Genre Hierarchy editor before locking a template.");
  }

  if (rapidShots > shots.length * 0.4 && shots.length >= 3) {
    score -= 8;
    muse2ApiConstraints.push(
      `${rapidShots}/${shots.length} shots are under 2.0s; Muse's minimum generation unit is ~4–5s per clip.`,
    );
    recommendedWorkarounds.push(
      "Generate 5s Muse clips and trim to exact beat-synced sub-2s cuts during FFmpeg assembly.",
    );
  }
  if (over10sShots > 0) {
    score -= 6;
    muse2ApiConstraints.push(
      `${over10sShots} shot(s) exceed Muse's 10s clip ceiling.`,
    );
    recommendedWorkarounds.push(
      "Subdivide >10s holds into 8–10s match-cut segments or use Ambient renderLoop / tpad frame extension.",
    );
  }

  const clamped = Math.max(25, Math.min(96, Math.round(score)));
  const verdict: MuseFeasibilityReport["verdict"] =
    clamped >= 82
      ? "native_fit"
      : clamped >= 68
        ? "achievable_with_workarounds"
        : clamped >= 48
          ? "hybrid_recommended"
          : "poor_fit";

  return {
    score0to100: clamped,
    verdict,
    nativeStrengths,
    muse2ApiConstraints,
    recommendedWorkarounds,
    recommendedCompanionEngines: Array.from(new Set(recommendedCompanionEngines)),
  };
}

export function extractProductionRecipe(input: {
  title: string;
  sourceFilename: string;
  sourceUrl: string | null;
  mediaInfo: ReferenceAnalysisRecord["mediaInfo"];
  shots: AnalyzedShot[];
  audioSummary: ReferenceAnalysisRecord["audioSummary"];
  speech: ReferenceAnalysisRecord["speech"];
  classification: HierarchicalGenreClassification;
}): ProductionRecipe {
  const { sourceFilename, sourceUrl, mediaInfo, shots, audioSummary, speech, classification } = input;
  const durations = (shots.length ? shots.map((s) => s.durationSec) : [mediaInfo?.durationSec || 4]).sort(
    (a, b) => a - b,
  );
  const totalDur = Number(durations.reduce((a, b) => a + b, 0).toFixed(3)) || 4;
  const mean = durations.reduce((a, b) => a + b, 0) / durations.length;
  const variance = durations.reduce((a, b) => a + (b - mean) ** 2, 0) / durations.length;
  const cutsPerMinute = durations.length > 1 ? Number((((durations.length - 1) / totalDur) * 60).toFixed(2)) : 0;

  const mainGenre = classification.axes.mainGenre.labels[0]?.labelEn ?? "UNKNOWN";
  const aspectRatio = mediaInfo?.aspectRatio ?? "9:16";

  const meanWarmPaper = shots.reduce((a, s) => a + s.visualSemantics.warmPaperRatio, 0) / Math.max(1, shots.length);
  const meanDark = shots.reduce((a, s) => a + s.visualSemantics.darkGroundRatio, 0) / Math.max(1, shots.length);
  const dominantTemp =
    shots.filter((s) => s.visualSemantics.colorTemperature === "warm").length >= shots.length / 2
      ? "warm"
      : shots.filter((s) => s.visualSemantics.colorTemperature === "cool").length >= shots.length / 2
        ? "cool"
        : "neutral";

  const paletteSet = new Set<string>();
  for (const s of shots) {
    for (const hx of s.visualSemantics.dominantHexPalette.slice(0, 2)) {
      paletteSet.add(hx);
    }
  }
  if (meanWarmPaper >= 0.28) paletteSet.add("#F8F6EF");

  const museFeasibility = assessMuseFeasibility({ shots, classification, audioSummary });

  const categoryDistinctives: string[] = [
    `Aspect ratio ${aspectRatio} paced at ${cutsPerMinute} cuts/min (median shot ${quantile(durations, 0.5).toFixed(2)}s across ${durations.length} shot(s)).`,
    `Primary visual production family: ${classification.visualProductionFamilies.map((f) => `${f.labelEn}${f.confidence !== null ? ` (${Math.round(f.confidence * 100)}%)` : ""}`).join(", ")}.`,
    classification.isHybridStyle
      ? `Multi-layered / hybrid visual treatment (${classification.hybridSummary})`
      : `Unified single-medium visual grammar across shots.`,
  ];

  const mustRemainConsistent: string[] = [
    `Strict ${aspectRatio} aspect ratio lock across all character/environment reference sheets, keyframes, and rendered clips.`,
    meanWarmPaper >= 0.28
      ? "Maintain consistent warm-paper background (#F8F6EF) and bottom 15% caption safe zone across every shot."
      : meanDark >= 0.55
        ? "Maintain low-key dark luminance anchor and consistent rim/accent lighting contrast across cuts."
        : `Maintain ${dominantTemp} color temperature balance and consistent character/environment descriptors.`,
    `Keep shot duration cadence near ${quantile(durations, 0.25).toFixed(1)}s–${quantile(durations, 0.75).toFixed(1)}s interquartile rhythm.`,
    "Normalize final master audio to -14.0 LUFS (±1 LU) and <= -1.0 dBTP true peak.",
  ];

  const mayVaryFreely: string[] = [
    "100% original topic, narrative premise, script dialogue/voiceover, and factual examples.",
    "Channel-owned character identities, costumes, locations, and prop designs.",
    "Original soundtrack, voiceover talent, and channel typography/accent colors.",
  ];

  const camCounts: Record<string, number> = {};
  const transCounts: Record<string, number> = {};
  for (const s of shots) {
    camCounts[s.cameraMove || "static"] = (camCounts[s.cameraMove || "static"] ?? 0) + 1;
    transCounts[s.transitionIn || "cut"] = (transCounts[s.transitionIn || "cut"] ?? 0) + 1;
  }

  const cameraFramingPatterns = Object.entries(camCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([cam, cnt]) => `${cam}: ${cnt}/${shots.length || 1} shot(s) (${Math.round((cnt / Math.max(1, shots.length)) * 100)}%)`);

  const dominantTransitions = Object.entries(transCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([tr, cnt]) => `${tr} (${cnt})`);

  const meanFlow = shots.reduce((a, s) => a + s.motion.opticalFlowMean, 0) / Math.max(1, shots.length);
  const characterMovementPatterns = [
    meanFlow >= 0.6
      ? `Active articulated subject/scene motion (mean optical flow ${meanFlow.toFixed(2)} px/frame); specify clear start-to-end physical verbs per shot.`
      : meanFlow >= 0.15
        ? `Controlled anchored pose with secondary motion/parallax (mean optical flow ${meanFlow.toFixed(2)} px/frame); avoid over-prompting multi-action choreography.`
        : `Minimal / locked hold stillness (mean optical flow ${meanFlow.toFixed(2)} px/frame); emphasize composition and micro-ambient texture.`,
  ];

  // Probabilistic production technique summary (never claiming certainty about exact model/tool!)
  const techMap = new Map<string, number>();
  for (const s of shots) {
    const w = s.durationSec / totalDur;
    for (const [fam, p] of Object.entries(s.visualFamilyProbs)) {
      techMap.set(fam, (techMap.get(fam) ?? 0) + p * w);
    }
  }
  const likelyProductionTechniques = Array.from(techMap.entries())
    .sort((a, b) => b[1] - a[1])
    .filter(([, p]) => p >= 0.08)
    .slice(0, 4)
    .map(([tech, prob]) => ({
      technique: tech,
      probability: Number(Math.min(0.9, prob).toFixed(3)),
      epistemicStatus: "INFERRED" as const,
      rationale:
        "Probabilistic visual/temporal forensic estimate; exact original software, AI model, or prompt is not claimed without embedded metadata.",
    }));

  const ocrLiterals = Array.from(new Set(shots.flatMap((s) => s.ocrItems.map((o) => o.text.trim())).filter(Boolean)));
  const transcriptLiterals = (speech?.cues.map((c) => c.text.trim()) ?? []).filter(Boolean);

  return {
    recipeVersion: "2.0",
    providerNeutralSummary: `${aspectRatio} ${mainGenre} / ${classification.visualProductionFamilies[0]?.labelEn ?? "Visual"} production recipe (${durations.length} shots, median ${quantile(durations, 0.5).toFixed(1)}s, ${cutsPerMinute} cuts/min).`,
    categoryDistinctives,
    mustRemainConsistent,
    mayVaryFreely,
    shotConstructionRules: [
      `Open with a clear visual/textual hook inside the first ${Math.min(3.0, durations[0] ?? 3.0).toFixed(1)}s.`,
      `Structure sequence into ${durations.length} discrete visual beats averaging ${mean.toFixed(1)}s per shot.`,
      "Use Keyframe-First composition for recurring subjects and subtract static appearance prose in I2V motion prompts.",
    ],
    shotDurationDistribution: {
      shotCount: durations.length,
      totalDurationSec: totalDur,
      cutsPerMinute,
      minSec: Number(durations[0].toFixed(3)),
      p25Sec: Number(quantile(durations, 0.25).toFixed(3)),
      medianSec: Number(quantile(durations, 0.5).toFixed(3)),
      meanSec: Number(mean.toFixed(3)),
      p75Sec: Number(quantile(durations, 0.75).toFixed(3)),
      maxSec: Number(durations[durations.length - 1].toFixed(3)),
      stdDevSec: Number(Math.sqrt(variance).toFixed(3)),
      buckets: {
        rapidUnder2s: durations.filter((d) => d < 2).length,
        short2to4s: durations.filter((d) => d >= 2 && d < 4).length,
        medium4to7s: durations.filter((d) => d >= 4 && d <= 7).length,
        longOver7s: durations.filter((d) => d > 7).length,
      },
    },
    cameraFramingPatterns: cameraFramingPatterns.length ? cameraFramingPatterns : ["static: 100%"],
    characterMovementPatterns,
    colorAndLightingPatterns: {
      dominantPaletteRoles:
        meanWarmPaper >= 0.28
          ? ["Warm paper canvas (#F8F6EF)", "High-contrast dark ink outlines", "2–3 saturated wax-crayon accents"]
          : meanDark >= 0.55
            ? ["Deep shadow ground", "High-contrast key/rim accent", "Controlled highlight focal region"]
            : ["Balanced mid-tone environment", "Consistent subject-background value separation"],
      sampleNeutralizedHexes: Array.from(paletteSet).slice(0, 5),
      colorTemperature: dominantTemp,
      contrastProfile: meanDark >= 0.55 ? "Low-key high-contrast" : meanWarmPaper >= 0.28 ? "High-key paper-ink contrast" : "Balanced tonal contrast",
      lightingNotes: [
        `Color temperature leans ${dominantTemp}; preserve consistent light direction across consecutive shots inside the same location.`,
      ],
    },
    emotionalProgression: [
      {
        phase: "hook",
        windowPct: [0, 15],
        pacingNote: `Immediate visual/question arrest within <= ${Math.min(3.0, durations[0] ?? 3.0).toFixed(1)}s`,
        visualAudioCue: "High-contrast focal framing or headline cue on frame 0.",
      },
      {
        phase: "setup",
        windowPct: [15, 40],
        pacingNote: "Establish spatial context and core premise.",
        visualAudioCue: "Medium/wide orientation shot with clear audio bed entry.",
      },
      {
        phase: "escalation",
        windowPct: [40, 72],
        pacingNote: "Progressive beat progression through concrete visual turns.",
        visualAudioCue: "Alternating medium and detail insert shots.",
      },
      {
        phase: "climax",
        windowPct: [72, 90],
        pacingNote: "Hero payoff beat with maximum visual or narrative emphasis.",
        visualAudioCue: "Tactical pause or transient accent right before reveal.",
      },
      {
        phase: "resolution",
        windowPct: [90, 100],
        pacingNote: "Clean closing hold or loop seam.",
        visualAudioCue: "Settled framing with caption/CTA safe margin intact.",
      },
    ],
    transitionPatterns: {
      dominantTransitions,
      cutCadenceRule:
        cutsPerMinute >= 18
          ? "Hard cuts synchronized to vocal phrases or transient beat markers."
          : "Measured hard cuts with optional subtle dissolve/xfade at chapter boundaries.",
    },
    narrationAndSoundDesign: {
      voiceCoverageRatio: Number((audioSummary?.speechBandActivityRatio ?? 0).toFixed(3)),
      silenceRatio: Number((audioSummary?.silenceRatio ?? 1).toFixed(3)),
      measuredLoudnessLufs: audioSummary?.integratedLufs ?? null,
      targetLoudnessLufs: -14,
      estimatedTempoBpm: audioSummary?.estimatedTempoBpm ?? null,
      audioRoleNotes: !audioSummary?.hasAudio
        ? ["Reference track is silent; add original voiceover and/or royalty-cleared soundtrack during production."]
        : [
            `Measured vocal-band activity: ${Math.round((audioSummary.speechBandActivityRatio ?? 0) * 100)}%, silence ratio: ${Math.round((audioSummary.silenceRatio ?? 0) * 100)}%.`,
            "Duck background music/ambience under narration and master to -14 LUFS.",
          ],
    },
    likelyProductionTechniques,
    museFeasibility,
    quarantinedReferenceSpecificContent: {
      detectedOnScreenTextLiterals: ocrLiterals.slice(0, 30),
      detectedTranscriptSnippets: transcriptLiterals.slice(0, 20),
      sourceFilename,
      sourceUrl,
      quarantineNotice:
        "Quarantined reference-specific literals are displayed for forensic audit only and are automatically stripped when saving as Video DNA.",
    },
  };
}

/**
 * Compiles a ReferenceAnalysisRecord into a strict IP-sanitized VideoDna object
 * validated by MoonReel's `validateSanitizedVideoDna` firewall.
 */
export function compileSanitizedVideoDnaFromAnalysis(record: ReferenceAnalysisRecord): VideoDna {
  if (!record.recipe || !record.classification) {
    throw new Error("Analysis must be completed with classification and recipe before compiling Video DNA.");
  }
  const dist = record.recipe.shotDurationDistribution;
  const aspectRatio = record.mediaInfo?.aspectRatio === "16:9" ? "16:9" : "9:16";
  const primaryFam = record.classification.visualProductionFamilies[0]?.slug ?? "unknown";
  const mainGenreSlug = record.classification.axes.mainGenre.labels[0]?.slug ?? "general";
  const genreSlug =
    `${mainGenreSlug}-${primaryFam}`
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "universal-video-template";

  const mapFamToMethod = (fam: string) => {
    switch (fam) {
      case "live-action":
      case "stock-footage":
        return "live_action" as const;
      case "stickman":
      case "hand-drawn":
      case "whiteboard":
      case "2d-cartoon":
      case "anime":
      case "watercolor":
        return "anim_2d" as const;
      case "3d-cartoon":
        return "cg_3d" as const;
      case "motion-graphics":
      case "kinetic-typography":
      case "pixel-art":
        return "code_render" as const;
      case "screen-recording":
        return "screen_capture" as const;
      case "claymation":
      case "paper-cutout":
        return "stop_motion" as const;
      case "hybrid-media":
        return "mixed" as const;
      default:
        return "ai_video" as const;
    }
  };

  const totalShots = Math.max(1, record.shots.length);
  const hasOcr = record.shots.some((s) => s.ocrItems.length > 0);
  const warmPaper =
    record.shots.reduce((a, s) => a + s.visualSemantics.warmPaperRatio, 0) / totalShots >= 0.28;
  const meanDark =
    record.shots.reduce((a, s) => a + s.visualSemantics.darkGroundRatio, 0) / totalShots;

  const mixCounts: Partial<Record<ReturnType<typeof mapFamToMethod>, number>> = {};
  if (record.shots.length === 0) {
    mixCounts[mapFamToMethod(primaryFam)] = 1;
  } else {
    for (const s of record.shots) {
      const m = mapFamToMethod(s.topVisualFamily.replace(/_/g, "-"));
      mixCounts[m] = Number(((mixCounts[m] ?? 0) + s.durationSec / Math.max(0.1, dist.totalDurationSec)).toFixed(4));
    }
  }

  const hexHash = /^[a-f0-9]{64}$/i.test(record.sha256)
    ? record.sha256.toLowerCase()
    : record.sha256.toLowerCase().replace(/[^a-f0-9]/g, "0").padEnd(64, "0").slice(0, 64);

  const bpm = record.recipe.narrationAndSoundDesign.estimatedTempoBpm;

  const candidate: VideoDna = {
    schemaVersion: "1.0",
    sourceReferenceHash: hexHash,
    genreSlug,
    productionMethodMix: mixCounts,
    dials: {
      clock:
        (record.audioSummary?.speechBandActivityRatio ?? 0) >= 0.15
          ? "voice"
          : hasOcr
            ? "reads"
            : "music_grid",
      continuity: dist.cutsPerMinute >= 18 ? "cut_on_beat" : dist.shotCount <= 2 ? "locked_camera_loop" : "match_cut_chain",
      register: warmPaper
        ? "handmade_playful"
        : primaryFam === "kinetic-typography" || primaryFam === "motion-graphics"
          ? "kinetic"
          : primaryFam === "stock-footage"
            ? "editorial_documentary"
            : "cinematic_narrative",
      textPolicy:
        primaryFam === "kinetic-typography"
          ? "type_as_hero"
          : hasOcr
            ? "subtitles_only"
            : "no_text",
    },
    temporalPacing: {
      referenceDurationSeconds: Math.max(0.5, dist.totalDurationSec),
      cutsPerMinute: dist.cutsPerMinute,
      meanShotSeconds: Math.max(0.2, dist.meanSec),
      minShotSeconds: Math.max(0.2, dist.minSec),
      maxShotSeconds: Math.max(0.2, dist.maxSec),
      hookWindowSeconds: Math.min(15, Math.max(0.5, Math.min(3.0, dist.minSec))),
      heroPayoffRatio: 0.78,
      hasAccelerationRun: dist.stdDevSec >= 0.4,
      hasBreathHoldBeforePayoff: (record.audioSummary?.silenceRatio ?? 0) >= 0.12,
    },
    cinematography: {
      aspectRatio,
      openingFraming:
        primaryFam === "kinetic-typography" || primaryFam === "motion-graphics"
          ? "graphic_canvas"
          : "medium_portrait",
      shotSizeDistribution: {
        wide: 0.3,
        medium: 0.45,
        closeUp: 0.25,
      },
      allowedCameraMoves: record.recipe.cameraFramingPatterns
        .map((p) => p.split(":")[0].trim())
        .filter(Boolean)
        .slice(0, 4),
      bannedVisualTells: ["flickering background luminance", "inconsistent aspect ratio padding"],
      subtitleBottomSafeZoneRatio: warmPaper || aspectRatio === "9:16" ? 0.15 : 0.1,
    },
    visualSystem: {
      mediumDescriptor: `Abstract ${primaryFam} visual medium (${aspectRatio})`,
      fixedCanvasHex: warmPaper ? "#F8F6EF" : null,
      paletteRoles: {
        backgroundTone: warmPaper ? "Warm cream paper canvas (#F8F6EF)" : meanDark >= 0.55 ? "Deep shadow ground" : "Balanced neutral environment",
        primarySurface: "High-contrast subject silhouette and clean focal separation",
        singleAccentMeaning: "Primary focal emphasis and narrative turn cue",
      },
      lightingProfile: `${record.recipe.colorAndLightingPatterns.colorTemperature} temperature, ${record.recipe.colorAndLightingPatterns.contrastProfile}`,
      contrastProfile: warmPaper
        ? "high_key"
        : meanDark >= 0.55
          ? "low_key"
          : primaryFam === "motion-graphics" || primaryFam === "kinetic-typography"
            ? "flat_graphic"
            : "balanced_natural",
    },
    audioProfile: {
      speechDutyCycle: Math.min(1, Math.max(0, record.recipe.narrationAndSoundDesign.voiceCoverageRatio)),
      targetWordsPerMinute: (record.audioSummary?.speechBandActivityRatio ?? 0) >= 0.15 ? 145 : 0,
      bgmBpmRange: bpm ? [Math.max(40, Math.round(bpm - 10)), Math.round(bpm + 10)] : null,
      targetIntegratedLufs: -14,
      maxTruePeakDbtp: -1,
      bgmDuckUnderVoiceLinear: 0.25,
    },
    narrativeTopology: [
      {
        beatOrder: 1,
        abstractRole: "golden_hook",
        durationShare: 0.2,
        framingRole: "High-contrast opening focal frame",
        pacingNote: "Immediate arrest within <= 3.0s",
      },
      {
        beatOrder: 2,
        abstractRole: "escalation_beat",
        durationShare: 0.5,
        framingRole: "Alternating medium and detail progression",
        pacingNote: "Maintain interquartile shot rhythm",
      },
      {
        beatOrder: 3,
        abstractRole: "hero_payoff",
        durationShare: 0.3,
        framingRole: "Climax reveal and clean closing hold",
        pacingNote: "Settle with caption safe zone clear",
      },
    ],
    ipSanitizationAttestation: {
      strippedCharacterNames: true,
      strippedVerbatimDialogue: true,
      strippedBrandIdentifiers: true,
      noSourceMediaFramesRetainedInTemplate: true,
    },
  };

  return validateSanitizedVideoDna(candidate);
}
