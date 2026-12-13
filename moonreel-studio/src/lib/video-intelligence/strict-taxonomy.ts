/**
 * STRICT MULTI-AXIS TAXONOMY GRAPH
 *
 * Core Invariants:
 *  1. NEVER conflate Visual Medium / Microstyle with Content Genre / Subgenre:
 *     - Stickman (`tax:medium:stickman-2d`) is NOT a substitute for Finance (`tax:genre:finance`) or Education.
 *     - Cinematic (`tax:medium:photorealistic-ai-video` / `tax:medium:live-action-video`) is NOT a substitute for Horror (`tax:genre:horror`).
 *     - Drama (`tax:genre:drama`) is NOT automatically equivalent to Horror (`tax:genre:horror`).
 *  2. Stable canonical taxonomy IDs (`tax:genre:*`, `tax:subgenre:*`, `tax:microgenre:*`, `tax:medium:*`, `tax:microstyle:*`, `tax:format:*`).
 *  3. Explicit parent-child hierarchy and explicitly approved compatibility edges only.
 *  4. ZERO broad substring matching (`.includes()`) to establish semantic equivalence.
 */
import { db } from "@/db";
import { viTaxonomyCompatibilityEdges } from "@/db/schema-deep-intelligence";

export const STRICT_TAXONOMY_AXIS_KINDS = [
  "CONTENT_GENRE",
  "CONTENT_SUBGENRE",
  "CONTENT_MICROGENRE",
  "NARRATIVE_FORMAT",
  "VISUAL_MEDIUM",
  "VISUAL_MICROSTYLE",
] as const;
export type StrictTaxonomyAxisKind = (typeof STRICT_TAXONOMY_AXIS_KINDS)[number];

export interface CanonicalTaxonomyNode {
  id: string;
  slug: string;
  axis: StrictTaxonomyAxisKind;
  parentId: string | null;
  labelEn: string;
  labelVi: string;
  /** Exact normalized aliases only — NEVER matched via substring `.includes()`! */
  exactAliases: string[];
  isAbstentionNode?: boolean;
}

export interface ApprovedCompatibilityEdge {
  sourceNodeId: string;
  sourceAxis: StrictTaxonomyAxisKind;
  targetNodeId: string;
  targetAxis: StrictTaxonomyAxisKind;
  relationType: "PARENT_OF" | "COMPATIBLE_CONTENT_GENRE";
  scoreRatio: number;
  rationale: string;
}

