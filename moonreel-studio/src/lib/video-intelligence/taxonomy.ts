/**
 * GENRE_TAXONOMY — Expandable 13-Axis Multi-Label & Hybrid Video Taxonomy 
 *
 * Classifies all 13 independent axes, supports multiple labels & hybrid styles,
 * explicitly returns UNKNOWN when forensic/textual signal is insufficient, and
 * proposes new taxonomy nodes when observed combinations fall outside starter categories.
 */
import {
  TAXONOMY_AXES,
  type AnalyzedShot,
  type AxisClassification,
  type EpistemicStatus,
  type HierarchicalGenreClassification,
  type ProposedTaxonomyNode,
  type ReferenceAnalysisRecord,
  type ScoredAxisLabel,
  type TaxonomyAxis,
} from "./schema";

export interface TaxonomyCatalogueNode {
  slug: string;
  axis: TaxonomyAxis | "visualProductionFamily";
  parentSlug: string | null;
  labelEn: string;
  labelVi: string;
  keywords: string[];
  isStarter: boolean;
}

export const AXIS_METADATA: Record<TaxonomyAxis, { labelEn: string; labelVi: string }> = {
  contentDomain: { labelEn: "Content Domain", labelVi: "Lĩnh vực nội dung" },
  mainGenre: { labelEn: "Main Genre", labelVi: "Thể loại chính" },
  subgenre: { labelEn: "Subgenre", labelVi: "Tiểu thể loại" },
  microgenre: { labelEn: "Microgenre", labelVi: "Vi thể loại" },
  narrativeFormat: { labelEn: "Narrative Format", labelVi: "Hình thức tự sự" },
  visualMedium: { labelEn: "Visual Medium", labelVi: "Chất liệu thị giác" },
  artStyle: { labelEn: "Art Style", labelVi: "Phong cách mỹ thuật" },
  productionMethod: { labelEn: "Production Method", labelVi: "Phương thức sản xuất" },
  motionTechnique: { labelEn: "Motion Technique", labelVi: "Kỹ thuật chuyển động" },
  cameraGrammar: { labelEn: "Camera Grammar", labelVi: "Ngữ pháp máy quay" },
  editingGrammar: { labelEn: "Editing Grammar", labelVi: "Ngữ pháp dựng phim" },
  audioTreatment: { labelEn: "Audio Treatment", labelVi: "Xử lý âm thanh" },
  targetPlatform: { labelEn: "Target Platform", labelVi: "Nền tảng mục tiêu" },
};

/**
 * All 26 required starter Content Genres / Subgenres (Section 5) + parent content domains.
 */
export const STARTER_CONTENT_GENRES: TaxonomyCatalogueNode[] = [
  { slug: "horror", axis: "mainGenre", parentSlug: "fiction-narrative", labelEn: "Horror", labelVi: "Kinh dị", keywords: ["horror", "ghost", "terror", "curse", "ma", "kinh dị", "quỷ", "nightmare"], isStarter: true },
  { slug: "folk-horror", axis: "subgenre", parentSlug: "horror", labelEn: "Folk Horror", labelVi: "Kinh dị dân gian", keywords: ["folk", "village", "ritual", "shrine", "dân gian", "cổ tục", "làng", "ngải", "bùa"], isStarter: true },
  { slug: "psychological-horror", axis: "subgenre", parentSlug: "horror", labelEn: "Psychological Horror", labelVi: "Kinh dị tâm lý", keywords: ["psychological", "paranoia", "hallucination", "tâm lý", "ám ảnh"], isStarter: true },
  { slug: "analog-horror", axis: "subgenre", parentSlug: "horror", labelEn: "Analog Horror", labelVi: "Kinh dị băng từ Analog", keywords: ["analog", "vhs", "crt", "broadcast", "emergency", "found footage", "static"], isStarter: true },
  { slug: "urban-supernatural", axis: "subgenre", parentSlug: "horror", labelEn: "Urban Supernatural", labelVi: "Linh dị đô thị", keywords: ["urban", "apartment", "midnight", "elevator", "đô thị", "chung cư", "ca trực"], isStarter: true },
  { slug: "mystery", axis: "mainGenre", parentSlug: "fiction-narrative", labelEn: "Mystery", labelVi: "Bí ẩn / Trinh thám", keywords: ["mystery", "detective", "clue", "case", "bí ẩn", "kỳ án", "điều tra"], isStarter: true },
  { slug: "thriller", axis: "mainGenre", parentSlug: "fiction-narrative", labelEn: "Thriller", labelVi: "Giật gân", keywords: ["thriller", "suspense", "chase", "danger", "nghẹt thở", "truy đuổi"], isStarter: true },
  { slug: "documentary", axis: "mainGenre", parentSlug: "nonfiction-knowledge", labelEn: "Documentary", labelVi: "Phim tài liệu", keywords: ["documentary", "archive", "investigation", "real story", "tài liệu", "phóng sự"], isStarter: true },
  { slug: "historical-storytelling", axis: "subgenre", parentSlug: "documentary", labelEn: "Historical Storytelling", labelVi: "Kể chuyện lịch sử", keywords: ["history", "historical", "dynasty", "empire", "ancient", "lịch sử", "triều đại", "cổ đại"], isStarter: true },
  { slug: "education", axis: "mainGenre", parentSlug: "nonfiction-knowledge", labelEn: "Education", labelVi: "Giáo dục / Giải thích", keywords: ["education", "explain", "lesson", "learn", "how to", "giải thích", "bài học", "kiến thức"], isStarter: true },
  { slug: "science", axis: "mainGenre", parentSlug: "nonfiction-knowledge", labelEn: "Science", labelVi: "Khoa học", keywords: ["science", "physics", "biology", "cosmos", "quantum", "khoa học", "vũ trụ"], isStarter: true },
  { slug: "finance", axis: "mainGenre", parentSlug: "nonfiction-knowledge", labelEn: "Finance", labelVi: "Tài chính cá nhân & Đầu tư", keywords: ["finance", "money", "invest", "credit", "stock", "inflation", "tài chính", "tiền", "lãi suất"], isStarter: true },
  { slug: "business", axis: "mainGenre", parentSlug: "nonfiction-knowledge", labelEn: "Business", labelVi: "Kinh doanh & Chiến lược", keywords: ["business", "startup", "strategy", "market", "revenue", "kinh doanh", "thương hiệu"], isStarter: true },
  { slug: "technology", axis: "mainGenre", parentSlug: "nonfiction-knowledge", labelEn: "Technology", labelVi: "Công nghệ & AI", keywords: ["tech", "technology", "software", "code", "ai", "chip", "công nghệ", "lập trình"], isStarter: true },
  { slug: "comedy", axis: "mainGenre", parentSlug: "entertainment-drama", labelEn: "Comedy", labelVi: "Hài hước", keywords: ["comedy", "funny", "humor", "parody", "meme", "hài", "châm biếm"], isStarter: true },
  { slug: "drama", axis: "mainGenre", parentSlug: "entertainment-drama", labelEn: "Drama", labelVi: "Chính kịch / Tâm lý xã hội", keywords: ["drama", "conflict", "family", "betrayal", "kịch", "bi kịch", "gia đình"], isStarter: true },
  { slug: "romance", axis: "mainGenre", parentSlug: "entertainment-drama", labelEn: "Romance", labelVi: "Lãng mạn / Tình cảm", keywords: ["romance", "love", "heart", "couple", "tình yêu", "lãng mạn"], isStarter: true },
  { slug: "fantasy", axis: "mainGenre", parentSlug: "fiction-narrative", labelEn: "Fantasy", labelVi: "Kỳ ảo", keywords: ["fantasy", "magic", "dragon", "myth", "realm", "kỳ ảo", "phép thuật", "thần thoại"], isStarter: true },
  { slug: "science-fiction", axis: "mainGenre", parentSlug: "fiction-narrative", labelEn: "Science Fiction", labelVi: "Khoa học viễn tưởng", keywords: ["sci-fi", "cyberpunk", "space", "future", "robot", "viễn tưởng", "tương lai"], isStarter: true },
  { slug: "adventure", axis: "mainGenre", parentSlug: "fiction-narrative", labelEn: "Adventure", labelVi: "Phiêu lưu", keywords: ["adventure", "journey", "expedition", "quest", "phiêu lưu", "thám hiểm"], isStarter: true },
  { slug: "product-promotion", axis: "mainGenre", parentSlug: "commercial-lifestyle", labelEn: "Product Promotion", labelVi: "Quảng bá sản phẩm", keywords: ["product", "promo", "launch", "sale", "offer", "unboxing", "review", "sản phẩm", "khuyến mãi"], isStarter: true },
  { slug: "lifestyle", axis: "mainGenre", parentSlug: "commercial-lifestyle", labelEn: "Lifestyle", labelVi: "Phong cách sống / Vlog", keywords: ["lifestyle", "routine", "travel", "cafe", "daily", "vlog", "đời sống"], isStarter: true },
  { slug: "asmr", axis: "mainGenre", parentSlug: "sensory-music", labelEn: "ASMR", labelVi: "ASMR & Âm thanh vi mô", keywords: ["asmr", "whisper", "tapping", "crisp sound", "thì thầm"], isStarter: true },
  { slug: "ambient", axis: "mainGenre", parentSlug: "sensory-music", labelEn: "Ambient", labelVi: "Không gian thư giãn / Lặp nền", keywords: ["ambient", "lofi", "rain", "fireplace", "study", "sleep", "thư giãn", "mưa đêm"], isStarter: true },
  { slug: "music-video", axis: "mainGenre", parentSlug: "sensory-music", labelEn: "Music Video", labelVi: "Video Âm nhạc (MV)", keywords: ["mv", "music video", "song", "chorus", "verse", "lyrics", "bài hát"], isStarter: true },
  { slug: "experimental-film", axis: "mainGenre", parentSlug: "art-experimental", labelEn: "Experimental Film", labelVi: "Phim thể nghiệm", keywords: ["experimental", "avant-garde", "abstract", "surreal", "thể nghiệm", "trừu tượng"], isStarter: true },
];

