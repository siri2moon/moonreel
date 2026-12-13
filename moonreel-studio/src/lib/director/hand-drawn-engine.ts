/**
 * HAND-DRAWN STYLE ENGINE
 * Extracted & generalized from `kaomei/hand-drawn-video-prompts` (MIT):
 *   1. Semantic shot segmentation (argument turns, causal pivots, examples & conclusions, 4–6s target)
 *   2. Visual metaphor generation (7 semantic relation categories -> physical spatial layouts)
 *   3. Consistent hand-drawn Q-doodle wax-crayon design language (#F8F6EF paper + 3-color palette)
 *   4. Strictly separate Image Prompt and Motion (I2V / First+Last) Prompt
 *   5. Integrated on-paper keyword visualization + automatic text-free safe fallback & Entity Accuracy Notes
 *   6. Caption-safe compositions across Vietnamese, English & multilingual scripts and 9:16, 16:9 & 1:1!
 */
import type { ProviderCapabilities } from "@/lib/contracts/universal-studio";
import { handDrawnShotSpecSchema, type HandDrawnShotSpec } from "./schema";

const SEMANTIC_TURN_PATTERNS: Array<{
  type: HandDrawnShotSpec["semanticTurnType"];
  regex: RegExp;
}> = [
  {
    type: "argument_turn",
    regex: /\b(nhưng|tuy nhiên|ngược lại|thực ra|trái lại|however|but|yet|on the other hand|actually|然而|但是|其实)\b/i,
  },
  {
    type: "causal_change",
    regex: /\b(vì vậy|do đó|kết quả là|khiến cho|dẫn đến|because|therefore|as a result|causes|leads to|因此|所以|导致)\b/i,
  },
  {
    type: "concrete_example",
    regex: /\b(ví dụ|chẳng hạn|hãy tưởng tượng|như khi|for example|for instance|imagine|such as|例如|比如|想象)\b/i,
  },
  {
    type: "conclusion_payoff",
    regex: /\b(tóm lại|cuối cùng|bí quyết là|chìa khóa là|in short|finally|ultimately|the key is|总之|最终|关键)\b/i,
  },
];

const METAPHOR_LEXICON: Array<{
  category: HandDrawnShotSpec["visualMetaphor"]["relationCategory"];
  match: RegExp;
  metaphorEn: string;
  spatialLayoutEn: string;
}> = [
  {
    category: "competition",
    match: /\b(đua|cạnh tranh|vượt|thắng|thua|race|compete|outpace|beat|rival|竞争|赛跑|超越)\b/i,
    metaphorEn: "Two restrained Q-version figures in a tug-of-war rope duel beside a clear finish flag",
    spatialLayoutEn: "Left: straining challenger pulling cobalt rope; Center: taut rope tension marker; Right: calm leader anchored by sunflower-yellow milestone flag",
  },
  {
    category: "cost_drain",
    match: /\b(chi phí|tốn|mất|rò rỉ|tiền|phí|lạm phát|cost|drain|burn|waste|fee|price|debt|成本|消耗|漏水)\b/i,
    metaphorEn: "Oversized wax-crayon water bucket leaking tomato-red droplets under a heavy iron weight",
    spatialLayoutEn: "Center-left:cobalt bucket with visible crayon crack; Lower-center (above caption band): catching saucer; Right: Q-version figure inspecting meter",
  },
  {
    category: "verification",
    match: /\b(kiểm tra|bằng chứng|sự thật|báo cáo|đo|verify|audit|proof|data|check|fact|report|验证|财报|检查)\b/i,
    metaphorEn: "Q-version analyst holding an oversized hand-drawn magnifying glass revealing internal gears on a sheet",
    spatialLayoutEn: "Left: Q-version character tilting magnifying glass; Center-right: enlarged sunflower-yellow gear mechanism inside lens circle",
  },
  {
    category: "choice_decision",
    match: /\b(chọn|quyết định|ngã rẽ|hay là|lựa chọn|choose|choice|decide|path|option|switch|选择|岔路|决定)\b/i,
    metaphorEn: "Hand-drawn balance scale and two contrasting wooden doors at a clean paper fork",
    spatialLayoutEn: "Left: tomato-red crooked door; Center: Q-version protagonist pausing at fork arrow; Right: cobalt-blue open door with warm star mark",
  },
  {
    category: "risk_pressure",
    match: /\b(rủi ro|áp lực|nguy hiểm|sụp đổ|cảnh báo|risk|danger|pressure|crash|warning|stress|风险|压力|裂缝)\b/i,
    metaphorEn: "Tilting stack of hand-drawn wooden blocks with a tomato-red crack and ticking sand timer",
    spatialLayoutEn: "Center: three wobbling crayon blocks; Upper-right: compact sand timer; Left: Q-version figure bracing with both palms",
  },
  {
    category: "growth_compounding",
    match: /\b(tăng trưởng|lãi kép|tích lũy|nhân lên|phát triển|grow|compound|scale|invest|habit|seed|增长|复利|积累)\b/i,
    metaphorEn: "Small sunflower-yellow sprout growing through three progressive stepped pots into a sturdy fruit tree",
    spatialLayoutEn: "Left-to-right progression: tiny seed pot -> medium watering can action -> flourishing cobalt-and-yellow tree on right",
  },
];