export const CANONICAL_CONTENT_GENRE_NODES: CanonicalTaxonomyNode[] = [
  {
    id: "tax:genre:unknown",
    slug: "unknown",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Unknown / Abstained Content Genre",
    labelVi: "Chưa xác định / Từ chối đoán thể loại",
    exactAliases: ["unknown", "abstained", "undetermined"],
    isAbstentionNode: true,
  },
  {
    id: "tax:genre:horror",
    slug: "horror",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Horror",
    labelVi: "Kinh dị",
    exactAliases: ["horror", "horror_folklore", "supernatural-horror"],
  },
  {
    id: "tax:genre:mystery",
    slug: "mystery",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Mystery",
    labelVi: "Bí ẩn / Trinh thám",
    exactAliases: ["mystery", "detective-mystery", "mystery_thriller"],
  },
  {
    id: "tax:genre:thriller",
    slug: "thriller",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Thriller",
    labelVi: "Giật gân / Sinh tồn",
    exactAliases: ["thriller", "suspense-thriller"],
  },
  {
    id: "tax:genre:drama",
    slug: "drama",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Drama",
    labelVi: "Chính kịch / Tâm lý đời sống",
    exactAliases: ["drama", "dramatic_storytelling", "human-drama"],
  },
  {
    id: "tax:genre:comedy",
    slug: "comedy",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Comedy",
    labelVi: "Hài hước / Châm biếm",
    exactAliases: ["comedy", "comedy_satire", "humor"],
  },
  {
    id: "tax:genre:finance",
    slug: "finance",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Finance & Economics",
    labelVi: "Tài chính & Kinh tế",
    exactAliases: ["finance", "economics", "finance_business"],
  },
  {
    id: "tax:genre:business",
    slug: "business",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Business & Strategy",
    labelVi: "Kinh doanh & Chiến lược",
    exactAliases: ["business", "corporate-strategy"],
  },
  {
    id: "tax:genre:technology",
    slug: "technology",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Technology & Software",
    labelVi: "Công nghệ & Phần mềm",
    exactAliases: ["technology", "tech", "ai-technology"],
  },
  {
    id: "tax:genre:education",
    slug: "education",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Education & Explainer",
    labelVi: "Giáo dục & Giải thích",
    exactAliases: ["education", "educational_explainer", "explainer"],
  },
  {
    id: "tax:genre:science",
    slug: "science",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Science",
    labelVi: "Khoa học tự nhiên",
    exactAliases: ["science", "popular-science"],
  },
  {
    id: "tax:genre:documentary",
    slug: "documentary",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Documentary & History",
    labelVi: "Tài liệu & Lịch sử",
    exactAliases: ["documentary", "history-documentary"],
  },
  {
    id: "tax:genre:fantasy",
    slug: "fantasy",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Fantasy & Mythology",
    labelVi: "Kỳ ảo & Thần thoại",
    exactAliases: ["fantasy", "mythology"],
  },
  {
    id: "tax:genre:adventure",
    slug: "adventure",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Adventure",
    labelVi: "Phiêu lưu",
    exactAliases: ["adventure"],
  },
  {
    id: "tax:genre:product-promotion",
    slug: "product-promotion",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Product Promotion & Commerce",
    labelVi: "Quảng bá Sản phẩm & Thương mại",
    exactAliases: ["product-promotion", "ecommerce-demo", "commercial-promo"],
  },
  {
    id: "tax:genre:lifestyle",
    slug: "lifestyle",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Lifestyle & Everyday Routine",
    labelVi: "Phong cách sống & Đời thường",
    exactAliases: ["lifestyle", "vlog"],
  },
  {
    id: "tax:genre:music-video",
    slug: "music-video",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Music Video (MV)",
    labelVi: "Video Âm nhạc (MV)",
    exactAliases: ["music-video", "mv", "song-mv"],
  },
  {
    id: "tax:genre:ambient",
    slug: "ambient",
    axis: "CONTENT_GENRE",
    parentId: null,
    labelEn: "Ambient & Relaxation",
    labelVi: "Không gian Thư giãn",
    exactAliases: ["ambient", "ambient_visual"],
  },
];

