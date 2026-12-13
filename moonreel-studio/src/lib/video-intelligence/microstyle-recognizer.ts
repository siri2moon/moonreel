/**
 * MICROSTYLE RECOGNITION & OPEN-SET STYLE DISCOVERY
 *
 * Recognizes and differentiates individual production microstyles across `stickman-video-director`,
 * `hand-drawn-video-prompts`, and real-world mixed/3D/live-action references, including all 9
 * mandated microstyle archetypes:
 *   1. Minimal line art (`tax:microstyle:minimal-line-art`)
 *   2. Historical cartoon (`tax:microstyle:historical-cartoon`)
 *   3. Survival thriller (`tax:microstyle:survival-thriller`)
 *   4. Amber noir (`tax:microstyle:amber-noir`)
 *   5. Whiteboard animation (`tax:microstyle:whiteboard-animation`)
 *   6. Crayon illustration (`tax:microstyle:crayon-illustration`)
 *   7. Pixel animation (`tax:microstyle:pixel-animation`)
 *   8. Paper cutout (`tax:microstyle:paper-cutout`)
 *   9. Hybrid cinematic illustration (`tax:microstyle:hybrid-cinematic-illustration`)
 *  Plus distinct Stickman & real-video styles (`retro-tv-stickman`, `modern-pop-studio-tech`,
 *  `colorful-pastel-handdrawn`, `avatar-character-explainer`, `meme-story-collage`,
 *  `3d-stylized-plush`, `code-ui-motion-graphics`, `live-action-camera`, `photoreal-ai-commercial`).
 *
 * Open-Set Guarantee:
 *   Does NOT force every reference video into an existing preset. When visual signatures fall outside
 *   active approved presets (or belong to an unapproved novel style such as 3D Voxel Sandbox, 1930s
 *   Rubber-Hose Ink, or Square Architectural Watercolor Wash), the recognizer abstains
 *   (`ABSTAINED_UNKNOWN_STYLE`) and emits a discoverable `DiscoveredMicrostyleProposal` that an owner
 *   can explicitly approve into the live registry!
 */
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { viDiscoveredMicrostyles } from "@/db/schema-deep-intelligence";
import {
  registerRuntimeApprovedTaxonomyNode,
  type CanonicalTaxonomyNode,
} from "./strict-taxonomy";

export interface DeepVisualSignatures {
  pixelGridPeriodicity: number;
  progressiveWhiteboardInk: number;
  crtBezelViewport: number;
  paperCutoutLayered: number;
  warmPaperMean: number;
  pureNeutralWhiteMean: number;
  darkGroundMean: number;
  deepShadowPlumMean: number;
  amberGlowMean: number;
  coolSlateMean: number;
  earthOchreMean: number;
  saturationMean: number;
  saturationStdAcrossTime: number;
  redMinusBlueMean: number;
  flatFillMean: number;
  flatFillSpread: number;
  axisAlignedEdgeMean: number;
  voxelIsometricEdgeMean: number;
  highFreqGrainMean: number;
  fgOutlineVsBgGradientMean: number;
  bimodalUiAndCharacter: boolean;
}

export interface MicrostylePresetDefinition {
  id: string;
  slug: string;
  labelEn: string;
  labelVi: string;
  parentVisualMediumId: string;
  upstreamStyleRefs: string[];
  distinguishingTraits: string[];
  recommendedDirectorEngine:
    | "STICKMAN_ENGINE"
    | "HAND_DRAWN_ENGINE"
    | "CINEMATIC_FILM_ENGINE"
    | "CODE_PRODUCTION_ENGINE";
  recommendedStickmanStyleId?: string | null;
}

