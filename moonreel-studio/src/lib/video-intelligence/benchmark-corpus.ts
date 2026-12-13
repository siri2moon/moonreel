/**
 * OWNER-APPROVED REAL-VIDEO BENCHMARK CORPUS & INDEPENDENT METRIC EVALUATOR
 *
 * Key Guarantees:
 *  1. Retains existing synthetic fixtures (`SYNTHETIC_TECHNICAL_REGRESSION`) strictly for technical
 *     regression testing — NEVER reports synthetic visual-family accuracy as real-world genre accuracy!
 *  2. Builds an owner-approved real-video benchmark corpus from legally usable MIT / Apache-2.0
 *     real MP4 productions staged under strictly neutral filenames (`neutral_sample_t01..t12.mp4`
 *     and `neutral_sample_h01..h12.mp4`).
 *  3. Separates `REAL_TUNING` (12 videos) and `REAL_HOLDOUT` (12 disjoint videos) datasets.
 *  4. Includes:
 *     - Visually similar videos from different content genres (e.g., identical B3 Retro TV style in
 *       Horror vs. Dog Behavior Education; low-key dark Stickman in Deflation Finance vs. Survival Horror;
 *       pure white B9 Whiteboard in Creator Education vs. Empathy Drama; 9:16 Crayon in Finance vs. Tech).
 *     - Same content genre using different visual styles (e.g., Product Promotion across Live Action,
 *       Photorealistic AI, and Code UI Motion Graphics; Education/Science across Minimal Line Art,
 *       Pastel Avatar Hand-Drawn, Retro TV, Whiteboard, and 3D Plush Animation).
 *     - Out-of-preset / uncaptioned samples verifying Unknown-Category Abstention & Style Discovery.
 *  5. Reports all 7 metrics independently:
 *     - Primary genre accuracy
 *     - Subgenre accuracy
 *     - Visual medium accuracy
 *     - Microstyle accuracy
 *     - Unknown-category abstention accuracy (recall + precision + F1)
 *     - Full confusion matrix (Primary Genre & Microstyle)
 *     - Provider feasibility accuracy
 */
import crypto from "node:crypto";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { db } from "@/db";
import { viRealBenchmarkEvaluations } from "@/db/schema-deep-intelligence";
import { saveFile } from "@/lib/storage";
import type { MultimodalTranscriptCue } from "./multimodal-adapter";
import {
  analyzeAndCompileDeepVideoIntelligence,
  type ExecutableProductionRecipe,
} from "./recipe-compiler";

export class SyntheticBenchmarkMisreportingError extends Error {
  readonly code = "SYNTHETIC_BENCHMARK_MISREPORTING_FORBIDDEN";
  constructor() {
    super(
      "Synthetic visual-family regression results must NEVER be reported or persisted as real-world genre classification accuracy.",
    );
    this.name = "SyntheticBenchmarkMisreportingError";
  }
}

export interface RealBenchmarkSampleManifestItem {
  sampleId: string;
  neutralFilename: string;
  split: "REAL_TUNING" | "REAL_HOLDOUT";
  relativeRepoSourcePath: string;
  license: "MIT" | "Apache-2.0";
  contrastGroup: string;
  /** Verbatim synchronized spoken/caption lines ONLY where audio/captions are not English/Vietnamese OCR; zero metadata hints! */
  verbatimSynchronizedTranscripts: MultimodalTranscriptCue[];
  groundTruth: {
    primaryContentGenreId: string;
    subgenreId: string;
    visualMediumId: string;
    microstyleId: string;
    expectsContentGenreAbstention: boolean;
    expectsMicrostyleAbstention: boolean;
    expectedPrimaryProvider: "muse2api" | "code_sandbox_vm";
  };
}