export const CANONICAL_SUBGENRE_NODES: CanonicalTaxonomyNode[] = [
  {
    id: "tax:subgenre:unknown",
    slug: "unknown",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:unknown",
    labelEn: "Unknown / Abstained Subgenre",
    labelVi: "Chưa xác định tiểu thể loại",
    exactAliases: ["unknown-subgenre"],
    isAbstentionNode: true,
  },
  {
    id: "tax:subgenre:folk-horror",
    slug: "folk-horror",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:horror",
    labelEn: "Folk Horror",
    labelVi: "Kinh dị dân gian",
    exactAliases: ["folk-horror", "folklore-horror"],
  },
  {
    id: "tax:subgenre:analog-horror",
    slug: "analog-horror",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:horror",
    labelEn: "Analog Broadcast Horror",
    labelVi: "Kinh dị phát sóng Analog",
    exactAliases: ["analog-horror", "broadcast-horror"],
  },
  {
    id: "tax:subgenre:urban-supernatural",
    slug: "urban-supernatural",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:horror",
    labelEn: "Urban Rules & Night-Shift Supernatural",
    labelVi: "Linh dị quy tắc ca đêm đô thị",
    exactAliases: ["urban-supernatural", "rules-horror"],
  },
  {
    id: "tax:subgenre:psychological-horror",
    slug: "psychological-horror",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:horror",
    labelEn: "Psychological & Curse Horror",
    labelVi: "Kinh dị tâm lý & định mệnh",
    exactAliases: ["psychological-horror"],
  },
  {
    id: "tax:subgenre:survival-suspense",
    slug: "survival-suspense",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:thriller",
    labelEn: "Survival Suspense",
    labelVi: "Giật gân sinh tồn",
    exactAliases: ["survival-suspense"],
  },
  {
    id: "tax:subgenre:macro-economics-parable",
    slug: "macro-economics-parable",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:finance",
    labelEn: "Macroeconomics & Price Dynamics",
    labelVi: "Kinh tế vĩ mô & biến động giá",
    exactAliases: ["macro-economics-parable", "deflation-inflation"],
  },
  {
    id: "tax:subgenre:corporate-capex-analysis",
    slug: "corporate-capex-analysis",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:finance",
    labelEn: "Market CapEx & Financial Breakdown",
    labelVi: "Phân tích vốn đầu tư & tài chính doanh nghiệp",
    exactAliases: ["corporate-capex-analysis", "wall-street-analysis"],
  },
  {
    id: "tax:subgenre:ai-software-diagnostic",
    slug: "ai-software-diagnostic",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:technology",
    labelEn: "AI Tooling & Software Workflow",
    labelVi: "Công cụ AI & quy trình phần mềm",
    exactAliases: ["ai-software-diagnostic", "tech-deployment"],
  },
  {
    id: "tax:subgenre:animal-behavior-explainer",
    slug: "animal-behavior-explainer",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:education",
    labelEn: "Animal & Behavioral Psychology Explainer",
    labelVi: "Giải thích tập tính & tâm lý học hành vi",
    exactAliases: ["animal-behavior-explainer"],
  },
  {
    id: "tax:subgenre:creator-psychology-coaching",
    slug: "creator-psychology-coaching",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:education",
    labelEn: "Creator Skills & Mindset Coaching",
    labelVi: "Hướng dẫn kỹ năng & tư duy thực hành",
    exactAliases: ["creator-psychology-coaching", "self-improvement-explainer"],
  },
  {
    id: "tax:subgenre:food-chemistry-explainer",
    slug: "food-chemistry-explainer",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:science",
    labelEn: "Everyday Chemistry & Mechanism Explainer",
    labelVi: "Giải thích cơ chế khoa học đời sống",
    exactAliases: ["food-chemistry-explainer"],
  },
  {
    id: "tax:subgenre:historical-storytelling",
    slug: "historical-storytelling",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:documentary",
    labelEn: "Historical Era & Cultural Storytelling",
    labelVi: "Kể chuyện lịch sử & văn hóa cổ đại",
    exactAliases: ["historical-storytelling"],
  },
  {
    id: "tax:subgenre:mythological-fable",
    slug: "mythological-fable",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:fantasy",
    labelEn: "Ancient Mythological Parable",
    labelVi: "Ngụ ngôn thần thoại cổ đại",
    exactAliases: ["mythological-fable"],
  },
  {
    id: "tax:subgenre:life-choice-parable",
    slug: "life-choice-parable",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:drama",
    labelEn: "Reflective Life-Choice & Empathy Parable",
    labelVi: "Tự sự chiêm nghiệm lựa chọn cuộc sống",
    exactAliases: ["life-choice-parable", "emotional-reflection"],
  },
  {
    id: "tax:subgenre:social-satire-anecdote",
    slug: "social-satire-anecdote",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:comedy",
    labelEn: "Social Satire & Humorous Anecdote",
    labelVi: "Giai thoại hài châm biếm",
    exactAliases: ["social-satire-anecdote"],
  },
  {
    id: "tax:subgenre:hands-on-product-demo",
    slug: "hands-on-product-demo",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:product-promotion",
    labelEn: "Hands-On Product & SaaS Demo",
    labelVi: "Trình diễn tính năng sản phẩm thực tế",
    exactAliases: ["hands-on-product-demo"],
  },
  {
    id: "tax:subgenre:immersive-unboxing-haul",
    slug: "immersive-unboxing-haul",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:product-promotion",
    labelEn: "Immersive Overhead Unboxing",
    labelVi: "Đập hộp trải nghiệm sản phẩm",
    exactAliases: ["immersive-unboxing-haul"],
  },
  {
    id: "tax:subgenre:fashion-wardrobe-showcase",
    slug: "fashion-wardrobe-showcase",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:lifestyle",
    labelEn: "Wardrobe & Everyday Routine Vignette",
    labelVi: "Biến hóa trang phục & nhịp sống thường ngày",
    exactAliases: ["fashion-wardrobe-showcase", "daily-habit-vignette"],
  },
  {
    id: "tax:subgenre:historical-rap-mv",
    slug: "historical-rap-mv",
    axis: "CONTENT_SUBGENRE",
    parentId: "tax:genre:music-video",
    labelEn: "Narrative Historical Rap MV",
    labelVi: "MV Rap tự sự lịch sử",
    exactAliases: ["historical-rap-mv"],
  },
];