/**
 * All 17 required starter Visual Production Families (Section 5).
 */
export const STARTER_VISUAL_FAMILIES: TaxonomyCatalogueNode[] = [
  { slug: "stickman", axis: "visualProductionFamily", parentSlug: "2d-illustration", labelEn: "Stickman", labelVi: "Hoạt hình Người que (Stickman)", keywords: ["stickman", "stick figure", "người que"], isStarter: true },
  { slug: "hand-drawn", axis: "visualProductionFamily", parentSlug: "2d-illustration", labelEn: "Hand-Drawn", labelVi: "Vẽ tay / Sáp màu (Hand-Drawn)", keywords: ["hand-drawn", "crayon", "sketch", "doodle", "vẽ tay", "sáp màu"], isStarter: true },
  { slug: "whiteboard", axis: "visualProductionFamily", parentSlug: "2d-illustration", labelEn: "Whiteboard", labelVi: "Vẽ bảng trắng (Whiteboard)", keywords: ["whiteboard", "marker", "bảng trắng"], isStarter: true },
  { slug: "2d-cartoon", axis: "visualProductionFamily", parentSlug: "2d-animation", labelEn: "2D Cartoon", labelVi: "Hoạt hình 2D", keywords: ["2d cartoon", "cel", "flat animation", "hoạt hình 2d"], isStarter: true },
  { slug: "3d-cartoon", axis: "visualProductionFamily", parentSlug: "3d-cg", labelEn: "3D Cartoon", labelVi: "Hoạt hình 3D", keywords: ["3d cartoon", "pixar", "stylized 3d", "hoạt hình 3d"], isStarter: true },
  { slug: "anime", axis: "visualProductionFamily", parentSlug: "2d-animation", labelEn: "Anime", labelVi: "Hoạt hình Anime", keywords: ["anime", "manga", "cel shaded"], isStarter: true },
  { slug: "claymation", axis: "visualProductionFamily", parentSlug: "stop-motion-craft", labelEn: "Claymation", labelVi: "Hoạt hình Đất sét (Claymation)", keywords: ["clay", "claymation", "plasticine", "đất sét"], isStarter: true },
  { slug: "paper-cutout", axis: "visualProductionFamily", parentSlug: "stop-motion-craft", labelEn: "Paper Cutout", labelVi: "Cắt giấy nghệ thuật (Paper Cutout)", keywords: ["paper cutout", "collage", "papercraft", "cắt giấy"], isStarter: true },
  { slug: "watercolor", axis: "visualProductionFamily", parentSlug: "2d-illustration", labelEn: "Watercolor", labelVi: "Màu nước (Watercolor)", keywords: ["watercolor", "ink wash", "màu nước", "thủy mặc"], isStarter: true },
  { slug: "pixel-art", axis: "visualProductionFamily", parentSlug: "digital-retro", labelEn: "Pixel Art", labelVi: "Nghệ thuật Điểm ảnh (Pixel Art)", keywords: ["pixel art", "8-bit", "16-bit", "retro sprite"], isStarter: true },
  { slug: "motion-graphics", axis: "visualProductionFamily", parentSlug: "code-design", labelEn: "Motion Graphics", labelVi: "Đồ họa Chuyển động (Motion Graphics)", keywords: ["motion graphics", "infographic", "chart", "ui card"], isStarter: true },
  { slug: "kinetic-typography", axis: "visualProductionFamily", parentSlug: "code-design", labelEn: "Kinetic Typography", labelVi: "Chữ Chuyển động (Kinetic Typography)", keywords: ["kinetic typography", "bold text", "typography"], isStarter: true },
  { slug: "photorealistic", axis: "visualProductionFamily", parentSlug: "photographic", labelEn: "Photorealistic", labelVi: "Tả thực Điện ảnh (Photorealistic AI/CG)", keywords: ["photorealistic", "cinematic ai", "tả thực"], isStarter: true },
  { slug: "live-action", axis: "visualProductionFamily", parentSlug: "photographic", labelEn: "Live Action", labelVi: "Quay thật (Live Action)", keywords: ["live action", "camera footage", "filmed", "quay thật"], isStarter: true },
  { slug: "stock-footage", axis: "visualProductionFamily", parentSlug: "photographic", labelEn: "Stock Footage", labelVi: "Tư liệu Quay sẵn (Stock B-Roll)", keywords: ["stock footage", "b-roll", "pexels", "archival footage"], isStarter: true },
  { slug: "screen-recording", axis: "visualProductionFamily", parentSlug: "digital-capture", labelEn: "Screen Recording", labelVi: "Quay màn hình (Screen Recording)", keywords: ["screen recording", "screencast", "tutorial ui", "quay màn hình"], isStarter: true },
  { slug: "hybrid-media", axis: "visualProductionFamily", parentSlug: "composite", labelEn: "Hybrid Media", labelVi: "Đa chất liệu Hỗn hợp (Hybrid Media)", keywords: ["hybrid", "mixed media", "collage video", "hỗn hợp"], isStarter: true },
];