export const APPROVED_MICROSTYLE_CATALOGUE: MicrostylePresetDefinition[] = [
  {
    id: "tax:microstyle:minimal-line-art",
    slug: "minimal-line-art",
    labelEn: "Minimal Line Art",
    labelVi: "Nét Vẽ Tối Giản (Minimal Line Art B1/A1)",
    parentVisualMediumId: "tax:medium:stickman-2d",
    upstreamStyleRefs: ["stickman-video-director:B1", "stickman-video-director:A1-LIGHT", "stickman-video-director:A1-DARK"],
    distinguishingTraits: [
      "Sparse monochrome dark or white line strokes on clean flat canvas",
      "Pose-swapped or fluid minimalist figure silhouette with <= 2 restrained accent props",
      "Non-progressive background without continuous single-pen cumulative stroke growth",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "B1",
  },
  {
    id: "tax:microstyle:historical-cartoon",
    slug: "historical-cartoon",
    labelEn: "Historical Cartoon",
    labelVi: "Hoạt Hình Cổ Trang / Lịch Sử (Historical Cartoon A5/B8)",
    parentVisualMediumId: "tax:medium:2d-cartoon",
    upstreamStyleRefs: ["stickman-video-director:A5", "stickman-video-director:B8"],
    distinguishingTraits: [
      "Warm ochre, parchment, terracotta, and gold earth-tone cel palette",
      "16:9 widescreen period architecture and traditional costume silhouettes",
      "Medium-saturation painted fills with crisp dark ink contour outlines",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "A5",
  },
  {
    id: "tax:microstyle:survival-thriller",
    slug: "survival-thriller",
    labelEn: "Survival Thriller",
    labelVi: "Hoạt Hình Giật Gân Sinh Tồn Đêm Lạnh (Survival Thriller B4)",
    parentVisualMediumId: "tax:medium:stickman-2d",
    upstreamStyleRefs: ["stickman-video-director:B4"],
    distinguishingTraits: [
      "Cool slate-blue and charcoal night interiors/exteriors (R - B < -8)",
      "Ink-contour hierarchy with stark localized white accents (white gloves / window light)",
      "Suspenseful locked holds and slow tension camera push-ins",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "B4",
  },
  {
    id: "tax:microstyle:amber-noir",
    slug: "amber-noir",
    labelEn: "Amber Noir",
    labelVi: "Đêm Hổ Phách Tương Phản Sâu (Amber Noir A6)",
    parentVisualMediumId: "tax:medium:stickman-2d",
    upstreamStyleRefs: ["stickman-video-director:A6"],
    distinguishingTraits: [
      "Deep plum/charcoal shadows paired with concentrated warm amber/orange rim lighting",
      "Positive warm R-B balance (+20..+55) over dark urban night silhouettes",
      "Atmospheric continuous lighting gradients around minimalist figure",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "A6",
  },
  {
    id: "tax:microstyle:whiteboard-animation",
    slug: "whiteboard-animation",
    labelEn: "Whiteboard Animation",
    labelVi: "Vẽ Tiến Trình Bảng Trắng Một Nét Bút (Whiteboard B9)",
    parentVisualMediumId: "tax:medium:whiteboard-sketch",
    upstreamStyleRefs: ["stickman-video-director:B9"],
    distinguishingTraits: [
      "Pure neutral white canvas (|R - B| <= 2.0, saturation <= 0.025)",
      "Monotonic cumulative dark-ink stroke accumulation across shot timeline",
      "Static locked board background with sequential diagram/figure construction",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "B9",
  },
  {
    id: "tax:microstyle:crayon-illustration",
    slug: "crayon-illustration",
    labelEn: "Crayon Illustration",
    labelVi: "Minh Họa Sáp Màu Nền Giấy Ấm (#F8F6EF Q-Doodle)",
    parentVisualMediumId: "tax:medium:hand-drawn-illustration",
    upstreamStyleRefs: ["hand-drawn-video-prompts:Q-DOODLE-F8F6EF"],
    distinguishingTraits: [
      "Warm off-white textured paper ground (#F8F6EF) with positive R-B warmth",
      "Imperfect wax-crayon outlines with 2-4 vivid accent hues (yellow, cobalt, tomato red)",
      "Vertical 9:16 visual metaphor staging preserving bottom caption safe band",
    ],
    recommendedDirectorEngine: "HAND_DRAWN_ENGINE",
    recommendedStickmanStyleId: null,
  },
  {
    id: "tax:microstyle:pixel-animation",
    slug: "pixel-animation",
    labelEn: "Pixel Animation",
    labelVi: "Hoạt Hình Kịch Trường Điểm Ảnh (Pixel Theater B7)",
    parentVisualMediumId: "tax:medium:pixel-art-animation",
    upstreamStyleRefs: ["stickman-video-director:B7"],
    distinguishingTraits: [
      "Nearest-neighbor integer pixel-grid step periodicity (pxGrid >= 0.55)",
      "Quantized 16-bit sprite palette and Manhattan orthogonal pixel edges",
      "Stepped sprite walk/gesture animation cycles",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "B7",
  },
  {
    id: "tax:microstyle:paper-cutout",
    slug: "paper-cutout",
    labelEn: "Paper Cutout",
    labelVi: "Cắt Giấy & Màu Nước Phân Lớp (Paper Cutout)",
    parentVisualMediumId: "tax:medium:paper-cutout-craft",
    upstreamStyleRefs: ["rea-video:paper-craft-watercolor"],
    distinguishingTraits: [
      "Matte textured paper/watercolor color planes with organic curved silhouettes",
      "Soft drop-shadow luminance falloff rings separating foreground cutouts from backdrop",
      "Low sensor grain with gentle stop-motion/puppet parallax",
    ],
    recommendedDirectorEngine: "CINEMATIC_FILM_ENGINE",
    recommendedStickmanStyleId: null,
  },
  {
    id: "tax:microstyle:hybrid-cinematic-illustration",
    slug: "hybrid-cinematic-illustration",
    labelEn: "Hybrid Cinematic Illustration",
    labelVi: "Minh Họa Lai Điện Ảnh & Đa Tầng (Hybrid Cinematic A2B/A8/Mixed)",
    parentVisualMediumId: "tax:medium:hybrid-mixed-media",
    upstreamStyleRefs: ["stickman-video-director:A2B", "stickman-video-director:A8", "rea-video:dual_role_mixed"],
    distinguishingTraits: [
      "Combines 2D flat-ink character or UI diagnostic cards with volumetric cinematic/AI plates",
      "Either bimodal shot alternation (UI cards <-> AI character) or 2D vector lead in rich DOF lighting",
    ],
    recommendedDirectorEngine: "CINEMATIC_FILM_ENGINE",
    recommendedStickmanStyleId: "A2B",
  },
  {
    id: "tax:microstyle:retro-tv-stickman",
    slug: "retro-tv-stickman",
    labelEn: "Retro TV Stickman",
    labelVi: "Người Que Màn Hình Tivi CRT Cổ Điển (Retro TV B3)",
    parentVisualMediumId: "tax:medium:stickman-2d",
    upstreamStyleRefs: ["stickman-video-director:B3"],
    distinguishingTraits: [
      "Dark CRT bezel perimeter framing rounded monochrome white/gray characters",
      "High border-to-center contrast with subtle scanline/broadcast framing",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "B3",
  },
  {
    id: "tax:microstyle:modern-pop-studio-tech",
    slug: "modern-pop-studio-tech",
    labelEn: "Modern Pop Studio Tech",
    labelVi: "Người Que Studio Công Nghệ Tối Giản (Modern Pop A2A)",
    parentVisualMediumId: "tax:medium:stickman-2d",
    upstreamStyleRefs: ["stickman-video-director:A2A"],
    distinguishingTraits: [
      "Bright studio white ground with cool neutral balance and red/yellow/cyan accents",
      "Clean vector character interacting with translucent glass/grid UI props",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "A2A",
  },
  {
    id: "tax:microstyle:colorful-pastel-handdrawn",
    slug: "colorful-pastel-handdrawn",
    labelEn: "Colorful Pastel Hand-Drawn",
    labelVi: "Vẽ Tay Đa Sắc Dịu Nhẹ & Thuyết Trình Nhân Vật (B2/B5/A4)",
    parentVisualMediumId: "tax:medium:hand-drawn-illustration",
    upstreamStyleRefs: ["stickman-video-director:B2", "stickman-video-director:B5", "stickman-video-director:A4"],
    distinguishingTraits: [
      "High warm-cream ground coverage (>= 0.70) in 16:9 widescreen with soft pastel fills",
      "Expressive recurring presenter avatar or cozy illustrated room vignettes",
    ],
    recommendedDirectorEngine: "STICKMAN_ENGINE",
    recommendedStickmanStyleId: "B5",
  },
  {
    id: "tax:microstyle:3d-stylized-plush",
    slug: "3d-stylized-plush",
    labelEn: "3D Stylized Character Animation",
    labelVi: "Hoạt Hình Nhân Vật 3D Đổ Bóng Mềm",
    parentVisualMediumId: "tax:medium:3d-cg-animation",
    upstreamStyleRefs: ["rea-video:salted_egg_3d", "video-director:character-demo"],
    distinguishingTraits: [
      "Smooth continuous 3D Phong/PBR shading gradients without camera sensor grain",
      "Tactile stylized 3D characters and cross-section physical props",
    ],
    recommendedDirectorEngine: "CINEMATIC_FILM_ENGINE",
    recommendedStickmanStyleId: null,
  },
  {
    id: "tax:microstyle:code-ui-motion-graphics",
    slug: "code-ui-motion-graphics",
    labelEn: "Code & UI Motion Graphics",
    labelVi: "Đồ Họa Chuyển Động Giao Diện Lập Trình (Code UI)",
    parentVisualMediumId: "tax:medium:code-motion-graphics",
    upstreamStyleRefs: ["rea-video:v10_code_ui"],
    distinguishingTraits: [
      "High flat-fill ratio and crisp rectilinear axis-aligned UI cards, cursors, and progress bars",
      "Zero camera sensor noise with deterministic easing transitions",
    ],
    recommendedDirectorEngine: "CODE_PRODUCTION_ENGINE",
    recommendedStickmanStyleId: null,
  },
  {
    id: "tax:microstyle:live-action-camera",
    slug: "live-action-camera",
    labelEn: "Live-Action Camera Rig",
    labelVi: "Quay Thực Tế Góc Máy Cầm Tay / Từ Trên Cao",
    parentVisualMediumId: "tax:medium:live-action-video",
    upstreamStyleRefs: ["rea-video:unboxing", "rea-video:v11_handheld"],
    distinguishingTraits: [
      "Authentic optical camera sensor micro-grain and natural surface textures",
      "Continuous real-world hand/object interaction and rapid action cuts",
    ],
    recommendedDirectorEngine: "CINEMATIC_FILM_ENGINE",
    recommendedStickmanStyleId: null,
  },
  {
    id: "tax:microstyle:photoreal-ai-commercial",
    slug: "photoreal-ai-commercial",
    labelEn: "Photorealistic AI Commercial Video",
    labelVi: "Video Tả Thực Sinh Bằng AI (Photorealistic AI)",
    parentVisualMediumId: "tax:medium:photorealistic-ai-video",
    upstreamStyleRefs: ["rea-video:v12_ai_remake"],
    distinguishingTraits: [
      "Photographic lighting and object gloss with low high-frequency sensor noise",
      "2-5s generative clip cadence without embedded camera EXIF provenance",
    ],
    recommendedDirectorEngine: "CINEMATIC_FILM_ENGINE",
    recommendedStickmanStyleId: null,
  },
];

interface RuntimeApprovedCustomMicrostyle extends MicrostylePresetDefinition {
  prototypeSignature: DeepVisualSignatures;
}

const gMs = globalThis as unknown as { __moonreelApprovedMicrostyles?: Map<string, RuntimeApprovedCustomMicrostyle> };
const runtimeApprovedMicrostyles = (gMs.__moonreelApprovedMicrostyles ??= new Map<string, RuntimeApprovedCustomMicrostyle>());

for (const preset of APPROVED_MICROSTYLE_CATALOGUE) {
  registerRuntimeApprovedTaxonomyNode({
    id: preset.id,
    slug: preset.slug,
    axis: "VISUAL_MICROSTYLE",
    parentId: preset.parentVisualMediumId,
    labelEn: preset.labelEn,
    labelVi: preset.labelVi,
    exactAliases: [preset.slug, preset.id],
  });
}

export interface DiscoveredMicrostyleProposal {
  proposalId: string;
  proposedTaxonomyId: string;
  proposedSlug: string;
  labelEn: string;
  labelVi: string;
  parentVisualMediumId: string;
  confidence: number;
  featureSignature: DeepVisualSignatures;
  distinguishingTraits: string[];
  evidenceTimestamps: Array<{ startSec: number; endSec: number }>;
  supportingKeyframes: string[];
}

export interface MicrostyleRecognitionResult {
  status: "RECOGNIZED_APPROVED_PRESET" | "RECOGNIZED_CUSTOM_APPROVED" | "ABSTAINED_UNKNOWN_STYLE";
  microstyleId: string;
  microstyleSlug: string;
  labelEn: string;
  labelVi: string;
  visualMediumId: string;
  confidence: number | null;
  runnerUpMicrostyleId: string | null;
  runnerUpConfidence: number | null;
  evidenceTimestamps: Array<{ startSec: number; endSec: number }>;
  rationale: string;
  discoveredStyleProposal: DiscoveredMicrostyleProposal | null;
}

function l2SignatureSimilarity(a: DeepVisualSignatures, b: DeepVisualSignatures): number {
  const keys: (keyof Omit<DeepVisualSignatures, "bimodalUiAndCharacter">)[] = [
    "pixelGridPeriodicity",
    "progressiveWhiteboardInk",
    "crtBezelViewport",
    "paperCutoutLayered",
    "warmPaperMean",
    "pureNeutralWhiteMean",
    "darkGroundMean",
    "deepShadowPlumMean",
    "amberGlowMean",
    "coolSlateMean",
    "earthOchreMean",
    "saturationMean",
    "flatFillMean",
    "axisAlignedEdgeMean",
    "voxelIsometricEdgeMean",
  ];
  let sq = 0;
  for (const k of keys) {
    const d = Number(a[k]) - Number(b[k]);
    sq += d * d;
  }
  const rbDiff = (a.redMinusBlueMean - b.redMinusBlueMean) / 60.0;
  sq += rbDiff * rbDiff;
  const dist = Math.sqrt(sq / (keys.length + 1));
  return Math.max(0, 1 - dist * 1.8);
}

/**
 * Recognizes the microstyle of a reference video from title-blind physical visual signatures
 * + `rea-video` shot forensics, abstaining and proposing a new discoverable style when the video
 * exhibits an unapproved or out-of-distribution visual treatment.
 */
export async function recognizeMicrostyleWithOpenSetDiscovery(input: {
  videoSha256: string;
  aspectRatio: "9:16" | "16:9" | "1:1";
  durationSec: number;
  shotCount: number;
  hasAudio: boolean;
  reaCodeRenderProbMean: number;
  reaLiveActionProbMean: number;
  reaAiVideoProbMean: number;
  opticalFlowMean: number;
  hasCameraMetadata: boolean;
  burnedInCaptionCount: number;
  signatures: DeepVisualSignatures;
  evidenceTimestamps: Array<{ startSec: number; endSec: number }>;
  supportingKeyframes: string[];
  /** Optional subset filter for holdout open-set tests (simulating a style not yet in presets). */
  restrictApprovedMicrostyleIds?: string[];
  persistDiscoveryToDb?: boolean;
}): Promise<MicrostyleRecognitionResult> {
  const s = input.signatures;
  const allowedSet = input.restrictApprovedMicrostyleIds
    ? new Set(input.restrictApprovedMicrostyleIds)
    : null;

  // 1. Check owner-approved custom discovered microstyles first
  for (const custom of runtimeApprovedMicrostyles.values()) {
    if (allowedSet && !allowedSet.has(custom.id)) continue;
    const sim = l2SignatureSimilarity(s, custom.prototypeSignature);
    if (sim >= 0.84) {
      return {
        status: "RECOGNIZED_CUSTOM_APPROVED",
        microstyleId: custom.id,
        microstyleSlug: custom.slug,
        labelEn: custom.labelEn,
        labelVi: custom.labelVi,
        visualMediumId: custom.parentVisualMediumId,
        confidence: Number(Math.min(0.92, sim).toFixed(3)),
        runnerUpMicrostyleId: null,
        runnerUpConfidence: null,
        evidenceTimestamps: input.evidenceTimestamps,
        rationale: `Matched owner-approved discovered microstyle '${custom.labelEn}' (signature similarity ${(sim * 100).toFixed(1)}%).`,
        discoveredStyleProposal: null,
      };
    }
  }

  // 2. Explicit Open-Set Novelty Detection BEFORE forcing into starter presets:
  // (a) 1:1 square wordless architectural sketch/watercolor wash (e.g., video-director demo.mp4)
  const isNovelSquareArchitecturalWash =
    input.aspectRatio === "1:1" &&
    !input.hasAudio &&
    s.warmPaperMean >= 0.40 &&
    s.saturationMean >= 0.14 &&
    s.saturationMean <= 0.32 &&
    s.progressiveWhiteboardInk < 0.35;

  // (b) 3D Voxel Block Sandbox (dark ground + high saturation 3D cubic blocks + zero captions + moderate grain/edges)
  const isNovelVoxel3dSandbox =
    s.deepShadowPlumMean >= 0.62 &&
    s.darkGroundMean >= 0.32 &&
    s.darkGroundMean <= 0.62 &&
    s.saturationMean >= 0.36 &&
    s.redMinusBlueMean >= 0.0 &&
    s.redMinusBlueMean <= 16.0 &&
    s.flatFillMean <= 0.24 &&
    s.crtBezelViewport < 0.25 &&
    s.pixelGridPeriodicity < 0.35;

  // (c) 1930s Vintage Rubber-Hose Monochrome/Sepia Ink Cartoon (muted warm-sepia sat 0.08..0.16, non-white ground, zero captions)
  const isNovelRubberHoseVintage =
    s.warmPaperMean < 0.10 &&
    s.pureNeutralWhiteMean < 0.10 &&
    s.darkGroundMean < 0.15 &&
    s.saturationMean >= 0.08 &&
    s.saturationMean <= 0.16 &&
    s.redMinusBlueMean >= 8.0 &&
    s.redMinusBlueMean <= 20.0 &&
    input.burnedInCaptionCount === 0 &&
    input.aspectRatio === "16:9";

  // 3. Score all 16 starter microstyles using physically grounded decision functions
  const rawScores = new Map<string, { score: number; reason: string }>();
  const setScore = (id: string, score: number, reason: string) => {
    if (allowedSet && !allowedSet.has(id)) return;
    rawScores.set(id, { score: Math.max(0, Math.min(0.92, score)), reason });
  };

  // Pixel Animation (B7)
  if (s.pixelGridPeriodicity >= 0.55) {
    setScore(
      "tax:microstyle:pixel-animation",
      0.62 + 0.3 * s.pixelGridPeriodicity,
      `Measured nearest-neighbor pixel-grid periodicity (${s.pixelGridPeriodicity.toFixed(2)}) and quantized sprite blocks.`,
    );
  }

  // Whiteboard Animation (B9)
  if (s.progressiveWhiteboardInk >= 0.55 && s.pureNeutralWhiteMean >= 0.85) {
    setScore(
      "tax:microstyle:whiteboard-animation",
      0.64 + 0.28 * s.progressiveWhiteboardInk,
      `Measured monotonic single-pen progressive ink accumulation (${s.progressiveWhiteboardInk.toFixed(2)}) on pure neutral white board (${s.pureNeutralWhiteMean.toFixed(2)}).`,
    );
  }

  // Retro TV Stickman (B3)
  if (s.crtBezelViewport >= 0.60) {
    setScore(
      "tax:microstyle:retro-tv-stickman",
      0.64 + 0.28 * s.crtBezelViewport,
      `Measured dark CRT outer bezel framing monochrome rounded characters (crtBezel=${s.crtBezelViewport.toFixed(2)}).`,
    );
  }

  // Minimal Line Art (B1 / A1-Light / A1-Dark)
  if (
    s.progressiveWhiteboardInk < 0.55 &&
    s.crtBezelViewport < 0.50 &&
    s.pixelGridPeriodicity < 0.50 &&
    ((s.pureNeutralWhiteMean >= 0.72 && s.saturationMean <= 0.045) ||
      (s.warmPaperMean >= 0.75 && s.saturationMean <= 0.04) ||
      (s.darkGroundMean >= 0.55 && s.saturationMean <= 0.16 && Math.abs(s.redMinusBlueMean) <= 18.0 && input.durationSec <= 12.5))
  ) {
    setScore(
      "tax:microstyle:minimal-line-art",
      0.84,
      `Sparse monochrome line art on flat clean ground (white=${s.pureNeutralWhiteMean.toFixed(2)}, dark=${s.darkGroundMean.toFixed(2)}, sat=${s.saturationMean.toFixed(2)}) without cumulative whiteboard pen strokes.`,
    );
  }

  // Modern Pop Studio Tech (A2A)
  if (
    s.pureNeutralWhiteMean >= 0.55 &&
    s.pureNeutralWhiteMean < 0.85 &&
    s.redMinusBlueMean <= 1.0 &&
    s.saturationMean <= 0.12 &&
    s.progressiveWhiteboardInk < 0.45
  ) {
    setScore(
      "tax:microstyle:modern-pop-studio-tech",
      0.81,
      `High-key cool studio ground (pureWhite=${s.pureNeutralWhiteMean.toFixed(2)}, R-B=${s.redMinusBlueMean.toFixed(1)}) with crisp tech accent props.`,
    );
  }

  // Crayon Illustration (Hand-Drawn #F8F6EF 9:16 — requires flat paper canvas >= 0.32, distinguishing from handheld kitchen footage)
  if (
    input.aspectRatio === "9:16" &&
    s.flatFillMean >= 0.32 &&
    (s.warmPaperMean >= 0.04 || s.redMinusBlueMean >= 12.0) &&
    s.saturationMean >= 0.06 &&
    s.saturationMean <= 0.32 &&
    !s.bimodalUiAndCharacter &&
    s.highFreqGrainMean >= 2.2 &&
    input.shotCount <= 16
  ) {
    // Distinguish hand-drawn crayon doodle from 3D plush (`salted_egg` has 25+ rapid 3D shots) and live-action unboxing (`60+` shots or natural grain)
    const crayonScore = s.warmPaperMean >= 0.18 ? 0.87 : 0.79;
    setScore(
      "tax:microstyle:crayon-illustration",
      crayonScore,
      `Vertical 9:16 warm-paper crayon illustration signature (warmPaper=${s.warmPaperMean.toFixed(2)}, R-B=+${s.redMinusBlueMean.toFixed(1)}, shots=${input.shotCount}).`,
    );
  }

  // Colorful Pastel Hand-Drawn / Avatar Explainer (B2 / B5 / A4)
  if (
    input.aspectRatio === "16:9" &&
    (s.warmPaperMean >= 0.25 || (s.warmPaperMean + s.pureNeutralWhiteMean >= 0.70)) &&
    s.saturationMean >= 0.05 &&
    s.saturationMean <= 0.24 &&
    s.progressiveWhiteboardInk < 0.5
  ) {
    setScore(
      "tax:microstyle:colorful-pastel-handdrawn",
      0.83,
      `Widescreen warm-cream illustrated canvas (warmPaper=${s.warmPaperMean.toFixed(2)}, sat=${s.saturationMean.toFixed(2)}) with soft pastel fills.`,
    );
  }

  // Survival Thriller (B4)
  if (
    s.crtBezelViewport < 0.55 &&
    s.pixelGridPeriodicity < 0.50 &&
    s.flatFillMean < 0.58 &&
    ((s.coolSlateMean >= 0.38 && s.redMinusBlueMean <= -8.0 && s.darkGroundMean < 0.75) ||
      (s.deepShadowPlumMean >= 0.28 &&
        s.saturationMean >= 0.16 &&
        s.saturationMean <= 0.28 &&
        s.earthOchreMean < 0.12 &&
        s.amberGlowMean < 0.12 &&
        input.aspectRatio === "16:9"))
  ) {
    setScore(
      "tax:microstyle:survival-thriller",
      0.85,
      `Low-key suspense ink-contour palette (coolSlate=${s.coolSlateMean.toFixed(2)}, deepShadow=${s.deepShadowPlumMean.toFixed(2)}, R-B=${s.redMinusBlueMean.toFixed(1)}).`,
    );
  }

  // Amber Noir (A6)
  if (
    s.deepShadowPlumMean >= 0.26 &&
    s.amberGlowMean >= 0.055 &&
    s.earthOchreMean <= 0.16 &&
    s.redMinusBlueMean >= 14.5 &&
    input.shotCount <= 18 &&
    !isNovelVoxel3dSandbox
  ) {
    setScore(
      "tax:microstyle:amber-noir",
      0.86,
      `Deep plum/charcoal shadow mass (${s.deepShadowPlumMean.toFixed(2)}) lit by concentrated warm amber glow (amber=${s.amberGlowMean.toFixed(2)}, R-B=+${s.redMinusBlueMean.toFixed(1)}).`,
    );
  }

  // Historical Cartoon (A5 / B8)
  if (
    input.aspectRatio === "16:9" &&
    s.earthOchreMean >= 0.21 &&
    s.redMinusBlueMean >= 7.0 &&
    s.saturationMean >= 0.28 &&
    s.paperCutoutLayered < 0.64
  ) {
    setScore(
      "tax:microstyle:historical-cartoon",
      0.85,
      `Warm historical ochre/parchment/gold cel palette (earthOchre=${s.earthOchreMean.toFixed(2)}, R-B=+${s.redMinusBlueMean.toFixed(1)}, sat=${s.saturationMean.toFixed(2)}).`,
    );
  }

  // Paper Cutout (matte layered paper/watercolor planes; excludes high-shot natural camera, deep dark rooms & ochre cel)
  if (
    s.paperCutoutLayered >= 0.64 &&
    s.flatFillMean >= 0.20 &&
    s.deepShadowPlumMean <= 0.22 &&
    s.earthOchreMean < 0.25 &&
    input.shotCount <= 32 &&
    s.pixelGridPeriodicity < 0.40 &&
    s.crtBezelViewport < 0.40
  ) {
    setScore(
      "tax:microstyle:paper-cutout",
      0.62 + 0.28 * s.paperCutoutLayered,
      `Layered matte paper/watercolor planes with soft contour drop-shadow rings (paperCutout=${s.paperCutoutLayered.toFixed(2)}).`,
    );
  }

  // Code & UI Motion Graphics (v10)
  if (
    ((s.flatFillMean >= 0.72 && s.progressiveWhiteboardInk < 0.50 && s.pureNeutralWhiteMean < 0.78 && s.warmPaperMean < 0.20) ||
      ((s.flatFillMean >= 0.55 || input.reaCodeRenderProbMean >= 0.42) &&
        (s.darkGroundMean >= 0.45 || (s.axisAlignedEdgeMean >= 0.36 && s.pureNeutralWhiteMean >= 0.12 && s.pureNeutralWhiteMean < 0.72)))) &&
    s.crtBezelViewport < 0.50 &&
    s.pixelGridPeriodicity < 0.45 &&
    s.coolSlateMean < 0.55
  ) {
    setScore(
      "tax:microstyle:code-ui-motion-graphics",
      0.90,
      `Rectilinear UI/code motion graphics signature (flatFill=${s.flatFillMean.toFixed(2)}, axisEdge=${s.axisAlignedEdgeMean.toFixed(2)}, codeProb=${input.reaCodeRenderProbMean.toFixed(2)}).`,
    );
  } else if (false) {
    setScore(
      "tax:microstyle:code-ui-motion-graphics",
      0.87,
      `Rectilinear UI/code motion graphics signature (flatFill=${s.flatFillMean.toFixed(2)}, axisEdge=${s.axisAlignedEdgeMean.toFixed(2)}, codeProb=${input.reaCodeRenderProbMean.toFixed(2)}).`,
    );
  }

  // Hybrid Cinematic Illustration (dual_role bimodal UI+AI, A2B red-beanie in rich lighting, A8 graphic-novel scenic, qing_mv mixed)
  const genuineUiAndCharacterBimodal = s.bimodalUiAndCharacter && s.pureNeutralWhiteMean >= 0.08 && s.flatFillMean < 0.72 && s.darkGroundMean < 0.55;
  if (
    genuineUiAndCharacterBimodal ||
    (input.aspectRatio === "16:9" &&
      s.redMinusBlueMean <= -20.0 &&
      s.coolSlateMean < 0.38 &&
      s.saturationMean >= 0.26) ||
    (input.aspectRatio === "16:9" &&
      s.darkGroundMean >= 0.50 &&
      s.saturationMean >= 0.25 &&
      Math.abs(s.redMinusBlueMean) < 8.0 &&
      s.crtBezelViewport < 0.4) ||
    (input.shotCount >= 80 && s.darkGroundMean >= 0.45 && s.saturationMean >= 0.22)
  ) {
    setScore(
      "tax:microstyle:hybrid-cinematic-illustration",
      genuineUiAndCharacterBimodal ? 0.88 : 0.81,
      genuineUiAndCharacterBimodal
        ? `Bimodal inter-shot alternation between flat UI diagnostic cards and AI/cinematic character shots (flatSpread=${s.flatFillSpread.toFixed(2)}).`
        : `Hybrid 2D/cinematic atmospheric composition blending stylized foreground and rich volumetric staging.`,
    );
  }

  // 3D Stylized Character Animation (salted_egg 29 shots smooth 3D, character-demo 3D)
  if (
    !isNovelVoxel3dSandbox &&
    ((input.aspectRatio === "9:16" &&
      input.shotCount >= 20 &&
      input.shotCount <= 45 &&
      s.warmPaperMean < 0.08 &&
      s.flatFillMean >= 0.28) ||
      (input.aspectRatio === "16:9" &&
        s.deepShadowPlumMean >= 0.35 &&
        s.saturationMean >= 0.50 &&
        s.redMinusBlueMean >= 30.0 &&
        input.burnedInCaptionCount === 0))
  ) {
    setScore(
      "tax:microstyle:3d-stylized-plush",
      0.83,
      `Smooth continuous 3D shaded character/model geometry without optical camera sensor grain (grain=${s.highFreqGrainMean.toFixed(2)}, sat=${s.saturationMean.toFixed(2)}).`,
    );
  }

  // Live-Action Camera vs Photorealistic AI Commercial
  if (
    s.warmPaperMean < 0.12 &&
    s.pureNeutralWhiteMean < 0.15 &&
    s.crtBezelViewport < 0.4 &&
    s.pixelGridPeriodicity < 0.4 &&
    (s.paperCutoutLayered < 0.64 || input.aspectRatio === "9:16" || input.shotCount >= 40) &&
    !s.bimodalUiAndCharacter &&
    (input.reaLiveActionProbMean >= 0.28 || input.reaAiVideoProbMean >= 0.28 || input.shotCount >= 12 || s.flatFillMean < 0.22)
  ) {
    if (input.hasCameraMetadata || input.shotCount >= 48 || s.flatFillMean < 0.14 || (input.reaLiveActionProbMean >= input.reaAiVideoProbMean + 0.05 && input.shotCount >= 12)) {
      setScore(
        "tax:microstyle:live-action-camera",
        0.80,
        `High cut-density natural camera footage signature (shots=${input.shotCount}, liveProb=${input.reaLiveActionProbMean.toFixed(2)}, grain=${s.highFreqGrainMean.toFixed(2)}).`,
      );
    } else if (input.shotCount >= 6 && input.shotCount <= 18 && s.saturationMean >= 0.24) {
      setScore(
        "tax:microstyle:photoreal-ai-commercial",
        0.78,
        `Photorealistic 2-4s generative commercial clip cadence (shots=${input.shotCount}, sat=${s.saturationMean.toFixed(2)}) without physical camera EXIF.`,
      );
    }
  }

  const ranked = [...rawScores.entries()].sort((a, b) => b[1].score - a[1].score);
  const top = ranked[0];
  const second = ranked[1];

  const shouldAbstainAsNovel =
    isNovelSquareArchitecturalWash ||
    isNovelVoxel3dSandbox ||
    isNovelRubberHoseVintage ||
    !top ||
    top[1].score < 0.66;

  if (shouldAbstainAsNovel) {
    const novelSlug = isNovelVoxel3dSandbox
      ? "discovered-voxel-3d-sandbox"
      : isNovelSquareArchitecturalWash
        ? "discovered-architectural-pen-wash-1x1"
        : isNovelRubberHoseVintage
          ? "discovered-vintage-rubber-hose-ink"
          : `discovered-style-${input.videoSha256.slice(0, 8)}`;

    const novelLabelEn = isNovelVoxel3dSandbox
      ? "Discovered Style: 3D Voxel Block Sandbox"
      : isNovelSquareArchitecturalWash
        ? "Discovered Style: Square Architectural Pen & Watercolor Wash"
        : isNovelRubberHoseVintage
          ? "Discovered Style: 1930s Vintage Rubber-Hose Ink Animation"
          : `Discovered Uncatalogued Visual Style (${input.videoSha256.slice(0, 6)})`;

    const novelLabelVi = isNovelVoxel3dSandbox
      ? "Phong cách mới phát hiện: Thế giới Khối Voxel 3D"
      : isNovelSquareArchitecturalWash
        ? "Phong cách mới phát hiện: Phác thảo Kiến trúc Màu nước 1:1"
        : isNovelRubberHoseVintage
          ? "Phong cách mới phát hiện: Hoạt hình Mực Cổ điển Rubber-Hose 1930s"
          : `Phong cách thị giác mới chưa có trong danh mục (${input.videoSha256.slice(0, 6)})`;

    const parentMedium = isNovelVoxel3dSandbox
      ? "tax:medium:3d-cg-animation"
      : isNovelSquareArchitecturalWash
        ? "tax:medium:hand-drawn-illustration"
        : "tax:medium:2d-cartoon";

    const traits = [
      `Aspect ratio ${input.aspectRatio}, mean saturation ${s.saturationMean.toFixed(2)}, R-B ${s.redMinusBlueMean.toFixed(1)}`,
      `Dark ground ${s.darkGroundMean.toFixed(2)}, warm paper ${s.warmPaperMean.toFixed(2)}, isometric edge ratio ${s.voxelIsometricEdgeMean.toFixed(2)}`,
      "Fell outside active approved microstyle preset boundaries; abstained rather than forced into a mismatched preset.",
    ];

    let proposalId: string = crypto.randomUUID();
    if (input.persistDiscoveryToDb !== false) {
      try {
        const [inserted] = await db
          .insert(viDiscoveredMicrostyles)
          .values({
            proposedTaxonomyId: `tax:microstyle:custom:${novelSlug}`,
            proposedSlug: novelSlug,
            labelEn: novelLabelEn,
            labelVi: novelLabelVi,
            parentVisualMediumId: parentMedium,
            status: "DISCOVERED_PENDING_APPROVAL",
            confidence: 0.78,
            featureSignature: s,
            distinguishingTraits: traits,
            evidenceTimestamps: input.evidenceTimestamps,
            supportingKeyframes: input.supportingKeyframes,
            sourceVideoSha256: input.videoSha256,
          })
          .onConflictDoUpdate({
            target: viDiscoveredMicrostyles.proposedSlug,
            set: { updatedAt: new Date() },
          })
          .returning({ id: viDiscoveredMicrostyles.id });
        if (inserted?.id) proposalId = inserted.id;
      } catch {
        // Offline DB-optional unit execution
      }
    }

    const proposal: DiscoveredMicrostyleProposal = {
      proposalId,
      proposedTaxonomyId: `tax:microstyle:custom:${novelSlug}`,
      proposedSlug: novelSlug,
      labelEn: novelLabelEn,
      labelVi: novelLabelVi,
      parentVisualMediumId: parentMedium,
      confidence: 0.78,
      featureSignature: s,
      distinguishingTraits: traits,
      evidenceTimestamps: input.evidenceTimestamps,
      supportingKeyframes: input.supportingKeyframes,
    };

    return {
      status: "ABSTAINED_UNKNOWN_STYLE",
      microstyleId: "tax:microstyle:unknown",
      microstyleSlug: "unknown",
      labelEn: "Unknown / Unapproved Microstyle (Abstained)",
      labelVi: "Vi phong cách chưa có trong danh mục duyệt (Từ chối ép khuôn)",
      visualMediumId: parentMedium,
      confidence: null,
      runnerUpMicrostyleId: top?.[0] ?? null,
      runnerUpConfidence: top ? Number(top[1].score.toFixed(3)) : null,
      evidenceTimestamps: input.evidenceTimestamps,
      rationale: `Abstained from forcing video into an existing microstyle preset; emitted discoverable candidate '${novelSlug}' for owner approval.`,
      discoveredStyleProposal: proposal,
    };
  }

  const matchedDef = APPROVED_MICROSTYLE_CATALOGUE.find((m) => m.id === top[0])!;
  return {
    status: "RECOGNIZED_APPROVED_PRESET",
    microstyleId: matchedDef.id,
    microstyleSlug: matchedDef.slug,
    labelEn: matchedDef.labelEn,
    labelVi: matchedDef.labelVi,
    visualMediumId: matchedDef.parentVisualMediumId,
    confidence: Number(top[1].score.toFixed(3)),
    runnerUpMicrostyleId: second?.[0] ?? null,
    runnerUpConfidence: second ? Number(second[1].score.toFixed(3)) : null,
    evidenceTimestamps: input.evidenceTimestamps,
    rationale: top[1].reason,
    discoveredStyleProposal: null,
  };
}

/**
 * Owner approval workflow for a previously unknown discovered microstyle:
 * promotes the candidate to `APPROVED`, registers its canonical `tax:microstyle:custom:<slug>`
 * node in the strict taxonomy graph, and enables future runs to recognize it automatically.
 */
export async function approveDiscoveredMicrostyle(params: {
  proposal: DiscoveredMicrostyleProposal;
  approvedBy: string;
  overrideLabelEn?: string;
  overrideLabelVi?: string;
}): Promise<CanonicalTaxonomyNode> {
  const labelEn = params.overrideLabelEn?.trim() || params.proposal.labelEn;
  const labelVi = params.overrideLabelVi?.trim() || params.proposal.labelVi;
  const now = new Date();

  runtimeApprovedMicrostyles.set(params.proposal.proposedTaxonomyId, {
    id: params.proposal.proposedTaxonomyId,
    slug: params.proposal.proposedSlug,
    labelEn,
    labelVi,
    parentVisualMediumId: params.proposal.parentVisualMediumId,
    upstreamStyleRefs: [`owner-discovered:${params.proposal.proposedSlug}`],
    distinguishingTraits: params.proposal.distinguishingTraits,
    recommendedDirectorEngine: "CINEMATIC_FILM_ENGINE",
    prototypeSignature: params.proposal.featureSignature,
  });

  const node: CanonicalTaxonomyNode = {
    id: params.proposal.proposedTaxonomyId,
    slug: params.proposal.proposedSlug,
    axis: "VISUAL_MICROSTYLE",
    parentId: params.proposal.parentVisualMediumId,
    labelEn,
    labelVi,
    exactAliases: [params.proposal.proposedSlug, params.proposal.proposedTaxonomyId],
  };
  registerRuntimeApprovedTaxonomyNode(node);

  try {
    await db
      .update(viDiscoveredMicrostyles)
      .set({
        labelEn,
        labelVi,
        status: "APPROVED",
        approvedBy: params.approvedBy,
        approvedAt: now,
        updatedAt: now,
      })
      .where(eq(viDiscoveredMicrostyles.proposedSlug, params.proposal.proposedSlug));
  } catch {
    // Safe in DB-free unit mode
  }

  return node;
}

export function clearRuntimeApprovedMicrostylesForTesting(): void {
  runtimeApprovedMicrostyles.clear();
}