const STOPWORDS = new Set([
  "những", "trong", "không", "được", "chúng", "nhưng", "vì", "vậy", "rằng", "của", "và", "là", "có", "một", "các",
  "the", "and", "that", "this", "with", "from", "have", "will", "your", "into", "when", "what", "about", "for",
]);

function estimateSpeechSeconds(text: string, wpm = 145): number {
  const cjkChars = (text.match(/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/g) ?? []).length;
  const words = text
    .replace(/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const effectiveWords = words + cjkChars * 0.45;
  return Math.max(3.5, Math.min(8.5, Number(((effectiveWords / Math.max(90, wpm)) * 60).toFixed(1))));
}

/**
 * Splits a script in Vietnamese, English, Chinese or any configured language into
 * 4–6 second semantic shots aligned on argument turns, causal shifts, examples & conclusions.
 */
export function segmentScriptIntoSemanticUnits(
  scriptText: string,
  targetShotSec = 5,
  wpm = 145,
  options?: { preserveExactLines?: boolean },
): Array<{ narration: string; durationSec: number; turnType: HandDrawnShotSpec["semanticTurnType"] }> {
  const explicitLines = scriptText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (options?.preserveExactLines && explicitLines.length >= 1) {
    return explicitLines.map((narration, idx) => {
      let turnType: HandDrawnShotSpec["semanticTurnType"] =
        idx === 0
          ? "hook_paradox"
          : idx === explicitLines.length - 1 && explicitLines.length > 1
            ? "conclusion_payoff"
            : "causal_change";
      for (const pat of SEMANTIC_TURN_PATTERNS) {
        if (pat.regex.test(narration)) {
          turnType = pat.type;
          break;
        }
      }
      return {
        narration,
        durationSec: estimateSpeechSeconds(narration, wpm),
        turnType,
      };
    });
  }

  const rawSentences = (
    explicitLines.length >= 2
      ? explicitLines
      : scriptText.split(/(?<=[.!?。！？])\s+/)
  )
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawSentences.length === 0) {
    return [
      {
        narration: scriptText.trim() || "Visual concept",
        durationSec: targetShotSec,
        turnType: "hook_paradox",
      },
    ];
  }

  // Further split long sentences at semantic turn conjunctions rather than commas alone
  const clauses: string[] = [];
  for (const sent of rawSentences) {
    if (estimateSpeechSeconds(sent, wpm) > 7.2) {
      const sub = sent
        .split(/;\s+|,\s+(?=nhưng|tuy nhiên|vì vậy|ví dụ|however|but|therefore|for example|然而|但是|因此)/i)
        .map((c) => c.trim())
        .filter(Boolean);
      clauses.push(...sub);
    } else {
      clauses.push(sent);
    }
  }

  // Merge ultra-short adjacent fragments (<2.6s) unless a semantic pivot separates them
  const merged: string[] = [];
  for (const c of clauses) {
    if (
      merged.length > 0 &&
      estimateSpeechSeconds(merged[merged.length - 1], wpm) < 2.8 &&
      !SEMANTIC_TURN_PATTERNS.some((p) => p.regex.test(c))
    ) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${c}`.trim();
    } else {
      merged.push(c);
    }
  }

  return merged.map((narration, idx) => {
    let turnType: HandDrawnShotSpec["semanticTurnType"] =
      idx === 0
        ? "hook_paradox"
        : idx === merged.length - 1 && merged.length > 1
          ? "conclusion_payoff"
          : "causal_change";
    for (const pat of SEMANTIC_TURN_PATTERNS) {
      if (pat.regex.test(narration)) {
        turnType = pat.type;
        break;
      }
    }
    return {
      narration,
      durationSec: estimateSpeechSeconds(narration, wpm),
      turnType,
    };
  });
}

function pickMultilingualKeyword(narration: string): {
  keywordText: string;
  requiresDeterministicFallback: boolean;
  entityNote: string;
} {
  const hasExactNumbersOrCurrency = /(\d{2,}|[%$€£¥₫]|19\d\d|20\d\d)/.test(narration);
  const hasBrandOrFlagCue = /\b(quốc kỳ|cờ|logo|công ty|tập đoàn|flag|company|corporation|brand|国旗|公司|标志)\b/i.test(
    narration,
  );

  // Extract CJK short phrase or 2-3 salient Latin/Vietnamese words
  const cjkMatch = narration.match(/[\u4E00-\u9FFF]{2,6}/);
  let keywordText = "";
  if (cjkMatch) {
    keywordText = cjkMatch[0];
  } else {
    const cleanWords = narration
      .replace(/[.,!?;:"'()[\]{}]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w.toLowerCase()) && !/^\d+$/.test(w));
    keywordText = cleanWords.slice(0, 3).join(" ").slice(0, 24) || "KEY IDEA";
  }

  const notes: string[] = [];
  if (hasExactNumbersOrCurrency) {
    notes.push(
      "Exact numbers/dates/amounts detected: render exact figures via deterministic Satori/code caption layer and prefer textFreeSafeImagePrompt if diffusion spelling drifts.",
    );
  }
  if (hasBrandOrFlagCue) {
    notes.push(
      "Entity accuracy boundary: use official reference asset overlay for exact flags/logos and non-photorealistic Q-version caricature cues for public figures.",
    );
  }
  if (notes.length === 0) {
    notes.push("Standard Q-doodle entity scope: short hand-drawn paper keyword safe in upper margin; zero bottom-zone overlap.");
  }

  return {
    keywordText,
    requiresDeterministicFallback: hasExactNumbersOrCurrency || hasBrandOrFlagCue,
    entityNote: notes.join(" "),
  };
}

/**
 * Generates complete generalized Hand-Drawn Q-Doodle Shot Specifications across any language
 * and aspect ratio (`9:16`, `16:9`, `1:1`), adapting motion prompts to actual provider capabilities!
 */
export function buildHandDrawnDirectorPlan(input: {
  scriptText: string;
  language?: string;
  aspectRatio?: "9:16" | "16:9" | "1:1";
  fixedCanvasHex?: string;
  wpm?: number;
  includeOnPaperKeywords?: boolean;
  providerCapabilities?: Pick<ProviderCapabilities, "providerId" | "supportsFirstFrame" | "supportsLastFrame">;
  preserveExactLines?: boolean;
}): HandDrawnShotSpec[] {
  const language = input.language ?? "vi";
  const aspectRatio = input.aspectRatio ?? "9:16";
  const canvasHex = input.fixedCanvasHex ?? "#F8F6EF";
  const includeKeywords = input.includeOnPaperKeywords !== false;
  const units = segmentScriptIntoSemanticUnits(input.scriptText, 5, input.wpm ?? 145, { preserveExactLines: input.preserveExactLines });

  const orientationDescriptor =
    aspectRatio === "9:16"
      ? "vertical 9:16 portrait composition"
      : aspectRatio === "16:9"
        ? "horizontal 16:9 widescreen composition"
        : "square 1:1 balanced composition";

  const bottomSafeRatio = aspectRatio === "9:16" ? 0.16 : 0.14;
  const supportsFlf2v = Boolean(input.providerCapabilities?.supportsLastFrame);

  return units.map((u, idx) => {
    const matchedMetaphor =
      METAPHOR_LEXICON.find((m) => m.match.test(u.narration)) ?? {
        category: "transformation" as const,
        metaphorEn:
          "Restrained Q-version presenter connecting two contrasting wax-crayon diagram objects with a bold hand-drawn arrow",
        spatialLayoutEn:
          "Left: initial object state in cobalt blue; Center: bold hand-drawn curved arrow; Right: resolved sunflower-yellow outcome beside Q-version actor",
      };

    const kw = pickMultilingualKeyword(u.narration);
    const placementZone: HandDrawnShotSpec["onPaperKeyword"]["placementZone"] = !includeKeywords
      ? "none"
      : idx % 2 === 0
        ? "upper_left"
        : "upper_right";

    const styleCore = [
      `modern Q-version hand-drawn wax-crayon illustration, ${orientationDescriptor},`,
      `flat uniform warm-white canvas background with exact base color ${canvasHex} and only extremely subtle low-contrast paper grain,`,
      `thick imperfect black hand-drawn marker outlines, bold flat wax-crayon fills in sunflower yellow, saturated cobalt blue, and vivid tomato red with a tiny muted-green accent,`,
      `natural restrained Q-version character proportions (no giant head, no bulging eyes, no photorealism, no 3D),`,
      `2 to 4 readable visual groups occupying 65% of frame width with generous upper breathing room and bottom ${Math.round(bottomSafeRatio * 100)}% reserved completely clear for captions.`,
    ].join(" ");

    const sceneAction = `Visual metaphor: ${matchedMetaphor.metaphorEn}. Spatial staging: ${matchedMetaphor.spatialLayoutEn}.`;
    const negTail =
      "No black or beige background, no vignette, no gradients, no sticky notes, no rounded text cards, no stickers, no cyber HUD, no logos, no watermark.";

    const keywordClause =
      placementZone !== "none"
        ? `Show the short hand-drawn keyword "${kw.keywordText}" (${language}) directly on the ${canvasHex} paper near the ${placementZone.replace("_", "-")} margin (under 10% frame height, never inside a box, card, or sticky note, and never in the bottom subtitle safe area).`
        : "Leave clean paper margins with zero in-artwork text, labels, or containers.";

    const textFreeSafeImagePrompt = `${styleCore} ${sceneAction} Leave clean open paper margins with strictly zero text, lettering, sticky notes, or label boxes. ${negTail}`;
    const imagePrompt = `${styleCore} ${sceneAction} ${keywordClause} ${negTail}`;

    const motionPrompt = supportsFlf2v
      ? [
          `Start from a completely blank ${canvasHex} warm-white paper First Frame and settle onto the exact supplied finished illustration Last Frame over ${u.durationSec.toFixed(1)}s.`,
          `Use a locked flat frontal camera and tactile 12 fps paper-cutout stop-motion: primary wax-crayon prop slides in first, Q-version character pops in with a crisp settling bounce, relational action completes (${matchedMetaphor.metaphorEn}), and hold the finished illustration steady for the final 0.8s.`,
          placementZone !== "none"
            ? `Keep the on-paper keyword "${kw.keywordText}" fixed, legible, and completely unmorphed.`
            : "Do not introduce any text or labels.",
          "No camera drift, zoom, parallax, liquid morphing, lip-sync, or extra characters.",
        ].join(" ")
      : [
          `Animate the supplied completed ${orientationDescriptor} illustration in place for ${u.durationSec.toFixed(1)}s on its locked ${canvasHex} warm-white paper background using tactile 12 fps paper-cutout micro-motion.`,
          `Keep a strictly locked frontal camera: perform one restrained hinge-like hand gesture and subtle prop bounce demonstrating (${matchedMetaphor.metaphorEn}) while preserving every drawn contour.`,
          placementZone !== "none"
            ? `Keep the hand-drawn keyword "${kw.keywordText}" completely stationary and crisp.`
            : "Add zero text or stickers.",
          "End on the unchanged composition and hold still for the final 0.8s; no camera pan/zoom, no liquid morphing, no lip-sync.",
        ].join(" ");

    return handDrawnShotSpecSchema.parse({
      shotNumber: idx + 1,
      sourceNarration: u.narration,
      language,
      aspectRatio,
      suggestedDurationSec: u.durationSec,
      semanticTurnType: u.turnType,
      visualMetaphor: {
        relationCategory: matchedMetaphor.category,
        metaphorSummary: matchedMetaphor.metaphorEn,
        spatialLayout: matchedMetaphor.spatialLayoutEn,
      },
      onPaperKeyword: {
        keywordText: placementZone === "none" ? "" : kw.keywordText,
        placementZone,
        maxFrameHeightRatio: 0.1,
        requiresDeterministicLayerFallback: kw.requiresDeterministicFallback,
      },
      captionSafeZone: {
        bottomReservedRatio: bottomSafeRatio,
        verifiedArtworkClear: true,
      },
      imagePrompt,
      textFreeSafeImagePrompt,
      motionPrompt,
      entityAccuracyNote: kw.entityNote,
    });
  });
}