export const CANONICAL_VISUAL_MEDIUM_NODES: CanonicalTaxonomyNode[] = [
  {
    id: "tax:medium:unknown",
    slug: "unknown",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Unknown / Unclassified Visual Medium",
    labelVi: "Chưa xác định chất liệu thị giác",
    exactAliases: ["unknown-medium"],
    isAbstentionNode: true,
  },
  {
    id: "tax:medium:stickman-2d",
    slug: "stickman",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "2D Stickman & Character Line Animation",
    labelVi: "Hoạt hình Người que 2D (Stickman)",
    exactAliases: ["stickman", "stickman-2d", "2d-stickman"],
  },
  {
    id: "tax:medium:hand-drawn-illustration",
    slug: "hand-drawn",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "2D Hand-Drawn & Crayon Illustration",
    labelVi: "Minh họa Vẽ tay & Sáp màu 2D",
    exactAliases: ["hand-drawn", "hand_drawn", "crayon-doodle"],
  },
  {
    id: "tax:medium:whiteboard-sketch",
    slug: "whiteboard",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Progressive Whiteboard Line Sketch",
    labelVi: "Vẽ nét tiến trình Bảng trắng (Whiteboard)",
    exactAliases: ["whiteboard", "whiteboard-sketch"],
  },
  {
    id: "tax:medium:2d-cartoon",
    slug: "2d-cartoon",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "2D Stylized Cel Cartoon",
    labelVi: "Hoạt hình 2D Đổ bóng Cel",
    exactAliases: ["2d-cartoon", "cartoon_2d", "2d-animation", "anime"],
  },
  {
    id: "tax:medium:3d-cg-animation",
    slug: "3d-cartoon",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "3D Stylized / Voxel CG Animation",
    labelVi: "Hoạt hình Đồ họa 3D",
    exactAliases: ["3d-cartoon", "cartoon_3d", "3d-cg"],
  },
  {
    id: "tax:medium:pixel-art-animation",
    slug: "pixel-art",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Pixel Art Sprite Animation",
    labelVi: "Hoạt hình Điểm ảnh (Pixel Art)",
    exactAliases: ["pixel-art", "pixel-animation"],
  },
  {
    id: "tax:medium:paper-cutout-craft",
    slug: "paper-cutout",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Layered Paper-Cutout & Watercolor Craft",
    labelVi: "Hoạt hình Cắt giấy & Màu nước phân lớp",
    exactAliases: ["paper-cutout", "watercolor"],
  },
  {
    id: "tax:medium:code-motion-graphics",
    slug: "motion-graphics",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Deterministic Code & UI Motion Graphics",
    labelVi: "Đồ họa Chuyển động Giao diện / Mã lệnh",
    exactAliases: ["motion-graphics", "motion_graphics", "kinetic-typography", "screen-recording", "data_motion_graphics"],
  },
  {
    id: "tax:medium:live-action-video",
    slug: "live-action",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Live-Action Camera Footage",
    labelVi: "Quay thực tế (Live Action)",
    exactAliases: ["live-action", "live_action", "stock-footage", "stock_footage"],
  },
  {
    id: "tax:medium:photorealistic-ai-video",
    slug: "photorealistic",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Photorealistic / Cinematic AI Video",
    labelVi: "Video Điện ảnh / Tả thực AI",
    exactAliases: ["photorealistic", "photorealistic_ai", "cinematic", "cinematic-ai"],
  },
  {
    id: "tax:medium:hybrid-mixed-media",
    slug: "hybrid-media",
    axis: "VISUAL_MEDIUM",
    parentId: null,
    labelEn: "Hybrid Multi-Layer Mixed Media",
    labelVi: "Đa chất liệu Kết hợp (Hybrid Media)",
    exactAliases: ["hybrid-media", "hybrid_media"],
  },
];