export const STARTER_AUXILIARY_NODES: TaxonomyCatalogueNode[] = [
  // Content domains
  { slug: "fiction-narrative", axis: "contentDomain", parentSlug: null, labelEn: "Fiction & Narrative Storytelling", labelVi: "Tự sự & Hư cấu", keywords: [], isStarter: true },
  { slug: "nonfiction-knowledge", axis: "contentDomain", parentSlug: null, labelEn: "Non-Fiction, Knowledge & Explainer", labelVi: "Kiến thức, Giải thích & Tài liệu", keywords: [], isStarter: true },
  { slug: "commercial-lifestyle", axis: "contentDomain", parentSlug: null, labelEn: "Commercial, Brand & Lifestyle", labelVi: "Thương mại, Sản phẩm & Đời sống", keywords: [], isStarter: true },
  { slug: "sensory-music", axis: "contentDomain", parentSlug: null, labelEn: "Music, Ambient & Sensory", labelVi: "Âm nhạc, Thư giãn & Giác quan", keywords: [], isStarter: true },
  { slug: "art-experimental", axis: "contentDomain", parentSlug: null, labelEn: "Art & Experimental Cinema", labelVi: "Nghệ thuật & Thể nghiệm", keywords: [], isStarter: true },
  // Microgenres
  { slug: "warm-paper-crayon-explainer", axis: "microgenre", parentSlug: "education", labelEn: "Warm-Paper Crayon Explainer (#F8F6EF)", labelVi: "Giải thích Sáp màu Nền giấy ấm (#F8F6EF)", keywords: [], isStarter: true },
  { slug: "monochrome-stickman-commentary", axis: "microgenre", parentSlug: "education", labelEn: "Monochrome Stickman Commentary", labelVi: "Bình luận Người que Tối giản", keywords: [], isStarter: true },
  { slug: "amber-noir-stickman-story", axis: "microgenre", parentSlug: "horror", labelEn: "Amber Noir Stickman Story", labelVi: "Truyện Người que Đêm Hổ phách", keywords: [], isStarter: true },
  { slug: "kinetic-metric-breakdown", axis: "microgenre", parentSlug: "finance", labelEn: "Kinetic Metric & Stat Breakdown", labelVi: "Phân tích Số liệu Chữ động", keywords: [], isStarter: true },
  { slug: "broll-documentary-essay", axis: "microgenre", parentSlug: "documentary", labelEn: "B-Roll Documentary Video Essay", labelVi: "Tiểu luận Video Tư liệu B-Roll", keywords: [], isStarter: true },
  { slug: "locked-camera-ambient-loop", axis: "microgenre", parentSlug: "ambient", labelEn: "Locked-Camera Seamless Ambient Loop", labelVi: "Vòng lặp Không gian Máy tĩnh", keywords: [], isStarter: true },
  // Narrative formats
  { slug: "voiceover-monologue", axis: "narrativeFormat", parentSlug: null, labelEn: "Voiceover Narrated Monologue", labelVi: "Độc thoại Thuyết minh ngoài hình", keywords: [], isStarter: true },
  { slug: "visual-text-cards", axis: "narrativeFormat", parentSlug: null, labelEn: "On-Screen Text & Visual Cards", labelVi: "Dẫn chuyện bằng Chữ & Thẻ hình", keywords: [], isStarter: true },
  { slug: "wordless-visual-parable", axis: "narrativeFormat", parentSlug: null, labelEn: "Wordless Visual Sequence", labelVi: "Tự sự Hình ảnh Không lời", keywords: [], isStarter: true },
  { slug: "multi-voice-dialogue", axis: "narrativeFormat", parentSlug: null, labelEn: "Character Dialogue Scene", labelVi: "Hội thoại Nhân vật", keywords: [], isStarter: true },
  { slug: "ambient-soundscape-loop", axis: "narrativeFormat", parentSlug: null, labelEn: "Continuous Soundscape / Loop", labelVi: "Không gian Âm thanh Liên tục", keywords: [], isStarter: true },
];

export const ALL_STARTER_TAXONOMY_NODES: TaxonomyCatalogueNode[] = [
  ...STARTER_CONTENT_GENRES,
  ...STARTER_VISUAL_FAMILIES,
  ...STARTER_AUXILIARY_NODES,
];