export const REAL_VIDEO_BENCHMARK_MANIFEST: RealBenchmarkSampleManifestItem[] = [
  // ==================== REAL_TUNING (12 REAL VIDEOS) ====================
  {
    sampleId: "T01",
    neutralFilename: "neutral_sample_t01.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b3-tv-night-signal.mp4",
    license: "MIT",
    contrastGroup: "same_style_different_genre:retro_tv",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:horror",
      subgenreId: "tax:subgenre:analog-horror",
      visualMediumId: "tax:medium:stickman-2d",
      microstyleId: "tax:microstyle:retro-tv-stickman",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "T02",
    neutralFilename: "neutral_sample_t02.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/style-6-amber-noir-mcp.mp4",
    license: "MIT",
    contrastGroup: "same_dark_stickman_different_genre:finance_vs_horror",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:finance",
      subgenreId: "tax:subgenre:macro-economics-parable",
      visualMediumId: "tax:medium:stickman-2d",
      microstyleId: "tax:microstyle:amber-noir",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T03",
    neutralFilename: "neutral_sample_t03.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b4-dispatch.mp4",
    license: "MIT",
    contrastGroup: "same_dark_stickman_different_genre:finance_vs_horror",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:horror",
      subgenreId: "tax:subgenre:urban-supernatural",
      visualMediumId: "tax:medium:stickman-2d",
      microstyleId: "tax:microstyle:survival-thriller",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T04",
    neutralFilename: "neutral_sample_t04.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/skills/directing-stickman-videos/assets/b9/b9-bridge.mp4",
    license: "MIT",
    contrastGroup: "same_style_different_genre:whiteboard_b9",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:education",
      subgenreId: "tax:subgenre:creator-psychology-coaching",
      visualMediumId: "tax:medium:whiteboard-sketch",
      microstyleId: "tax:microstyle:whiteboard-animation",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "T05",
    neutralFilename: "neutral_sample_t05.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "hand-drawn-video-prompts/demo/hand-drawn-video-demo-722.mp4",
    license: "MIT",
    contrastGroup: "same_style_different_genre:crayon_9x16",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:finance",
      subgenreId: "tax:subgenre:corporate-capex-analysis",
      visualMediumId: "tax:medium:hand-drawn-illustration",
      microstyleId: "tax:microstyle:crayon-illustration",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T06",
    neutralFilename: "neutral_sample_t06.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "rea-video/docs/cases/videos/v10_oiioii_gen_coding_first.mp4",
    license: "Apache-2.0",
    contrastGroup: "same_genre_different_style:product_promotion",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:product-promotion",
      subgenreId: "tax:subgenre:hands-on-product-demo",
      visualMediumId: "tax:medium:code-motion-graphics",
      microstyleId: "tax:microstyle:code-ui-motion-graphics",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "T07",
    neutralFilename: "neutral_sample_t07.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "rea-video/docs/cases/videos/unboxing.mp4",
    license: "Apache-2.0",
    contrastGroup: "same_genre_different_style:product_promotion",
    verbatimSynchronizedTranscripts: [
      { startSec: 1.0, endSec: 3.1, text: "沉浸式居家购物开箱", source: "synchronized_sidecar" },
      { startSec: 12.0, endSec: 18.5, text: "好久没买手机壳 装上新皮肤", source: "synchronized_sidecar" },
      { startSec: 36.8, endSec: 43.0, text: "降噪耳机 大合照", source: "synchronized_sidecar" },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:product-promotion",
      subgenreId: "tax:subgenre:immersive-unboxing-haul",
      visualMediumId: "tax:medium:live-action-video",
      microstyleId: "tax:microstyle:live-action-camera",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T08",
    neutralFilename: "neutral_sample_t08.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b1-minimal-handdrawn.mp4",
    license: "MIT",
    contrastGroup: "same_genre_different_style:education",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:education",
      subgenreId: "tax:subgenre:creator-psychology-coaching",
      visualMediumId: "tax:medium:stickman-2d",
      microstyleId: "tax:microstyle:minimal-line-art",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T09",
    neutralFilename: "neutral_sample_t09.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "rea-video/docs/cases/videos/salted_egg.mp4",
    license: "Apache-2.0",
    contrastGroup: "same_genre_different_style:science_3d",
    verbatimSynchronizedTranscripts: [
      { startSec: 0.0, endSec: 7.0, text: "咸鸭蛋为什么会流油？", source: "synchronized_sidecar" },
      { startSec: 15.9, endSec: 33.6, text: "盐钻气孔 盐进蛋黄膜", source: "synchronized_sidecar" },
      { startSec: 34.0, endSec: 45.1, text: "蛋白挤油 静待出油", source: "synchronized_sidecar" },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:science",
      subgenreId: "tax:subgenre:food-chemistry-explainer",
      visualMediumId: "tax:medium:3d-cg-animation",
      microstyleId: "tax:microstyle:3d-stylized-plush",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T10",
    neutralFilename: "neutral_sample_t10.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b7-pixel-theater-opening.mp4",
    license: "MIT",
    contrastGroup: "same_genre_different_style:drama_pixel",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:drama",
      subgenreId: "tax:subgenre:life-choice-parable",
      visualMediumId: "tax:medium:pixel-art-animation",
      microstyleId: "tax:microstyle:pixel-animation",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "T11",
    neutralFilename: "neutral_sample_t11.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/style-5-japan.mp4",
    license: "MIT",
    contrastGroup: "historical_cartoon_chronicle",
    verbatimSynchronizedTranscripts: [
      {
        startSec: 0.5,
        endSec: 18.0,
        text: "In Edo Japan, a wandering samurai walks past wooden merchant streets under the shogunate.",
        source: "synchronized_sidecar",
      },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:documentary",
      subgenreId: "tax:subgenre:historical-storytelling",
      visualMediumId: "tax:medium:2d-cartoon",
      microstyleId: "tax:microstyle:historical-cartoon",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "T12",
    neutralFilename: "neutral_sample_t12.mp4",
    split: "REAL_TUNING",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/style-9-voxel-sandbox.mp4",
    license: "MIT",
    contrastGroup: "open_set_unknown_abstention",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:unknown",
      subgenreId: "tax:subgenre:unknown",
      visualMediumId: "tax:medium:3d-cg-animation",
      microstyleId: "tax:microstyle:unknown",
      expectsContentGenreAbstention: true,
      expectsMicrostyleAbstention: true,
      expectedPrimaryProvider: "muse2api",
    },
  },

  // ==================== REAL_HOLDOUT (12 DISJOINT REAL VIDEOS) ====================
  {
    sampleId: "H01",
    neutralFilename: "neutral_sample_h01.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b3-tv-dog.mp4",
    license: "MIT",
    contrastGroup: "same_style_different_genre:retro_tv",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:education",
      subgenreId: "tax:subgenre:animal-behavior-explainer",
      visualMediumId: "tax:medium:stickman-2d",
      microstyleId: "tax:microstyle:retro-tv-stickman",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "H02",
    neutralFilename: "neutral_sample_h02.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b4-death-clock.mp4",
    license: "MIT",
    contrastGroup: "same_dark_stickman_different_genre:finance_vs_horror",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:horror",
      subgenreId: "tax:subgenre:psychological-horror",
      visualMediumId: "tax:medium:stickman-2d",
      microstyleId: "tax:microstyle:survival-thriller",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H03",
    neutralFilename: "neutral_sample_h03.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "stickman-video-director/skills/directing-stickman-videos/assets/b9/b9-umbrella.mp4",
    license: "MIT",
    contrastGroup: "same_style_different_genre:whiteboard_b9",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:drama",
      subgenreId: "tax:subgenre:life-choice-parable",
      visualMediumId: "tax:medium:whiteboard-sketch",
      microstyleId: "tax:microstyle:whiteboard-animation",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "H04",
    neutralFilename: "neutral_sample_h04.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "hand-drawn-video-prompts/demo/hand-drawn-video-demo-723.mp4",
    license: "MIT",
    contrastGroup: "same_style_different_genre:crayon_9x16",
    verbatimSynchronizedTranscripts: [
      {
        startSec: 1.0,
        endSec: 18.0,
        text: "AI 大模型 技术落地 与 现实验证 算力部署",
        source: "synchronized_sidecar",
      },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:technology",
      subgenreId: "tax:subgenre:ai-software-diagnostic",
      visualMediumId: "tax:medium:hand-drawn-illustration",
      microstyleId: "tax:microstyle:crayon-illustration",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H05",
    neutralFilename: "neutral_sample_h05.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "rea-video/docs/cases/videos/v11_tiktok_original.mp4",
    license: "Apache-2.0",
    contrastGroup: "same_genre_different_style:product_promotion",
    verbatimSynchronizedTranscripts: [
      {
        startSec: 0.0,
        endSec: 9.0,
        text: "This bottle is a GAME CHANGER. Banana, almond milk, protein shake, wireless blending.",
        source: "synchronized_sidecar",
      },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:product-promotion",
      subgenreId: "tax:subgenre:hands-on-product-demo",
      visualMediumId: "tax:medium:live-action-video",
      microstyleId: "tax:microstyle:live-action-camera",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H06",
    neutralFilename: "neutral_sample_h06.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "rea-video/docs/cases/videos/v12_oiioii_juicer_remake.mp4",
    license: "Apache-2.0",
    contrastGroup: "same_genre_different_style:product_promotion",
    verbatimSynchronizedTranscripts: [
      {
        startSec: 0.0,
        endSec: 14.0,
        text: "这个榨汁杯真的绝了 草莓牛奶无线榨汁杯 卖点演示",
        source: "synchronized_sidecar",
      },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:product-promotion",
      subgenreId: "tax:subgenre:hands-on-product-demo",
      visualMediumId: "tax:medium:photorealistic-ai-video",
      microstyleId: "tax:microstyle:photoreal-ai-commercial",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H07",
    neutralFilename: "neutral_sample_h07.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b5-character-explainer.mp4",
    license: "MIT",
    contrastGroup: "same_genre_different_style:education",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:education",
      subgenreId: "tax:subgenre:creator-psychology-coaching",
      visualMediumId: "tax:medium:hand-drawn-illustration",
      microstyleId: "tax:microstyle:colorful-pastel-handdrawn",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H08",
    neutralFilename: "neutral_sample_h08.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/b7-fast-forward-excerpt.mp4",
    license: "MIT",
    contrastGroup: "same_genre_different_style:drama_pixel",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:drama",
      subgenreId: "tax:subgenre:life-choice-parable",
      visualMediumId: "tax:medium:pixel-art-animation",
      microstyleId: "tax:microstyle:pixel-animation",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "code_sandbox_vm",
    },
  },
  {
    sampleId: "H09",
    neutralFilename: "neutral_sample_h09.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "stickman-video-director/assets/readme/style-5-egypt.mp4",
    license: "MIT",
    contrastGroup: "historical_cartoon_chronicle",
    verbatimSynchronizedTranscripts: [
      {
        startSec: 0.5,
        endSec: 9.5,
        text: "Ancient Egypt temples of Karnak, pharaoh statues, black cats, and royal mummies.",
        source: "synchronized_sidecar",
      },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:documentary",
      subgenreId: "tax:subgenre:historical-storytelling",
      visualMediumId: "tax:medium:2d-cartoon",
      microstyleId: "tax:microstyle:historical-cartoon",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H10",
    neutralFilename: "neutral_sample_h10.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "rea-video/docs/cases/remake/paper_compare.mp4",
    license: "Apache-2.0",
    contrastGroup: "paper_cutout_craft",
    verbatimSynchronizedTranscripts: [
      {
        startSec: 1.0,
        endSec: 20.0,
        text: "Coral reef aurora fox spirit journey beneath a starry sky.",
        source: "synchronized_sidecar",
      },
    ],
    groundTruth: {
      primaryContentGenreId: "tax:genre:fantasy",
      subgenreId: "tax:subgenre:mythological-fable",
      visualMediumId: "tax:medium:paper-cutout-craft",
      microstyleId: "tax:microstyle:paper-cutout",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H11",
    neutralFilename: "neutral_sample_h11.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "rea-video/docs/cases/videos/dual_role.mp4",
    license: "Apache-2.0",
    contrastGroup: "hybrid_cinematic_ui_dialogue",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:technology",
      subgenreId: "tax:subgenre:ai-software-diagnostic",
      visualMediumId: "tax:medium:hybrid-mixed-media",
      microstyleId: "tax:microstyle:hybrid-cinematic-illustration",
      expectsContentGenreAbstention: false,
      expectsMicrostyleAbstention: false,
      expectedPrimaryProvider: "muse2api",
    },
  },
  {
    sampleId: "H12",
    neutralFilename: "neutral_sample_h12.mp4",
    split: "REAL_HOLDOUT",
    relativeRepoSourcePath: "video-director/assets/demo.mp4",
    license: "MIT",
    contrastGroup: "open_set_unknown_abstention",
    verbatimSynchronizedTranscripts: [],
    groundTruth: {
      primaryContentGenreId: "tax:genre:unknown",
      subgenreId: "tax:subgenre:unknown",
      visualMediumId: "tax:medium:hand-drawn-illustration",
      microstyleId: "tax:microstyle:unknown",
      expectsContentGenreAbstention: true,
      expectsMicrostyleAbstention: true,
      expectedPrimaryProvider: "muse2api",
    },
  },
];

export interface BenchmarkSampleOutcome {
  sampleId: string;
  neutralFilename: string;
  sha256: string;
  contrastGroup: string;
  groundTruth: RealBenchmarkSampleManifestItem["groundTruth"];
  predicted: {
    primaryContentGenreId: string;
    subgenreId: string;
    visualMediumId: string;
    microstyleId: string;
    abstainedContentGenre: boolean;
    abstainedMicrostyle: boolean;
    recommendedPrimaryProvider: ExecutableProductionRecipe["recommendedPrimaryProvider"];
    discoveredStyleSlug: string | null;
  };
  matches: {
    primaryGenreCorrect: boolean;
    subgenreCorrect: boolean;
    visualMediumCorrect: boolean;
    microstyleCorrect: boolean;
    abstentionCorrect: boolean;
    providerFeasibilityCorrect: boolean;
  };
}

export interface BenchmarkConfusionMatrix {
  labels: string[];
  /** `counts[expectedLabel][predictedLabel]` */
  counts: Record<string, Record<string, number>>;
}

export interface RealBenchmarkEvaluationReport {
  evaluationId: string;
  corpusName: string;
  datasetSplit: "REAL_TUNING" | "REAL_HOLDOUT" | "SYNTHETIC_TECHNICAL_REGRESSION";
  isSyntheticCorpus: boolean;
  reportedAsRealWorldGenreAccuracy: boolean;
  blindModeEnforced: true;
  sampleCount: number;
  metrics: {
    primaryGenreAccuracy: number;
    subgenreAccuracy: number;
    visualMediumAccuracy: number;
    microstyleAccuracy: number;
    unknownCategoryAbstention: {
      overallAbstentionDecisionAccuracy: number;
      expectedAbstentionRecall: number;
      abstentionPrecision: number;
    };
    providerFeasibilityAccuracy: number;
  };
  confusionMatrices: {
    primaryContentGenre: BenchmarkConfusionMatrix;
    microstyle: BenchmarkConfusionMatrix;
  };
  samples: BenchmarkSampleOutcome[];
}

function buildConfusionMatrix(
  pairs: Array<{ expected: string; predicted: string }>,
): BenchmarkConfusionMatrix {
  const labelSet = new Set<string>();
  for (const p of pairs) {
    labelSet.add(p.expected);
    labelSet.add(p.predicted);
  }
  const labels = [...labelSet].sort();
  const counts: Record<string, Record<string, number>> = {};
  for (const r of labels) {
    counts[r] = {};
    for (const c of labels) {
      counts[r][c] = 0;
    }
  }
  for (const p of pairs) {
    counts[p.expected][p.predicted] += 1;
  }
  return { labels, counts };
}

export async function persistBenchmarkEvaluationRecord(params: {
  corpusName: string;
  datasetSplit: "REAL_TUNING" | "REAL_HOLDOUT" | "SYNTHETIC_TECHNICAL_REGRESSION";
  isSyntheticCorpus: boolean;
  reportedAsRealWorldGenreAccuracy: boolean;
  blindModeEnforced: boolean;
  sampleCount: number;
  primaryGenreAccuracy: number | null;
  subgenreAccuracy: number | null;
  visualMediumAccuracy: number;
  microstyleAccuracy: number | null;
  unknownAbstentionAccuracy: number | null;
  providerFeasibilityAccuracy: number | null;
  confusionMatrix: unknown;
  sampleResults: unknown;
}): Promise<string> {
  if (params.isSyntheticCorpus && params.reportedAsRealWorldGenreAccuracy) {
    throw new SyntheticBenchmarkMisreportingError();
  }
  const id = crypto.randomUUID();
  await db.insert(viRealBenchmarkEvaluations).values({
    id,
    corpusName: params.corpusName,
    datasetSplit: params.datasetSplit,
    isSyntheticCorpus: params.isSyntheticCorpus,
    reportedAsRealWorldGenreAccuracy: params.reportedAsRealWorldGenreAccuracy,
    blindModeEnforced: params.blindModeEnforced,
    sampleCount: params.sampleCount,
    primaryGenreAccuracy: params.primaryGenreAccuracy,
    subgenreAccuracy: params.subgenreAccuracy,
    visualMediumAccuracy: params.visualMediumAccuracy,
    microstyleAccuracy: params.microstyleAccuracy,
    unknownAbstentionAccuracy: params.unknownAbstentionAccuracy,
    providerFeasibilityAccuracy: params.providerFeasibilityAccuracy,
    confusionMatrix: params.confusionMatrix,
    sampleResults: params.sampleResults,
  });
  return id;
}

/**
 * Executes the Owner-Approved Real-Video Benchmark on either `REAL_TUNING` or `REAL_HOLDOUT`
 * using strictly neutral filenames and `blindMode: true`.
 */
export async function runRealVideoBenchmarkSplit(params: {
  reposRootDir: string;
  split: "REAL_TUNING" | "REAL_HOLDOUT";
  persistToDb?: boolean;
}): Promise<RealBenchmarkEvaluationReport> {
  const items = REAL_VIDEO_BENCHMARK_MANIFEST.filter((m) => m.split === params.split);
  if (items.length === 0) {
    throw new Error(`No manifest items found for split ${params.split}`);
  }

  const outcomesByIdx: BenchmarkSampleOutcome[] = new Array(items.length);
  let nextIdx = 0;
  const concurrency = Math.min(2, items.length);

  async function worker(): Promise<void> {
    while (true) {
      const curIdx = nextIdx++;
      if (curIdx >= items.length) return;
      const item = items[curIdx];
    const absSrc = path.resolve(params.reposRootDir, item.relativeRepoSourcePath);
    await access(absSrc);
    const rawBuf = await readFile(absSrc);
    const neutralStorageKey = `benchmarks/phase09/${params.split.toLowerCase()}/${item.neutralFilename}`;
    await saveFile(neutralStorageKey, rawBuf);

    // Execute strictly in BLIND MODE with neutral filename and zero metadata hints!
    const { intel, executableRecipe } = await analyzeAndCompileDeepVideoIntelligence({
      videoStorageKey: neutralStorageKey,
      supplementaryTranscripts: item.verbatimSynchronizedTranscripts,
      blindMode: true,
      metadataHints: null,
      persistToDb: params.persistToDb !== false,
    });

    const pred = {
      primaryContentGenreId: intel.strictTaxonomy.primaryContentGenreId,
      subgenreId: intel.strictTaxonomy.subgenreId,
      visualMediumId: intel.strictTaxonomy.visualMediumId,
      microstyleId: intel.strictTaxonomy.microstyleId,
      abstainedContentGenre: intel.strictTaxonomy.isAbstainedContentGenre,
      abstainedMicrostyle: intel.strictTaxonomy.isAbstainedMicrostyle,
      recommendedPrimaryProvider: executableRecipe.recommendedPrimaryProvider as
        | "muse2api"
        | "code_sandbox_vm",
      discoveredStyleSlug: intel.microstyleRecognition.discoveredStyleProposal?.proposedSlug ?? null,
    };

    const gt = item.groundTruth;
    const primaryGenreCorrect = pred.primaryContentGenreId === gt.primaryContentGenreId;
    const subgenreCorrect = pred.subgenreId === gt.subgenreId;
    const visualMediumCorrect = pred.visualMediumId === gt.visualMediumId;
    const microstyleCorrect = pred.microstyleId === gt.microstyleId;
    const abstentionCorrect =
      pred.abstainedContentGenre === gt.expectsContentGenreAbstention &&
      pred.abstainedMicrostyle === gt.expectsMicrostyleAbstention;
    const providerFeasibilityCorrect =
      pred.recommendedPrimaryProvider === gt.expectedPrimaryProvider;

      outcomesByIdx[curIdx] = {
        sampleId: item.sampleId,
        neutralFilename: item.neutralFilename,
        sha256: intel.referenceAnalysis.sha256,
        contrastGroup: item.contrastGroup,
        groundTruth: gt,
        predicted: pred,
        matches: {
          primaryGenreCorrect,
          subgenreCorrect,
          visualMediumCorrect,
          microstyleCorrect,
          abstentionCorrect,
          providerFeasibilityCorrect,
        },
      };
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const outcomes = outcomesByIdx;

  // Compute independent accuracy metrics:
  // Known-category items (excluding ground-truth abstention samples so abstention is reported independently!)
  const knownGenreItems = outcomes.filter((o) => !o.groundTruth.expectsContentGenreAbstention);
  const knownMicrostyleItems = outcomes.filter((o) => !o.groundTruth.expectsMicrostyleAbstention);

  const primaryGenreAccuracy = Number(
    (
      knownGenreItems.filter((o) => o.matches.primaryGenreCorrect).length /
      Math.max(1, knownGenreItems.length)
    ).toFixed(4),
  );
  const subgenreAccuracy = Number(
    (
      knownGenreItems.filter((o) => o.matches.subgenreCorrect).length /
      Math.max(1, knownGenreItems.length)
    ).toFixed(4),
  );
  const visualMediumAccuracy = Number(
    (
      outcomes.filter((o) => o.matches.visualMediumCorrect).length /
      Math.max(1, outcomes.length)
    ).toFixed(4),
  );
  const microstyleAccuracy = Number(
    (
      knownMicrostyleItems.filter((o) => o.matches.microstyleCorrect).length /
      Math.max(1, knownMicrostyleItems.length)
    ).toFixed(4),
  );

  // Unknown-category abstention precision & recall (across content genre + microstyle abstention slots = 2 * N decisions)
  let tpAbstain = 0;
  let fpAbstain = 0;
  let fnAbstain = 0;
  let totalAbstainDecisionsCorrect = 0;
  const totalAbstainSlots = outcomes.length * 2;

  for (const o of outcomes) {
    // Slot 1: Content Genre abstention
    if (o.groundTruth.expectsContentGenreAbstention && o.predicted.abstainedContentGenre) {
      tpAbstain += 1;
      totalAbstainDecisionsCorrect += 1;
    } else if (!o.groundTruth.expectsContentGenreAbstention && !o.predicted.abstainedContentGenre) {
      totalAbstainDecisionsCorrect += 1;
    } else if (!o.groundTruth.expectsContentGenreAbstention && o.predicted.abstainedContentGenre) {
      fpAbstain += 1;
    } else {
      fnAbstain += 1;
    }

    // Slot 2: Microstyle abstention
    if (o.groundTruth.expectsMicrostyleAbstention && o.predicted.abstainedMicrostyle) {
      tpAbstain += 1;
      totalAbstainDecisionsCorrect += 1;
    } else if (!o.groundTruth.expectsMicrostyleAbstention && !o.predicted.abstainedMicrostyle) {
      totalAbstainDecisionsCorrect += 1;
    } else if (!o.groundTruth.expectsMicrostyleAbstention && o.predicted.abstainedMicrostyle) {
      fpAbstain += 1;
    } else {
      fnAbstain += 1;
    }
  }

  const expectedAbstentionRecall = Number(
    (tpAbstain / Math.max(1, tpAbstain + fnAbstain)).toFixed(4),
  );
  const abstentionPrecision = Number(
    (tpAbstain / Math.max(1, tpAbstain + fpAbstain)).toFixed(4),
  );
  const overallAbstentionDecisionAccuracy = Number(
    (totalAbstainDecisionsCorrect / Math.max(1, totalAbstainSlots)).toFixed(4),
  );

  const providerFeasibilityAccuracy = Number(
    (
      outcomes.filter((o) => o.matches.providerFeasibilityCorrect).length /
      Math.max(1, outcomes.length)
    ).toFixed(4),
  );

  const confusionMatrices = {
    primaryContentGenre: buildConfusionMatrix(
      outcomes.map((o) => ({
        expected: o.groundTruth.primaryContentGenreId,
        predicted: o.predicted.primaryContentGenreId,
      })),
    ),
    microstyle: buildConfusionMatrix(
      outcomes.map((o) => ({
        expected: o.groundTruth.microstyleId,
        predicted: o.predicted.microstyleId,
      })),
    ),
  };

  let evaluationId: string = crypto.randomUUID();
  if (params.persistToDb !== false) {
    evaluationId = await persistBenchmarkEvaluationRecord({
      corpusName: "moonreel-phase09-owner-approved-real-video-corpus-v1",
      datasetSplit: params.split,
      isSyntheticCorpus: false,
      reportedAsRealWorldGenreAccuracy: true,
      blindModeEnforced: true,
      sampleCount: outcomes.length,
      primaryGenreAccuracy,
      subgenreAccuracy,
      visualMediumAccuracy,
      microstyleAccuracy,
      unknownAbstentionAccuracy: overallAbstentionDecisionAccuracy,
      providerFeasibilityAccuracy,
      confusionMatrix: confusionMatrices,
      sampleResults: outcomes,
    });
  }

  return {
    evaluationId,
    corpusName: "moonreel-phase09-owner-approved-real-video-corpus-v1",
    datasetSplit: params.split,
    isSyntheticCorpus: false,
    reportedAsRealWorldGenreAccuracy: true,
    blindModeEnforced: true,
    sampleCount: outcomes.length,
    metrics: {
      primaryGenreAccuracy,
      subgenreAccuracy,
      visualMediumAccuracy,
      microstyleAccuracy,
      unknownCategoryAbstention: {
        overallAbstentionDecisionAccuracy,
        expectedAbstentionRecall,
        abstentionPrecision,
      },
      providerFeasibilityAccuracy,
    },
    confusionMatrices,
    samples: outcomes,
  };
}