export const CANONICAL_NARRATIVE_FORMAT_NODES: CanonicalTaxonomyNode[] = [
  {
    id: "tax:format:voiceover-monologue",
    slug: "voiceover-monologue",
    axis: "NARRATIVE_FORMAT",
    parentId: null,
    labelEn: "Voiceover Narrated Monologue",
    labelVi: "Độc thoại thuyết minh ngoài hình",
    exactAliases: ["voiceover-monologue"],
  },
  {
    id: "tax:format:multi-character-dialogue",
    slug: "multi-character-dialogue",
    axis: "NARRATIVE_FORMAT",
    parentId: null,
    labelEn: "Two-Role / Multi-Character Dialogue",
    labelVi: "Đối thoại nhiều nhân vật",
    exactAliases: ["multi-character-dialogue", "multi-voice-dialogue"],
  },
  {
    id: "tax:format:caption-paced-silent-demo",
    slug: "caption-paced-silent-demo",
    axis: "NARRATIVE_FORMAT",
    parentId: null,
    labelEn: "Caption & Foley Paced Demonstration (No Voiceover)",
    labelVi: "Trình diễn dẫn nhịp bằng phụ đề & âm thanh hiện trường",
    exactAliases: ["caption-paced-silent-demo", "visual-text-cards"],
  },
  {
    id: "tax:format:lyrical-musical-performance",
    slug: "lyrical-musical-performance",
    axis: "NARRATIVE_FORMAT",
    parentId: null,
    labelEn: "Beat-Synced Lyrical Musical Performance",
    labelVi: "Trình diễn ca từ theo nhịp nhạc",
    exactAliases: ["lyrical-musical-performance"],
  },
  {
    id: "tax:format:wordless-visual-sequence",
    slug: "wordless-visual-sequence",
    axis: "NARRATIVE_FORMAT",
    parentId: null,
    labelEn: "Wordless Visual Sequence",
    labelVi: "Chuỗi hình ảnh tự sự không lời",
    exactAliases: ["wordless-visual-sequence", "wordless-visual-parable"],
  },
];

/**
 * Explicitly approved content-genre compatibility edges.
 *
 * Notice what is STRICTLY FORBIDDEN and ABSENT:
 *  - NO visual medium (`stickman`, `hand-drawn`, `cinematic`, `photorealistic`) is EVER compatible with a content genre!
 *  - `tax:genre:drama` is NOT compatible with `tax:genre:horror`!
 *  - `tax:genre:education` is NOT compatible with `tax:genre:finance` unless an explicit business/finance edge exists!
 */
export const EXPLICIT_APPROVED_COMPATIBILITY_EDGES: ApprovedCompatibilityEdge[] = [
  // Parent-child hierarchy edges
  ...CANONICAL_SUBGENRE_NODES.filter((n) => n.parentId && !n.isAbstentionNode).map((sub) => ({
    sourceNodeId: sub.parentId!,
    sourceAxis: "CONTENT_GENRE" as const,
    targetNodeId: sub.id,
    targetAxis: "CONTENT_SUBGENRE" as const,
    relationType: "PARENT_OF" as const,
    scoreRatio: 0.96,
    rationale: `${sub.id} is a formal child subgenre of ${sub.parentId}.`,
  })),
  // Narrowly scoped, owner-approved closely adjacent content-genre pairs ONLY:
  {
    sourceNodeId: "tax:genre:finance",
    sourceAxis: "CONTENT_GENRE",
    targetNodeId: "tax:genre:business",
    targetAxis: "CONTENT_GENRE",
    relationType: "COMPATIBLE_CONTENT_GENRE",
    scoreRatio: 0.88,
    rationale: "Corporate CapEx, market unit economics, and financial strategy legitimately span Finance and Business.",
  },
  {
    sourceNodeId: "tax:genre:business",
    sourceAxis: "CONTENT_GENRE",
    targetNodeId: "tax:genre:finance",
    targetAxis: "CONTENT_GENRE",
    relationType: "COMPATIBLE_CONTENT_GENRE",
    scoreRatio: 0.88,
    rationale: "Symmetric approved Business <-> Finance content compatibility.",
  },
  {
    sourceNodeId: "tax:genre:science",
    sourceAxis: "CONTENT_GENRE",
    targetNodeId: "tax:genre:education",
    targetAxis: "CONTENT_GENRE",
    relationType: "COMPATIBLE_CONTENT_GENRE",
    scoreRatio: 0.88,
    rationale: "Popular science mechanism explainers share instructional structure with Education.",
  },
  {
    sourceNodeId: "tax:genre:education",
    sourceAxis: "CONTENT_GENRE",
    targetNodeId: "tax:genre:science",
    targetAxis: "CONTENT_GENRE",
    relationType: "COMPATIBLE_CONTENT_GENRE",
    scoreRatio: 0.88,
    rationale: "Symmetric approved Education <-> Science content compatibility.",
  },
];