const RAW_FAMILY_TO_CATALOGUE: Record<string, { slug: string; labelEn: string; labelVi: string }> = {
  stickman: { slug: "stickman", labelEn: "Stickman", labelVi: "Hoạt hình Người que (Stickman)" },
  hand_drawn: { slug: "hand-drawn", labelEn: "Hand-Drawn", labelVi: "Vẽ tay / Sáp màu (Hand-Drawn)" },
  whiteboard: { slug: "whiteboard", labelEn: "Whiteboard", labelVi: "Vẽ bảng trắng (Whiteboard)" },
  cartoon_2d: { slug: "2d-cartoon", labelEn: "2D Cartoon", labelVi: "Hoạt hình 2D" },
  cartoon_3d: { slug: "3d-cartoon", labelEn: "3D Cartoon", labelVi: "Hoạt hình 3D" },
  motion_graphics: { slug: "motion-graphics", labelEn: "Motion Graphics", labelVi: "Đồ họa Chuyển động (Motion Graphics)" },
  kinetic_typography: { slug: "kinetic-typography", labelEn: "Kinetic Typography", labelVi: "Chữ Chuyển động (Kinetic Typography)" },
  photorealistic_ai: { slug: "photorealistic", labelEn: "Photorealistic", labelVi: "Tả thực Điện ảnh (Photorealistic AI/CG)" },
  live_action: { slug: "live-action", labelEn: "Live Action", labelVi: "Quay thật (Live Action)" },
  stock_footage: { slug: "stock-footage", labelEn: "Stock Footage", labelVi: "Tư liệu Quay sẵn (Stock B-Roll)" },
  screen_recording: { slug: "screen-recording", labelEn: "Screen Recording", labelVi: "Quay màn hình (Screen Recording)" },
  hybrid_media: { slug: "hybrid-media", labelEn: "Hybrid Media", labelVi: "Đa chất liệu Hỗn hợp (Hybrid Media)" },
};

function unknownLabel(rationale: string): ScoredAxisLabel {
  return {
    slug: "unknown",
    labelEn: "UNKNOWN",
    labelVi: "CHƯA XÁC ĐỊNH (UNKNOWN)",
    confidence: null,
    epistemicStatus: "UNKNOWN",
    rationale,
    isProposedNewNode: false,
  };
}

/**
 * Classifies a video across all 13 independent axes + Visual Production Families
 * without forcing a single category, preserving multi-label/hybrid styles, returning
 * UNKNOWN when signal is weak, and proposing new taxonomy nodes when warranted.
 */