const ALL_STATIC_NODES: CanonicalTaxonomyNode[] = [
  ...CANONICAL_CONTENT_GENRE_NODES,
  ...CANONICAL_SUBGENRE_NODES,
  ...CANONICAL_VISUAL_MEDIUM_NODES,
  ...CANONICAL_NARRATIVE_FORMAT_NODES,
];

const gTax = globalThis as unknown as { __moonreelCustomNodes?: Map<string, CanonicalTaxonomyNode> };
const runtimeCustomNodes = (gTax.__moonreelCustomNodes ??= new Map<string, CanonicalTaxonomyNode>());

export function registerRuntimeApprovedTaxonomyNode(node: CanonicalTaxonomyNode): void {
  runtimeCustomNodes.set(node.id, node);
}

export function listAllCanonicalTaxonomyNodes(): CanonicalTaxonomyNode[] {
  return [...ALL_STATIC_NODES, ...runtimeCustomNodes.values()];
}

/**
 * Exact ID / exact normalized token resolver.
 * NEVER uses `.includes()` or regex substring matching!
 */
export function resolveCanonicalTaxonomyNode(
  rawIdOrSlug: string | null | undefined,
  restrictToAxes?: StrictTaxonomyAxisKind[],
): CanonicalTaxonomyNode | null {
  if (!rawIdOrSlug) return null;
  const norm = rawIdOrSlug.trim().toLowerCase();
  if (!norm) return null;

  const candidates = listAllCanonicalTaxonomyNodes().filter(
    (n) => !restrictToAxes || restrictToAxes.includes(n.axis),
  );

  for (const node of candidates) {
    if (node.id.toLowerCase() === norm || node.slug.toLowerCase() === norm) {
      return node;
    }
    if (node.exactAliases.some((a) => a.toLowerCase() === norm)) {
      return node;
    }
  }
  return null;
}

export interface TaxonomyCompatibilityVerdict {
  compatible: boolean;
  relation:
    | "EXACT_CANONICAL_MATCH"
    | "CHILD_SUBGENRE_OF_EXPECTED"
    | "PARENT_GENRE_OF_EXPECTED"
    | "APPROVED_COMPATIBLE_EDGE"
    | "CROSS_AXIS_MEDIUM_GENRE_CONFLATION"
    | "ABSTAINED_UNKNOWN_GENRE"
    | "UNRECOGNIZED_TAXONOMY_TOKEN"
    | "INCOMPATIBLE_CONTENT_GENRES";
  scoreRatio: number;
  expectedNode: CanonicalTaxonomyNode | null;
  actualNode: CanonicalTaxonomyNode | null;
  explanation: string;
}

/**
 * Evaluates whether `actualGenreOrToken` satisfies `expectedGenreOrToken` along the CONTENT axis.
 *
 * Strictly rejects:
 *  - Visual medium tokens passed as genres (e.g., `stickman` for `finance`, `cinematic` for `horror`)
 *  - Unapproved sibling genres (e.g., `drama` for `horror`, `education` for `finance`, `comedy` for `horror`)
 *  - Broad substring overlap (e.g., `hand-drawn-horror-mock` without exact registered ID)
 */