export function classifyReferenceAcross13Axes(input: {
  title: string;
  mediaInfo: ReferenceAnalysisRecord["mediaInfo"];
  shots: AnalyzedShot[];
  audioSummary: ReferenceAnalysisRecord["audioSummary"];
  speech: ReferenceAnalysisRecord["speech"];
}): HierarchicalGenreClassification {
  const { title, mediaInfo, shots, audioSummary, speech } = input;
  const totalDur = Math.max(
    0.1,
    shots.reduce((acc, s) => acc + s.durationSec, 0) || mediaInfo?.durationSec || 1,
  );

  // 1. Duration-weighted visual production family distribution across all shots
  const weightedFam: Record<string, number> = {};
  const dominantShotFamilies = new Set<string>();
  for (const s of shots) {
    const w = s.durationSec / totalDur;
    if (s.topVisualFamilyConfidence >= 0.24) {
      dominantShotFamilies.add(s.topVisualFamily);
    }
    for (const [k, p] of Object.entries(s.visualFamilyProbs)) {
      weightedFam[k] = (weightedFam[k] ?? 0) + p * w;
    }
  }

  const sortedRawFams = Object.entries(weightedFam).sort((a, b) => b[1] - a[1]);
  const topRawScore = sortedRawFams[0]?.[1] ?? 0;
  const secondRawScore = sortedRawFams[1]?.[1] ?? 0;
  // Detect genuine multi-shot hybrid media (different shots use distinct production mediums!)
  const distinctMacroGroups = new Set<string>();
  for (const s of shots) {
    if (s.topVisualFamilyConfidence < 0.24) continue;
    if (["live_action", "stock_footage", "photorealistic_ai"].includes(s.topVisualFamily)) {
      distinctMacroGroups.add("photographic_or_ai");
    } else if (["stickman", "hand_drawn", "whiteboard"].includes(s.topVisualFamily)) {
      distinctMacroGroups.add("drawn_line_art");
    } else if (["motion_graphics", "kinetic_typography", "screen_recording"].includes(s.topVisualFamily)) {
      distinctMacroGroups.add("code_or_typography");
    } else if (["cartoon_2d", "cartoon_3d"].includes(s.topVisualFamily)) {
      distinctMacroGroups.add("stylized_animation");
    }
  }

  const isMultiShotHybrid = distinctMacroGroups.size >= 2;
  const isLowSignalAmbiguous =
    shots.length === 0 ||
    topRawScore < 0.22 ||
    (shots.every((s) => s.motion.opticalFlowMean < 0.04 && s.visualSemantics.luminanceContrast < 0.08) &&
      shots.every((s) => s.ocrItems.length === 0));

  const visualProductionFamilies: ScoredAxisLabel[] = [];
  if (isLowSignalAmbiguous) {
    visualProductionFamilies.push(
      unknownLabel("Insufficient visual contrast, texture, and motion cues to assign a production family reliably."),
    );
  } else {
    if (isMultiShotHybrid) {
      visualProductionFamilies.push({
        slug: "hybrid-media",
        labelEn: "Hybrid Media",
        labelVi: "Đa chất liệu Hỗn hợp (Hybrid Media)",
        confidence: Number(Math.min(0.89, 0.58 + distinctMacroGroups.size * 0.12).toFixed(3)),
        epistemicStatus: "INFERRED",
        rationale: `Detected ${distinctMacroGroups.size} distinct visual production groups across ${shots.length} shots.`,
        isProposedNewNode: false,
      });
    }
    for (const [rawKey, score] of sortedRawFams) {
      if (score < 0.14 && visualProductionFamilies.length >= 1) continue;
      if (visualProductionFamilies.length >= 4) break;
      const mapped = RAW_FAMILY_TO_CATALOGUE[rawKey];
      if (!mapped) continue;
      visualProductionFamilies.push({
        slug: mapped.slug,
        labelEn: mapped.labelEn,
        labelVi: mapped.labelVi,
        confidence: Number(Math.min(0.9, score).toFixed(3)),
        epistemicStatus: "INFERRED",
        rationale: `Duration-weighted visual-semantic & temporal probability (${(score * 100).toFixed(1)}%).`,
        isProposedNewNode: false,
      });
    }
    if (visualProductionFamilies.length === 0) {
      visualProductionFamilies.push(unknownLabel("No visual family exceeded minimum confidence floor."));
    }
  }

  // Gather textual & structural signals for content genre & domain inference
  const corpus = [
    title,
    ...shots.flatMap((s) => s.ocrItems.map((o) => o.text)),
    ...(speech?.cues.map((c) => c.text) ?? []),
  ]
    .join(" ")
    .toLowerCase();

  const totalOcrCount = shots.reduce((n, s) => n + s.ocrItems.length, 0);
  const meanDark = shots.reduce((a, s) => a + s.visualSemantics.darkGroundRatio, 0) / Math.max(1, shots.length);
  const meanWarmPaper = shots.reduce((a, s) => a + s.visualSemantics.warmPaperRatio, 0) / Math.max(1, shots.length);
  const meanSat = shots.reduce((a, s) => a + s.visualSemantics.saturationMean, 0) / Math.max(1, shots.length);
  const meanFlow = shots.reduce((a, s) => a + s.motion.opticalFlowMean, 0) / Math.max(1, shots.length);
  const cutsPerMin = shots.length > 1 ? ((shots.length - 1) / totalDur) * 60 : 0;
  const primaryFamSlug = visualProductionFamilies[0]?.slug ?? "unknown";

  // Match content genres from keyword + audiovisual structural signatures (never forcing if no signal!)
  const genreCandidates: ScoredAxisLabel[] = [];
  for (const node of STARTER_CONTENT_GENRES) {
    let kwHits = 0;
    for (const kw of node.keywords) {
      if (!kw) continue;
      const esc = kw.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "iu");
      if (re.test(corpus)) kwHits += 1;
    }
    let score = kwHits > 0 ? Math.min(0.82, 0.42 + kwHits * 0.14) : 0;
    const reasons: string[] = [];
    if (kwHits > 0) reasons.push(`Matched ${kwHits} text/caption/title keyword cue(s)`);

    // Structural audiovisual priors (probabilistic, mild)
    if (node.slug === "education" && ["stickman", "hand-drawn", "whiteboard", "kinetic-typography", "motion-graphics"].includes(primaryFamSlug)) {
      score = Math.max(score, 0.56);
      reasons.push(`Visual explainer medium (${primaryFamSlug}) strongly correlates with educational/explainer content`);
    }
    if (node.slug === "documentary" && primaryFamSlug === "stock-footage") {
      score = Math.max(score, 0.54);
      reasons.push("Multi-shot stabilized B-roll cadence aligns with documentary/essay presentation");
    }
    if (node.slug === "ambient" && shots.length <= 2 && meanFlow < 0.25 && (audioSummary?.speechBandActivityRatio ?? 0) < 0.05 && totalOcrCount === 0 && !isLowSignalAmbiguous) {
      score = Math.max(score, 0.52);
      reasons.push("Low camera/subject motion without speech or text overlays matches ambient format");
    }
    if (node.slug === "horror" && meanDark >= 0.68 && meanSat < 0.22 && totalOcrCount === 0 && !isLowSignalAmbiguous) {
      score = Math.max(score, 0.44);
      reasons.push("High dark-ratio low-key chiaroscuro palette suggests suspense/horror mood");
    }

    if (score >= 0.40) {
      genreCandidates.push({
        slug: node.slug,
        labelEn: node.labelEn,
        labelVi: node.labelVi,
        confidence: Number(score.toFixed(3)),
        epistemicStatus: "INFERRED",
        rationale: reasons.join("; "),
        isProposedNewNode: false,
      });
    }
  }
  genreCandidates.sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0));

  const mainGenreLabels =
    isLowSignalAmbiguous || genreCandidates.length === 0
      ? [unknownLabel("No deterministic text, speech, or distinctive genre motif observed; awaiting user confirmation.")]
      : genreCandidates.filter((g) => {
          const cat = STARTER_CONTENT_GENRES.find((c) => c.slug === g.slug);
          return cat?.axis === "mainGenre";
        });
  if (mainGenreLabels.length === 0 && !isLowSignalAmbiguous && genreCandidates.length > 0) {
    // Promote parent mainGenre of matched subgenre
    const subCat = STARTER_CONTENT_GENRES.find((c) => c.slug === genreCandidates[0].slug);
    const parentCat = STARTER_CONTENT_GENRES.find((c) => c.slug === subCat?.parentSlug);
    if (parentCat) {
      mainGenreLabels.push({
        slug: parentCat.slug,
        labelEn: parentCat.labelEn,
        labelVi: parentCat.labelVi,
        confidence: genreCandidates[0].confidence,
        epistemicStatus: "INFERRED",
        rationale: `Derived from matched subgenre ${genreCandidates[0].labelEn}`,
        isProposedNewNode: false,
      });
    }
  }
  const finalMainGenres =
    mainGenreLabels.length > 0
      ? mainGenreLabels.slice(0, 3)
      : [unknownLabel("Content theme cannot be inferred purely from untitled visual pixels without guessing.")];

  const matchedSubgenres = genreCandidates.filter((g) => {
    const cat = STARTER_CONTENT_GENRES.find((c) => c.slug === g.slug);
    return cat?.axis === "subgenre";
  });
  const finalSubgenres =
    matchedSubgenres.length > 0
      ? matchedSubgenres.slice(0, 3)
      : [unknownLabel("No specific subgenre markers detected; left open rather than forced.")];

  // Microgenre + Proposed New Taxonomy Node detection
  const proposedNewNodes: ProposedTaxonomyNode[] = [];
  const microgenreLabels: ScoredAxisLabel[] = [];
  if (!isLowSignalAmbiguous) {
    if (meanWarmPaper >= 0.30 && primaryFamSlug === "hand-drawn") {
      microgenreLabels.push({
        slug: "warm-paper-crayon-explainer",
        labelEn: "Warm-Paper Crayon Explainer (#F8F6EF)",
        labelVi: "Giải thích Sáp màu Nền giấy ấm (#F8F6EF)",
        confidence: 0.78,
        epistemicStatus: "INFERRED",
        rationale: `Warm paper ground (${(meanWarmPaper * 100).toFixed(0)}%) with multi-accent hand-drawn strokes.`,
        isProposedNewNode: false,
      });
    } else if (primaryFamSlug === "stickman") {
      const noir = meanDark >= 0.55;
      microgenreLabels.push({
        slug: noir ? "amber-noir-stickman-story" : "monochrome-stickman-commentary",
        labelEn: noir ? "Amber Noir Stickman Story" : "Monochrome Stickman Commentary",
        labelVi: noir ? "Truyện Người que Đêm Hổ phách" : "Bình luận Người que Tối giản",
        confidence: 0.74,
        epistemicStatus: "INFERRED",
        rationale: "High-contrast thin line figure geometry on uniform background.",
        isProposedNewNode: false,
      });
    } else if (isMultiShotHybrid) {
      const fams = Array.from(distinctMacroGroups).sort().join("-plus-");
      const propSlug = `hybrid-${fams}`.replace(/[^a-z0-9-]+/g, "-");
      proposedNewNodes.push({
        axis: "microgenre",
        proposedSlug: propSlug,
        labelEn: `Hybrid Composite (${Array.from(distinctMacroGroups).join(" + ")})`,
        labelVi: `Vi thể loại Lai ghép (${Array.from(distinctMacroGroups).join(" + ")})`,
        parentSlug: "hybrid-media",
        triggerEvidence: `Multi-modal shot sequence alternating across ${Array.from(distinctMacroGroups).join(", ")}.`,
        confidence: 0.72,
      });
      microgenreLabels.push({
        slug: propSlug,
        labelEn: `Hybrid Composite (${Array.from(distinctMacroGroups).join(" + ")})`,
        labelVi: `Vi thể loại Lai ghép (${Array.from(distinctMacroGroups).join(" + ")})`,
        confidence: 0.72,
        epistemicStatus: "INFERRED",
        rationale: "Proposed new microgenre node for observed multi-medium shot alternation.",
        isProposedNewNode: true,
      });
    }
  }
  if (microgenreLabels.length === 0) {
    microgenreLabels.push(unknownLabel("No specialized microgenre signature exceeded threshold."));
  }

  // Content domain derived from mainGenre or UNKNOWN
  const domainSet = new Map<string, ScoredAxisLabel>();
  for (const mg of finalMainGenres) {
    if (mg.slug === "unknown") continue;
    const cat = STARTER_CONTENT_GENRES.find((c) => c.slug === mg.slug);
    const dom = STARTER_AUXILIARY_NODES.find((d) => d.slug === cat?.parentSlug);
    if (dom && !domainSet.has(dom.slug)) {
      domainSet.set(dom.slug, {
        slug: dom.slug,
        labelEn: dom.labelEn,
        labelVi: dom.labelVi,
        confidence: mg.confidence,
        epistemicStatus: "INFERRED",
        rationale: `Mapped from main genre ${mg.labelEn}`,
        isProposedNewNode: false,
      });
    }
  }
  const domainLabels =
    domainSet.size > 0
      ? Array.from(domainSet.values())
      : [unknownLabel("Content domain left UNKNOWN until subject matter is confirmed.")];

  // Narrative format
  const narrativeLabels: ScoredAxisLabel[] = [];
  if (totalOcrCount >= 2) {
    narrativeLabels.push({
      slug: "visual-text-cards",
      labelEn: "On-Screen Text & Visual Cards",
      labelVi: "Dẫn chuyện bằng Chữ & Thẻ hình",
      confidence: 0.82,
      epistemicStatus: "OBSERVED",
      rationale: `Observed ${totalOcrCount} on-screen OCR text elements across shots.`,
      isProposedNewNode: false,
    });
  }
  if ((audioSummary?.speechBandActivityRatio ?? 0) >= 0.15 || (speech?.cues.length ?? 0) > 0) {
    narrativeLabels.push({
      slug: "voiceover-monologue",
      labelEn: "Voiceover Narrated Monologue",
      labelVi: "Độc thoại Thuyết minh ngoài hình",
      confidence: 0.76,
      epistemicStatus: (speech?.cues.length ?? 0) > 0 ? "OBSERVED" : "INFERRED",
      rationale: "Detected sustained speech-band vocal activity / subtitle cues.",
      isProposedNewNode: false,
    });
  }
  if (narrativeLabels.length === 0) {
    narrativeLabels.push(
      isLowSignalAmbiguous
        ? unknownLabel("Ambiguous narrative structure.")
        : {
            slug: "wordless-visual-parable",
            labelEn: "Wordless Visual Sequence",
            labelVi: "Tự sự Hình ảnh Không lời",
            confidence: 0.74,
            epistemicStatus: "OBSERVED",
            rationale: "No spoken dialogue or caption cards observed.",
            isProposedNewNode: false,
          },
    );
  }

  // Visual medium & Art style
  const visualMediumLabels = visualProductionFamilies.map((f) => ({ ...f }));
  const artStyleLabels: ScoredAxisLabel[] = isLowSignalAmbiguous
    ? [unknownLabel("Low visual contrast prevents reliable art-style attribution.")]
    : [
        ...(meanWarmPaper >= 0.28
          ? [
              {
                slug: "wax-crayon-warm-paper",
                labelEn: "Wax-Crayon Line Art on Warm Paper (#F8F6EF)",
                labelVi: "Nét Sáp màu trên Giấy trắng ấm (#F8F6EF)",
                confidence: 0.81,
                epistemicStatus: "INFERRED" as EpistemicStatus,
                rationale: `Measured ${(meanWarmPaper * 100).toFixed(0)}% warm cream paper ground.`,
                isProposedNewNode: false,
              },
            ]
          : []),
        ...(primaryFamSlug === "stickman"
          ? [
              {
                slug: "minimalist-line-figure",
                labelEn: "Minimalist High-Contrast Line Figure",
                labelVi: "Nét vẽ Nhân vật Tối giản Tương phản cao",
                confidence: 0.8,
                epistemicStatus: "INFERRED" as EpistemicStatus,
                rationale: "Thin high-contrast non-text strokes over uniform ground.",
                isProposedNewNode: false,
              },
            ]
          : []),
        ...(primaryFamSlug === "kinetic-typography" || primaryFamSlug === "motion-graphics"
          ? [
              {
                slug: "swiss-flat-vector-typography",
                labelEn: "Flat Vector & Bold Display Typography",
                labelVi: "Đồ họa Vector Phẳng & Chữ Hiển thị Đậm",
                confidence: 0.79,
                epistemicStatus: "INFERRED" as EpistemicStatus,
                rationale: "High flat-fill ratio with crisp axis-aligned geometric/text edges.",
                isProposedNewNode: false,
              },
            ]
          : []),
        ...(["live-action", "stock-footage", "photorealistic"].includes(primaryFamSlug)
          ? [
              {
                slug: "naturalistic-optical-grade",
                labelEn: "Naturalistic Optical Photography / Cinematic Grade",
                labelVi: "Quang học Tự nhiên / Chỉnh màu Điện ảnh",
                confidence: 0.75,
                epistemicStatus: "INFERRED" as EpistemicStatus,
                rationale: "Continuous tonal gradients and natural high-frequency luminance grain.",
                isProposedNewNode: false,
              },
            ]
          : []),
        ...(["2d-cartoon", "3d-cartoon"].includes(primaryFamSlug)
          ? [
              {
                slug: "stylized-saturated-illustration",
                labelEn: "Stylized Saturated Cel / CG Shading",
                labelVi: "Hoạt họa Cách điệu Bão hòa Màu cao",
                confidence: 0.76,
                epistemicStatus: "INFERRED" as EpistemicStatus,
                rationale: "High color saturation with clean noise-free stylized shading.",
                isProposedNewNode: false,
              },
            ]
          : []),
      ];
  if (artStyleLabels.length === 0) {
    artStyleLabels.push(unknownLabel("Art style inconclusive."));
  }

  // Production method (aggregates rea-video base labels probabilistically)
  const reaAgg: Record<string, number> = {};
  for (const s of shots) {
    const w = s.durationSec / totalDur;
    reaAgg[s.reaBaseLabel] = (reaAgg[s.reaBaseLabel] ?? 0) + s.reaBaseConfidence * w;
  }
  const prodMethodLabels: ScoredAxisLabel[] = isLowSignalAmbiguous
    ? [unknownLabel("Insufficient inter-frame and texture signal to determine production pipeline.")]
    : Object.entries(reaAgg)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([lbl, score]) => ({
          slug: lbl.replace(/_/g, "-"),
          labelEn: `rea-video: ${lbl}`,
          labelVi: `Phương thức: ${lbl}`,
          confidence: Number(Math.min(0.9, Math.max(0.35, score)).toFixed(3)),
          epistemicStatus: "INFERRED" as EpistemicStatus,
          rationale: "Probabilistic forensic estimate; original authoring tool/model is not claimed without metadata.",
          isProposedNewNode: false,
        }));

  // Motion technique
  const meanStepped = shots.reduce((a, s) => a + s.motion.steppedCadenceRatio, 0) / Math.max(1, shots.length);
  const maxKb = Math.max(0, ...shots.map((s) => s.motion.kenBurnsScore));
  const motionLabels: ScoredAxisLabel[] = [];
  if (maxKb >= 0.42) {
    motionLabels.push({
      slug: "rigid-2d-pan-zoom",
      labelEn: "2D Planar Pan / Ken Burns Transform",
      labelVi: "Chuyển động Phẳng Pan/Zoom (Ken Burns)",
      confidence: 0.84,
      epistemicStatus: "MEASURED",
      rationale: `Measured rigid planar transform score ${maxKb.toFixed(2)}.`,
      isProposedNewNode: false,
    });
  }
  if (meanStepped >= 0.25 && meanFlow >= 0.04) {
    motionLabels.push({
      slug: "stepped-on-twos-pose",
      labelEn: "Stepped Pose-to-Pose / On-Twos Cadence",
      labelVi: "Diễn hoạt Nhịp ngắt (On-Twos / Pose-to-Pose)",
      confidence: 0.77,
      epistemicStatus: "MEASURED",
      rationale: `Measured ${(meanStepped * 100).toFixed(0)}% held frame pairs alongside active pose transitions.`,
      isProposedNewNode: false,
    });
  }
  if (meanFlow >= 0.25) {
    motionLabels.push({
      slug: "continuous-fluid-motion",
      labelEn: "Continuous Per-Frame Motion",
      labelVi: "Chuyển động Liên tục Từng khung hình",
      confidence: 0.81,
      epistemicStatus: "MEASURED",
      rationale: `Measured mean dense optical flow ${meanFlow.toFixed(2)} px/frame.`,
      isProposedNewNode: false,
    });
  }
  if (motionLabels.length === 0) {
    motionLabels.push({
      slug: "minimal-static-hold",
      labelEn: "Static Hold / Micro-Motion",
      labelVi: "Khung hình Tĩnh / Vi chuyển động",
      confidence: 0.85,
      epistemicStatus: "MEASURED",
      rationale: `Measured near-zero optical flow (${meanFlow.toFixed(3)} px/frame).`,
      isProposedNewNode: false,
    });
  }

  // Camera grammar
  const camSet = new Set(shots.map((s) => s.cameraMove || "static"));
  const cameraLabels: ScoredAxisLabel[] = Array.from(camSet)
    .slice(0, 3)
    .map((cm) => ({
      slug: `camera-${cm.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`,
      labelEn: cm === "static" ? "Locked Static Tripod / Canvas" : `Camera Trajectory: ${cm}`,
      labelVi: cm === "static" ? "Khung máy Cố định (Locked Frame)" : `Chuyển động máy: ${cm}`,
      confidence: 0.82,
      epistemicStatus: "MEASURED",
      rationale: "Measured directly from inter-frame background homography.",
      isProposedNewNode: false,
    }));

  // Editing grammar
  const editingLabels: ScoredAxisLabel[] = [
    cutsPerMin >= 22
      ? {
          slug: "rapid-hook-montage",
          labelEn: "Rapid Montage Cutting (>= 22 cuts/min)",
          labelVi: "Dựng Montage Nhịp nhanh (>= 22 cắt/phút)",
          confidence: 0.88,
          epistemicStatus: "MEASURED",
          rationale: `Measured ${cutsPerMin.toFixed(1)} cuts/min across ${shots.length} shots.`,
          isProposedNewNode: false,
        }
      : cutsPerMin >= 8
        ? {
            slug: "measured-beat-cutting",
            labelEn: "Measured Narrative Beat Cutting (8–22 cuts/min)",
            labelVi: "Dựng theo Nhịp Ý / Câu chuyện (8–22 cắt/phút)",
            confidence: 0.88,
            epistemicStatus: "MEASURED",
            rationale: `Measured ${cutsPerMin.toFixed(1)} cuts/min.`,
            isProposedNewNode: false,
          }
        : {
            slug: "long-take-continuous",
            labelEn: "Long-Take / Continuous Hold (< 8 cuts/min)",
            labelVi: "Cú máy Dài / Giữ nhịp Chậm (< 8 cắt/phút)",
            confidence: 0.88,
            epistemicStatus: "MEASURED",
            rationale: `Measured ${cutsPerMin.toFixed(1)} cuts/min.`,
            isProposedNewNode: false,
          },
  ];

  // Audio treatment
  const audioLabels: ScoredAxisLabel[] = !audioSummary?.hasAudio
    ? [
        {
          slug: "silent-visual-track",
          labelEn: "Silent / Muted Track",
          labelVi: "Không có Kênh Âm thanh",
          confidence: 1,
          epistemicStatus: "OBSERVED",
          rationale: "FFprobe confirmed no audio stream present.",
          isProposedNewNode: false,
        },
      ]
    : audioSummary.silenceRatio >= 0.85
      ? [
          {
            slug: "near-silent-minimal",
            labelEn: "Near-Silent / Sparse Room Tone",
            labelVi: "Âm thanh Tối giản / Gần như Tĩnh lặng",
            confidence: 0.86,
            epistemicStatus: "MEASURED",
            rationale: `Measured ${(audioSummary.silenceRatio * 100).toFixed(0)}% silence frames.`,
            isProposedNewNode: false,
          },
        ]
      : [
          ...(audioSummary.speechBandActivityRatio >= 0.15
            ? [
                {
                  slug: "voice-led-mix",
                  labelEn: "Voice-Led Narration / Dialogue Mix",
                  labelVi: "Bản phối Giọng đọc Chủ đạo",
                  confidence: 0.78,
                  epistemicStatus: "MEASURED" as EpistemicStatus,
                  rationale: `Measured ${(audioSummary.speechBandActivityRatio * 100).toFixed(0)}% vocal-band activity.`,
                  isProposedNewNode: false,
                },
              ]
            : [
                {
                  slug: "music-or-ambience-bed",
                  labelEn: "Music / Ambience Soundscape Bed",
                  labelVi: "Nhạc nền / Âm thanh Không gian Chủ đạo",
                  confidence: 0.79,
                  epistemicStatus: "MEASURED" as EpistemicStatus,
                  rationale: `Active audio (${audioSummary.integratedLufs ?? -20} LUFS) without dominant speech-formant modulation.`,
                  isProposedNewNode: false,
                },
              ]),
          ...(audioSummary.cutAlignedTransients >= 1
            ? [
                {
                  slug: "cut-synced-sfx-accents",
                  labelEn: "Cut-Synchronized SFX / Beat Accents",
                  labelVi: "Hiệu ứng Âm thanh Khớp Điểm cắt",
                  confidence: 0.76,
                  epistemicStatus: "MEASURED" as EpistemicStatus,
                  rationale: `Measured ${audioSummary.cutAlignedTransients} transient peak(s) within ±160ms of shot cuts.`,
                  isProposedNewNode: false,
                },
              ]
            : []),
        ];

  // Target platform
  const ar = mediaInfo?.aspectRatio ?? "9:16";
  const platformLabels: ScoredAxisLabel[] =
    ar === "9:16"
      ? [
          {
            slug: "short-form-vertical-platforms",
            labelEn: "TikTok / YouTube Shorts / Reels (9:16 Vertical)",
            labelVi: "TikTok / YouTube Shorts / Reels (Dọc 9:16)",
            confidence: 0.9,
            epistemicStatus: "OBSERVED",
            rationale: `Observed vertical ${mediaInfo?.width}x${mediaInfo?.height} (9:16) framing.`,
            isProposedNewNode: false,
          },
        ]
      : ar === "16:9"
        ? [
            {
              slug: "widescreen-youtube-cinema",
              labelEn: "YouTube Long-Form / Widescreen Cinema (16:9)",
              labelVi: "YouTube Ngang / Điện ảnh Màn ảnh rộng (16:9)",
              confidence: 0.9,
              epistemicStatus: "OBSERVED",
              rationale: `Observed horizontal ${mediaInfo?.width}x${mediaInfo?.height} (16:9) framing.`,
              isProposedNewNode: false,
            },
          ]
        : [
            {
              slug: "square-social-feed",
              labelEn: "Social Feed Square (1:1)",
              labelVi: "Bảng tin Vuông (1:1)",
              confidence: 0.88,
              epistemicStatus: "OBSERVED",
              rationale: `Observed square ${mediaInfo?.width}x${mediaInfo?.height} framing.`,
              isProposedNewNode: false,
            },
          ];

  const makeAxis = (axis: TaxonomyAxis, labels: ScoredAxisLabel[]): AxisClassification => {
    const activeValid = labels.filter((l) => l.slug !== "unknown");
    return {
      axis,
      labels,
      isHybrid: activeValid.length >= 2,
      epistemicStatus: labels[0]?.epistemicStatus ?? "UNKNOWN",
    };
  };

  const axes: Record<TaxonomyAxis, AxisClassification> = {
    contentDomain: makeAxis("contentDomain", domainLabels),
    mainGenre: makeAxis("mainGenre", finalMainGenres),
    subgenre: makeAxis("subgenre", finalSubgenres),
    microgenre: makeAxis("microgenre", microgenreLabels),
    narrativeFormat: makeAxis("narrativeFormat", narrativeLabels),
    visualMedium: makeAxis("visualMedium", visualMediumLabels),
    artStyle: makeAxis("artStyle", artStyleLabels),
    productionMethod: makeAxis("productionMethod", prodMethodLabels),
    motionTechnique: makeAxis("motionTechnique", motionLabels),
    cameraGrammar: makeAxis("cameraGrammar", cameraLabels),
    editingGrammar: makeAxis("editingGrammar", editingLabels),
    audioTreatment: makeAxis("audioTreatment", audioLabels),
    targetPlatform: makeAxis("targetPlatform", platformLabels),
  };

  const isHybridStyle =
    isMultiShotHybrid ||
    (!isLowSignalAmbiguous && secondRawScore >= 0.24 && topRawScore - secondRawScore <= 0.22) ||
    Object.values(axes).filter((a) => a.isHybrid).length >= 3;

  const hybridSummary = isLowSignalAmbiguous
    ? "Ambiguous / low-signal reference: primary visual and genre axes left UNKNOWN pending user confirmation."
    : isHybridStyle
      ? `Hybrid multi-label profile combining ${visualProductionFamilies.map((f) => f.labelEn).join(" + ")}.`
      : `Cohesive single-medium profile led by ${visualProductionFamilies[0]?.labelEn ?? "UNKNOWN"}.`;

  return {
    axes,
    visualProductionFamilies,
    isHybridStyle,
    hybridSummary,
    proposedNewNodes,
    lastEditedByUserAt: null,
  };
}

export function getAllTaxonomyOptionsByAxis(): Record<string, { slug: string; labelEn: string; labelVi: string }[]> {
  const out: Record<string, { slug: string; labelEn: string; labelVi: string }[]> = {};
  for (const ax of TAXONOMY_AXES) out[ax] = [];
  out.visualProductionFamily = [];

  for (const node of ALL_STARTER_TAXONOMY_NODES) {
    out[node.axis] ??= [];
    out[node.axis].push({ slug: node.slug, labelEn: node.labelEn, labelVi: node.labelVi });
  }
  return out;
}