export function evaluateStrictGenreCompatibility(
  expectedGenreOrToken: string,
  actualGenreOrToken: string,
): TaxonomyCompatibilityVerdict {
  const anyExpected = resolveCanonicalTaxonomyNode(expectedGenreOrToken);
  const anyActual = resolveCanonicalTaxonomyNode(actualGenreOrToken);

  if (
    (anyExpected && anyExpected.axis.startsWith("VISUAL_")) ||
    (anyActual && anyActual.axis.startsWith("VISUAL_"))
  ) {
    return {
      compatible: false,
      relation: "CROSS_AXIS_MEDIUM_GENRE_CONFLATION",
      scoreRatio: 0.0,
      expectedNode: anyExpected,
      actualNode: anyActual,
      explanation: `Visual medium/style ('${anyExpected?.axis.startsWith("VISUAL_") ? expectedGenreOrToken : actualGenreOrToken}') cannot substitute for a content genre.`,
    };
  }

  const contentAxes: StrictTaxonomyAxisKind[] = ["CONTENT_GENRE", "CONTENT_SUBGENRE"];
  const expNode = resolveCanonicalTaxonomyNode(expectedGenreOrToken, contentAxes);
  const actNode = resolveCanonicalTaxonomyNode(actualGenreOrToken, contentAxes);

  if (!expNode || !actNode) {
    return {
      compatible: false,
      relation: "UNRECOGNIZED_TAXONOMY_TOKEN",
      scoreRatio: 0.0,
      expectedNode: expNode,
      actualNode: actNode,
      explanation: `Unrecognized canonical content genre token(s): expected='${expectedGenreOrToken}', actual='${actualGenreOrToken}'.`,
    };
  }

  if (expNode.isAbstentionNode || actNode.isAbstentionNode) {
    return {
      compatible: false,
      relation: "ABSTAINED_UNKNOWN_GENRE",
      scoreRatio: 0.15,
      expectedNode: expNode,
      actualNode: actNode,
      explanation: `Abstained/unknown content genre ('${actNode.id}') cannot pass strict genre fidelity for '${expNode.id}'.`,
    };
  }

  if (expNode.id === actNode.id) {
    return {
      compatible: true,
      relation: "EXACT_CANONICAL_MATCH",
      scoreRatio: 1.0,
      expectedNode: expNode,
      actualNode: actNode,
      explanation: `Exact canonical content genre match: ${expNode.id}.`,
    };
  }

  if (actNode.parentId === expNode.id) {
    return {
      compatible: true,
      relation: "CHILD_SUBGENRE_OF_EXPECTED",
      scoreRatio: 0.96,
      expectedNode: expNode,
      actualNode: actNode,
      explanation: `Actual subgenre '${actNode.id}' is a direct child of expected genre '${expNode.id}'.`,
    };
  }

  if (expNode.parentId === actNode.id) {
    return {
      compatible: true,
      relation: "PARENT_GENRE_OF_EXPECTED",
      scoreRatio: 0.86,
      expectedNode: expNode,
      actualNode: actNode,
      explanation: `Actual primary genre '${actNode.id}' is the direct parent of expected subgenre '${expNode.id}'.`,
    };
  }

  // Check if both are subgenres sharing the exact same parent genre OR connected by an explicit approved edge
  const expRootId = expNode.axis === "CONTENT_SUBGENRE" ? expNode.parentId : expNode.id;
  const actRootId = actNode.axis === "CONTENT_SUBGENRE" ? actNode.parentId : actNode.id;

  const approvedEdge = EXPLICIT_APPROVED_COMPATIBILITY_EDGES.find(
    (e) =>
      e.relationType === "COMPATIBLE_CONTENT_GENRE" &&
      ((e.sourceNodeId === expNode.id && e.targetNodeId === actNode.id) ||
        (expRootId && actRootId && e.sourceNodeId === expRootId && e.targetNodeId === actRootId)),
  );

  if (approvedEdge) {
    return {
      compatible: true,
      relation: "APPROVED_COMPATIBLE_EDGE",
      scoreRatio: approvedEdge.scoreRatio,
      expectedNode: expNode,
      actualNode: actNode,
      explanation: approvedEdge.rationale,
    };
  }

  return {
    compatible: false,
    relation: "INCOMPATIBLE_CONTENT_GENRES",
    scoreRatio: 0.1,
    expectedNode: expNode,
    actualNode: actNode,
    explanation: `Content genre '${actNode.id}' is NOT equivalent or approved-compatible with '${expNode.id}'.`,
  };
}

export async function seedTaxonomyCompatibilityEdgesIfPossible(): Promise<void> {
  try {
    for (const edge of EXPLICIT_APPROVED_COMPATIBILITY_EDGES) {
      await db
        .insert(viTaxonomyCompatibilityEdges)
        .values({
          sourceNodeId: edge.sourceNodeId,
          sourceAxis: edge.sourceAxis,
          targetNodeId: edge.targetNodeId,
          targetAxis: edge.targetAxis,
          relationType: edge.relationType,
          isApproved: true,
          rationale: edge.rationale,
        })
        .onConflictDoNothing();
    }
  } catch {
    // Offline unit tests without DB remain unaffected
  }
}
