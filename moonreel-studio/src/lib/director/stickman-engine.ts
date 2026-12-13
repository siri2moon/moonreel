/**
 * STICKMAN STYLE ENGINE
 * Dynamically manages the complete style catalogue extracted from
 * `kaomei/stickman-video-director` (Model Engine A1..A9 [including A1-Light/Dark & A2A/A2B]
 * + Code Engine B1..B9), without hardcoding an outdated style count.
 *
 * Capabilities:
 * - Dynamic Markdown catalogue parser (`parseStickmanStyleSelectionMarkdown`) so upstream
 *   additions (e.g., A10+, B10+) can be discovered dynamically without code edits.
 * - Preserves each style's distinct 8 dimensions (character geometry, facial expressions,
 *   color scheme, environment treatment, composition, animation behavior, narrative
 *   compatibility, motion restrictions).
 * - Supports non-destructive Hybrid Stickman Styles & versioned Custom Styles in PostgreSQL.
 * - Compiles style-authentic per-shot prompts (never collapsing styles into a generic prompt)
 *   + B9 single-pen non-overlapping stroke schedule verification.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { directorStickmanStyles } from "@/db/schema-director";
import { resolveKey } from "@/lib/storage";
import { stickmanStylePresetSchema, type StickmanStylePreset } from "./schema";

const EXTRACTED_STICKMAN_CATALOGUE_RAW: StickmanStylePreset[] = [
  {
    styleId: "A1-LIGHT",
    slug: "a1-classic-minimalist-light",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A1 · Classic Minimalist (Light)",
    nameVi: "A1 · Tối Giản Kinh Điển (Nền Trắng)",
    nameZh: "经典黑白风 (白底)",
    characterGeometry:
      "Hollow circular head, single-line body, no clothing, no filled torso, uniform medium black line weight, exactly two arms and two legs in current pose only.",
    facialExpressions:
      "Faceless hollow circle by default, or optional occasional simple line expressions without pupils, detailed eyes, or head fill changes.",
    colorScheme: {
      backgroundHex: "#FFFFFF",
      primaryInkHex: "#111111",
      accentColors: ["vivid red", "electric blue", "warm gold"],
      forbidTechnicalColorCodesInPrompt: true,
      summary: "Digitally pure-white canvas, black line figure, max 3 named saturated accents on props only.",
    },
    environmentTreatment:
      "Flat digitally pure-white void; strictly zero gray tint, paper grain, shadows, gradients, fog, or 3D room depth.",
    composition:
      "High-contrast clean negative space centered on bold visual metaphors and physical causal props.",
    animationBehavior:
      "Smooth 2D black line animation; active limb movement cleanly replaces resting limb line with detached motion trails on props only.",
    narrativeCompatibility: {
      recommendedGenres: ["education", "science", "business", "finance", "philosophy"],
      suitableTopics: ["mental models", "pure logic", "cognitive concepts", "business breakdowns"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [4, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["extra resting limbs", "paper texture", "3D shading", "hex codes in prompt"],
    },
    frozenCharacterAnchorPrompt:
      "Use minimalist two-dimensional black line animation on a flat uniform pure-white canvas. Show the same consistent stick figure with a hollow circular head, no face, no hair, no clothing, no filled body, stable proportions, connected line limbs, and uniform medium line weight. Exactly two arms and two legs are visible per figure in their current pose only.",
    mandatoryNegativePrompt:
      "gray tint, paper texture, gradients, drop shadows, bloom, fog, 3D depth, extra limbs, filled torso, speech bubbles",
  },
  {
    styleId: "A1-DARK",
    slug: "a1-classic-minimalist-dark",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A1 · Classic Minimalist (Dark)",
    nameVi: "A1 · Tối Giản Kinh Điển (Nền Đen)",
    nameZh: "经典黑白风 (黑底)",
    characterGeometry:
      "Hollow circular white-line head, single-line white body, no clothing, no filled body, uniform medium white line weight, exactly two arms and two legs.",
    facialExpressions:
      "Faceless hollow circle head or optional minimal line expression; zero irises or realistic facial contours.",
    colorScheme: {
      backgroundHex: "#000000",
      primaryInkHex: "#FFFFFF",
      accentColors: ["vivid red", "electric cyan", "warm gold"],
      forbidTechnicalColorCodesInPrompt: true,
      summary: "Flat pitch-black canvas, pure white line art figure, max 3 named saturated accents on props.",
    },
    environmentTreatment:
      "Uniform pitch-black background with zero floor reflections, vignette, fog, or ambient room lighting.",
    composition:
      "Stark high-contrast visual metaphors isolated in pitch-black space for immediate cognitive clarity.",
    animationBehavior:
      "Crisp 2D white-line physical interactions where props carry luminous accent color cues.",
    narrativeCompatibility: {
      recommendedGenres: ["science", "technology", "psychology", "finance"],
      suitableTopics: ["deep focus concepts", "paradoxes", "systems thinking"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [4, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["ghost limbs", "3D glow", "bloom fog", "hex color strings in prompt"],
    },
    frozenCharacterAnchorPrompt:
      "Use minimalist two-dimensional white line animation on a flat pitch-black canvas. Show the same consistent stick figure with a hollow circular head, no face, no hair, no clothing, no filled body, stable proportions, connected line limbs, and uniform medium line weight. The figure stays white; accent colors affect only props and graphic effects.",
    mandatoryNegativePrompt:
      "ambient room lighting, volumetric fog, 3D models, extra resting limbs, clothing, speech bubbles, dialogue boxes",
  },
  {
    styleId: "A2A",
    slug: "a2a-modern-beanie-studio-tech",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A2A · Modern Pop — Studio Tech",
    nameVi: "A2A · Hiện Đại Studio Công Nghệ (Mũ Len Đỏ)",
    nameZh: "现代潮酷风 · 极简科技风",
    characterGeometry:
      "Minimalist 2D stick figure wearing a bright red beanie (smooth rounded knit, strictly no pom-pom) and a yellow t-shirt, with simple black stick limbs and shorts.",
    facialExpressions:
      "Hollow circular head or minimal dot eyes only; strictly zero detailed pupils, irises, or realistic facial contours.",
    colorScheme: {
      backgroundHex: "#F9FAFB",
      primaryInkHex: "#111827",
      accentColors: ["#EF4444", "#FACC15", "#06B6D4", "#3B82F6"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "High-key pure white studio, subtle light-gray floor grid, red beanie, yellow shirt, glowing cyan/blue glass UI.",
    },
    environmentTreatment:
      "Modern bright white studio space with subtle light-gray perspective grid lines on the floor plane and floating translucent cyan/blue glass holographic UI elements.",
    composition:
      "Apple-keynote minimalist staging with generous white negative space and clear physical interaction between character and floating glass UI.",
    animationBehavior:
      "Snappy, physical character-driven interactions (tapping floor grid to emit cyan ripple, drawing light-pen bridge, pushing minimalist vault door); never idle staring.",
    narrativeCompatibility: {
      recommendedGenres: ["technology", "business", "education", "product-promotion"],
      suitableTopics: ["AI tools", "software breakthroughs", "career methodology", "tech tutorials"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [4, 8],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 4,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["pom-pom on beanie", "bug-eyes", "circuit board walls", "spaceship corridors", "liquid morphing"],
    },
    frozenCharacterAnchorPrompt:
      "A minimalist 2D animated stick figure wearing a bright red beanie (smooth rounded knit, no pom-pom) and a yellow t-shirt, with simple black stick limbs and shorts, in a modern bright white studio space with subtle light-gray perspective grid lines on the floor plane and sleek glowing cyan glass holographic UI elements.",
    mandatoryNegativePrompt:
      "circuit board textures, sci-fi wall panels, spaceship corridors, cracked concrete, grunge textures, pom-pom, photorealistic human skin, bug eyes, speech bubbles",
  },
  {
    styleId: "A2B",
    slug: "a2b-modern-beanie-cinematic-story",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A2B · Modern Pop — Cinematic Story",
    nameVi: "A2B · Chuyện Kể Điện Ảnh Đa Sắc (Mũ Len Đỏ)",
    nameZh: "现代潮酷风 · 彩色故事风",
    characterGeometry:
      "Same minimalist 2D stick figure wearing a smooth bright red beanie (no pom-pom), yellow t-shirt, black stick limbs and shorts, preserving clean 2D vector silhouette.",
    facialExpressions:
      "Minimal dot eyes and restrained posture-led emotion; never 3D humanoid CGI face.",
    colorScheme: {
      backgroundHex: "#1E293B",
      primaryInkHex: "#0F172A",
      accentColors: ["#EF4444", "#FACC15", "#F59E0B", "#38BDF8"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Full-color atmospheric environments (warm lamplight, golden dusk, mountain clouds) contrasting crisp red/yellow 2D protagonist.",
    },
    environmentTreatment:
      "Rich full-color cinematic settings (dim cozy bedroom with warm desk lamp, desert highway at dusk, mountain summit above golden clouds) with soft depth of field.",
    composition:
      "Pixar-short narrative staging combining wide atmospheric establishing frames with intimate character journey beats.",
    animationBehavior:
      "Smooth 2D vector character animation grounded inside volumetric environmental lighting.",
    narrativeCompatibility: {
      recommendedGenres: ["drama", "lifestyle", "adventure", "education"],
      suitableTopics: ["personal growth", "motivational journeys", "emotional hooks"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [5, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 6,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["3D CGI humanoid", "photorealistic skin", "missing yellow shirt", "pom-pom"],
    },
    frozenCharacterAnchorPrompt:
      "A minimalist 2D animated stick figure wearing a bright red beanie (smooth rounded knit, no pom-pom) and a yellow t-shirt, with simple black stick limbs and shorts, maintaining smooth 2D vector animation aesthetics inside a rich full-color cinematic environment with atmospheric lighting.",
    mandatoryNegativePrompt:
      "photorealistic human skin or faces, 3D humanoid CGI uncanny valley models, chaotic line glitches, pom-pom, speech bubbles, dialogue text boxes",
  },
  {
    styleId: "A3",
    slug: "a3-prehistoric-cave-dark-comedy",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A3 · Prehistoric Cave / Dark Comedy",
    nameVi: "A3 · Tiền Sử Hang Động & Hài Đen",
    nameZh: "史前洞穴风 / 黑色幽默",
    characterGeometry:
      "White filled round heads, expressive cartoon faces, thin black stick limbs, story-specific primitive hides or satirical stone-age props fixed per cast member.",
    facialExpressions:
      "Broad deadpan and exaggerated comic reactions (side-eye skepticism, deadpan shock, sudden panic) fixed per approved cast member.",
    colorScheme: {
      backgroundHex: "#D6C7B2",
      primaryInkHex: "#1C1917",
      accentColors: ["#EA580C", "#B45309", "#78350F", "#Fef3C7"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Earthy ochre and cave-stone tones, warm torchfire orange accents, subtle rough paper/rock texture.",
    },
    environmentTreatment:
      "Hand-drawn earthy prehistoric caves, campfires, cliffs, and stone-age workplaces serving as satirical analogies.",
    composition:
      "Stage-like comic framing prioritizing two-shots, deadpan reaction cutaways, and visual punchline reveals.",
    animationBehavior:
      "Snappy comedic timing with sudden deadpan holds and exaggerated physical slapstick callbacks.",
    narrativeCompatibility: {
      recommendedGenres: ["comedy", "business", "lifestyle"],
      suitableTopics: ["workplace satire", "dark comedy", "human nature fables", "ironic analogies"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [4, 8],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["modern glass buildings", "3D glossy rendering", "hollow faceless heads"],
    },
    frozenCharacterAnchorPrompt:
      "Hand-drawn 2D prehistoric dark-comedy stickman animation with rough organic black ink lines, white filled round heads, expressive satirical cartoon faces, thin black stick limbs, earthy cave-wall and warm firelight palette.",
    mandatoryNegativePrompt:
      "photorealistic faces, 3D CGI, glossy vector gradients, modern neon HUD, speech bubbles",
  },
  {
    styleId: "A4",
    slug: "a4-cozy-storytelling",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A4 · Cozy Storytelling",
    nameVi: "A4 · Chuyện Đời Thường Ấm Áp (Cozy)",
    nameZh: "治愈故事风",
    characterGeometry:
      "White filled round head and slim filled torso with dark stick limbs and consistent everyday wardrobe cues.",
    facialExpressions:
      "Simple expressive dot eyes, subtle brow shifts, and gentle relatable micro-expressions matching real emotional conflict.",
    colorScheme: {
      backgroundHex: "#F5EFE6",
      primaryInkHex: "#27272A",
      accentColors: ["#F59E0B", "#10B981", "#60A5FA", "#F472B6"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Warm full-color 2D cartoon palette with gentle atmospheric light across varied everyday locations.",
    },
    environmentTreatment:
      "Full-color 2D cartoon everyday locations (metro platform, street-side cafe, office, rainy park); each narrative segment deliberately progresses to a new story location.",
    composition:
      "Cinematic variety combining wide location establishing shots, close action inserts, and lateral tracking.",
    animationBehavior:
      "Subtle human gestures, natural weight shifts, and consistent prop state handoffs across motivated location cuts.",
    narrativeCompatibility: {
      recommendedGenres: ["drama", "romance", "lifestyle", "education"],
      suitableTopics: ["everyday feelings", "relationships", "coming-of-age", "relatable life lessons"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [5, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 6,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["repeating single desk angle for whole film", "hollow faceless head", "3D uncanny skin"],
    },
    frozenCharacterAnchorPrompt:
      "Cozy 2D cartoon storytelling animation featuring an expressive minimalist figure with a white filled round head, slim torso, dark stick limbs, and simple expressive face staged inside full-color everyday cartoon locations with gentle atmospheric light.",
    mandatoryNegativePrompt:
      "hollow faceless stick head, prehistoric cave hides, photorealistic 3D skin, speech bubbles, watermark",
  },
  {
    styleId: "A5",
    slug: "a5-historical-cartoon",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A5 · Historical Cartoon",
    nameVi: "A5 · Hoạt Hình Lịch Sử Văn Minh",
    nameZh: "历史卡通风",
    characterGeometry:
      "White filled round heads with connected short white necks, solid black oval eyes, thin black exposed limbs and small solid black mitten-shaped palms continuous with wrists plus one subtle thumb lobe (zero individual fingers or white gloves), dressed in era-specific historical wardrobe.",
    facialExpressions:
      "Expressive individual cartoon faces with solid black oval eyes, clear brow attitudes, and period hair/headgear per cast card.",
    colorScheme: {
      backgroundHex: "#EDE4D3",
      primaryInkHex: "#18181B",
      accentColors: ["#B91C1C", "#D97706", "#1D4ED8", "#15803D"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Full-color painterly historical settings with clean cel shading and authentic period wardrobe palettes.",
    },
    environmentTreatment:
      "Painterly historical landscapes and period architecture (Roman forum, Edo street, Egyptian temple, ancient citadel) with era-accurate props.",
    composition:
      "Wide historical establishing tableaux paired with readable physical action mediums and expressive reaction close-ups.",
    animationBehavior:
      "Frozen shared drawing grammar across eras while varying period costume and props; clean cel-shaded 2D motion.",
    narrativeCompatibility: {
      recommendedGenres: ["historical-storytelling", "documentary", "education", "comedy"],
      suitableTopics: ["world history", "past civilizations", "historical daily life", "historical comedy"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [5, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 6,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["individual five fingers", "white cartoon gloves", "anachronistic modern props", "3D CGI"],
    },
    frozenCharacterAnchorPrompt:
      "2D historical cartoon stick-figure animation: white filled round head with connected short white neck, solid black oval eyes, thin black exposed limbs and small solid black mitten-shaped palms continuous with the wrists with one subtle thumb lobe and no individual fingers or white gloves, wearing authentic era-specific historical wardrobe inside full-color painterly historical architecture.",
    mandatoryNegativePrompt:
      "individual fingers, finger separations, white gloves, photorealistic faces, 3D CGI, modern electronics, speech bubbles",
  },
  {
    styleId: "A6",
    slug: "a6-amber-noir",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A6 · Amber Noir",
    nameVi: "A6 · Đen Hổ Phách Trinh Thám (Amber Noir)",
    nameZh: "暖金暗影风",
    characterGeometry:
      "Compact matte-black round heads, connected short black necks, simplified black hands and limbs with angular illustrated contours and readable silhouette in story-specific wardrobe.",
    facialExpressions:
      "Small cream-white eye marks and a compact line mouth on matte-black head conveying suspense, hesitation, and realization.",
    colorScheme: {
      backgroundHex: "#1A1025",
      primaryInkHex: "#09090B",
      accentColors: ["#F59E0B", "#D97706", "#3B0764", "#FEF3C7"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Warm amber key illumination slicing through deep plum and charcoal noir shadows.",
    },
    environmentTreatment:
      "Layered full-color nocturnal and interior suspense settings with restrained cel shading, directional amber pools of light, and deep plum shadows.",
    composition:
      "Cinematic noir framing using doorways, window blinds, foreground silhouettes, and deliberate dramatic pauses.",
    animationBehavior:
      "Restrained suspenseful acting where stillness, gaze shifts, and deliberate pauses carry dramatic tension.",
    narrativeCompatibility: {
      recommendedGenres: ["mystery", "thriller", "psychological-horror", "urban-supernatural", "drama"],
      suitableTopics: ["thrillers with twists", "what-if mysteries", "modern fables", "detective cases"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [4, 8],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 6,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["glossy 3D vinyl toys", "white filled heads", "hyperactive slapstick", "creator watermarks"],
    },
    frozenCharacterAnchorPrompt:
      "Amber Noir 2D illustrated suspense animation: figure with a compact matte-black round head, connected short black neck, small cream-white eye marks, compact line mouth, angular illustrated contours, restrained cel shading, warm amber key illumination and deep plum noir shadows.",
    mandatoryNegativePrompt:
      "glossy 3D toy shading, photorealistic human skin, white stickman head, bright high-key white studio, speech bubbles, watermark",
  },
  {
    styleId: "A7",
    slug: "a7-rubber-hose-animation",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A7 · Rubber Hose Animation",
    nameVi: "A7 · Hoạt Hình Ống Cao Su Cổ Điển 1930s",
    nameZh: "橡皮管动画风",
    characterGeometry:
      "Neutral paper-white circular face with two fine curved hair tufts, short neck, and narrow ink-stroke spine and limbs with small connected hands and short black curved feet (no costume, bow tie, or thick torso).",
    facialExpressions:
      "1930s theatrical black oval eyes, tiny expressive brows, and elastic comic mouth reactions.",
    colorScheme: {
      backgroundHex: "#D8D6CE",
      primaryInkHex: "#1F2421",
      accentColors: ["#9CA39B", "#C7C3B5", "#F4F1EA", "#A84A3E"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Subdued dusty sage-gray, pearl gray, gray-taupe and pale ivory ink-and-paint with tiny faded brick-red accents.",
    },
    environmentTreatment:
      "Finely drawn 1930s early-cartoon architectural scenery with visible pen contours, hinges, seams, and even diffuse illumination.",
    composition:
      "Theatrical full-body staging leaving generous quiet action space around the elastic performer.",
    animationBehavior:
      "Springy rubber-hose physical comedy, elastic arcs, and rhythmic beat-synced pantomime.",
    narrativeCompatibility: {
      recommendedGenres: ["comedy", "music-video", "lifestyle", "experimental-film"],
      suitableTopics: ["absurd comedy", "everyday fables", "music-led shorts"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [5, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 5,
      forbidLiquidMorphing: false,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["copyrighted 1930s cartoon mascots", "pure sepia wash", "yellow face", "3D glossy bevels"],
    },
    frozenCharacterAnchorPrompt:
      "Original 1930s ink-and-paint rubber-hose stickman animation: neutral paper-white circular face, two fine curved hair tufts, black oval eyes, tiny brows and mouth, narrow ink-stroke neck, spine and elastic limbs with short black curved feet, staged inside finely drawn dusty sage-gray, pearl-gray and pale ivory vintage painted scenery with tiny faded brick-red accents.",
    mandatoryNegativePrompt:
      "copyrighted cartoon characters, yellow face, bow tie, filled chest, heavy film scratches, sepia monochrome wash, 3D CGI, bloom",
  },
  {
    styleId: "A8",
    slug: "a8-studio-ghibli-handpainted",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A8 · Hand-Painted Breeze (Ghibli-Inspired)",
    nameVi: "A8 · Màu Nước Gió Biển Vẽ Tay",
    nameZh: "吉卜力画风",
    characterGeometry:
      "Pale ivory simple round face, thin black-line stick body and limbs with visible joint connection points, paired with story-specific breeze-reactive garments (apron, satchel, scarf).",
    facialExpressions:
      "Two small black dot eyes, single-stroke mouth, and clean expressive cheeks driven by gaze and head tilt.",
    colorScheme: {
      backgroundHex: "#E0F2FE",
      primaryInkHex: "#1E293B",
      accentColors: ["#0284C7", "#16A34A", "#F59E0B", "#DC2626"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Bright hand-painted gouache sky/sea/foliage backgrounds with flat cel-shaded characters and crisp directional shadows.",
    },
    environmentTreatment:
      "Dry-brush gouache painted landscapes, coastal slopes, and sunlit timber workshops with wind-reactive awnings, grass, and clouds across foreground/midground/background planes.",
    composition:
      "4-block staging (Character, Style & Scene, Spatial Placement & Contact, Timed Action & Camera) with clear depth occlusion.",
    animationBehavior:
      "Lively environmental wind follow-through (scarf, envelope, awning fluttering before/with character reach) and verified physical hand-to-prop contact.",
    narrativeCompatibility: {
      recommendedGenres: ["adventure", "lifestyle", "drama", "romance"],
      suitableTopics: ["journeys", "everyday adventures", "craft & work stories"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [5, 8],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["programmatic SVG stick skeleton input", "detailed anime nose/iris", "stiff weightless props"],
    },
    frozenCharacterAnchorPrompt:
      "2D cel-and-gouache hand-painted animation: protagonist with a pale ivory simple round face, two small black dot eyes, one-stroke mouth, clean cheeks, and thin black-line stick limbs with readable joints and breeze-reactive garment accents, staged inside layered dry-brush gouache painted scenery with directional sunlight.",
    mandatoryNegativePrompt:
      "3D CGI rendering, photorealistic faces, programmatic wireframe skeleton, broken hand-prop contact, speech bubbles",
  },
  {
    styleId: "A9",
    slug: "a9-voxel-sandbox",
    version: 1,
    engineGroup: "MODEL_ENGINE_A",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "A9 · Voxel Sandbox",
    nameVi: "A9 · Thế Giới Khối Vuông Cơ Khí (Voxel)",
    nameZh: "方块沙盒风",
    characterGeometry:
      "Matte solid white cube head with two short black hair tufts and two flat black square eyes on planar front face (no nose/mouth); torso and four limbs are slim solid black square-section rods.",
    facialExpressions:
      "Planar square-eyed face expressing surprise, effort, and relief strictly through head tilt, posture, and weight shifts.",
    colorScheme: {
      backgroundHex: "#BAE6FD",
      primaryInkHex: "#18181B",
      accentColors: ["#22C55E", "#D97706", "#EF4444", "#3B82F6"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Crisp block-built voxel terrain colors contrasting the matte-white cube head and black square-rod limbs.",
    },
    environmentTreatment:
      "Block-built voxel terrain with interactive levers, drawbridges, minecart tracks, and tangible landmarks.",
    composition:
      "Gameplay-legible wide mechanism views keeping hand, control lever, contact seam, and physical outcome inside one unbroken frame for critical causal steps.",
    animationBehavior:
      "Brisk run/jump/operate gameplay pacing with exact stride and landmark phase carried across cuts.",
    narrativeCompatibility: {
      recommendedGenres: ["adventure", "science", "education", "technology"],
      suitableTopics: ["building puzzles", "rescue missions", "hands-on mechanisms", "short adventures"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [5, 10],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 4,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["round spherical head", "cutting away mid-mechanism", "duplicate lead character"],
    },
    frozenCharacterAnchorPrompt:
      "Voxel sandbox animation featuring one small stick figure with a matte solid white cube head, two short black hair tufts and only two flat black square eyes on a planar face with no nose or mouth, slim black square-section rod torso and four square-profile limbs interacting with block-built terrain mechanisms.",
    mandatoryNegativePrompt:
      "round head, realistic human anatomy, hollow torso, duplicate protagonist, broken mechanism continuity",
  },
  {
    styleId: "B1",
    slug: "b1-minimal-line-art-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B1 · Minimal Line Art (Code Engine)",
    nameVi: "B1 · Nét Vẽ Tay Tối Giản & Chữ Tiêu Điểm (Code)",
    nameZh: "极简线稿风",
    characterGeometry:
      "Slender ~4–4.5-heads-tall stick figure with modest round head, two curved top hair tufts, long single-line torso and limbs, and small oval hands/feet.",
    facialExpressions:
      "Close-set vertical black oval eyes, asymmetric expressive brows, and clearly changing mouth shapes (wide surprise, strain, broad grin) acting with whole-body lean.",
    colorScheme: {
      backgroundHex: "#FDFDFC",
      primaryInkHex: "#1E293B",
      accentColors: ["#EAB308", "#EF4444", "#22C55E", "#1E3A8A"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Near-white warm paper #FDFDFC with ultra-faint 64px square grid and limited yellow/red/green/navy marker accents.",
    },
    environmentTreatment:
      "Clean #FDFDFC faint-grid plane above a solid paper bottom caption band, featuring sequential hand-drawn props, curved arrows, and large focal in-scene headings.",
    composition:
      "Large short hand-lettered focal text paired with one clear whole-body stickman action and reserved bottom caption safe band.",
    animationBehavior:
      "Ordered sequential element builds with whole-body posture shifts and genuine hand-to-prop contact.",
    narrativeCompatibility: {
      recommendedGenres: ["education", "science", "technology", "finance", "business"],
      suitableTopics: ["educational explainers", "science breakdowns", "product demos"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 6],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 3.5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: true,
      prohibitedVisualTells: ["chibi giant head", "bald generic stickman", "beige parchment", "text in caption band"],
    },
    frozenCharacterAnchorPrompt:
      "Minimal hand-drawn line art on #FDFDFC near-white faint-grid paper: slender 4.5-heads-tall stick figure with two curved top hair tufts, close-set vertical black oval eyes, expressive asymmetric brows, single-line limbs and small oval hands acting with whole-body posture and hand-lettered focal keywords.",
    mandatoryNegativePrompt:
      "heavy beige parchment, oversized chibi head, filled triangular torso, 3D rendering, cluttered logo piles",
  },
  {
    styleId: "B2",
    slug: "b2-colorful-handdrawn-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B2 · Colorful Hand-Drawn (Code Engine)",
    nameVi: "B2 · Minh Họa Màu Vẽ Tay Đời Thường (Code)",
    nameZh: "彩色手绘风",
    characterGeometry:
      "Ordinary round-headed stickman with irregular #2B2622 fine ink contours, unforced everyday proportions, and zero mandatory mascot costume.",
    facialExpressions:
      "Sparse dot eyes and short line mouth conveying calm relatable micro-reactions.",
    colorScheme: {
      backgroundHex: "#EFE9DC",
      primaryInkHex: "#2B2622",
      accentColors: ["#84A98C", "#E07A5F", "#5C6B73", "#F2CC8F"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Matte warm paper #EFE9DC, uniform #2B2622 fine ink contours, flat muted sage, terracotta, and slate fills.",
    },
    environmentTreatment:
      "Recognizable hand-drawn everyday interiors, transits, and tabletop object diagrams varied deliberately per story scene map.",
    composition:
      "Simple graphic spatial depth with generous negative space and compact ivory paper caption label.",
    animationBehavior:
      "Stable readable poses with intentional gaze shifts, prop contact ownership, and <=2.5s principal-picture progression.",
    narrativeCompatibility: {
      recommendedGenres: ["lifestyle", "education", "science", "ambient"],
      suitableTopics: ["sleep science", "habits", "everyday psychology"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 6],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 2.5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["hyperactive limb waving", "teleported props", "karaoke flashing all-caps", "B1 grid"],
    },
    frozenCharacterAnchorPrompt:
      "Colorful hand-drawn illustration on #EFE9DC matte warm paper with #2B2622 irregular fine ink contours, muted sage, terracotta and slate fills, ordinary round-headed stick figure with sparse dot eyes and short line mouth in varied everyday settings.",
    mandatoryNegativePrompt:
      "sterile UI dashboard, glossy 3D lighting, square grid background, karaoke neon subtitles",
  },
  {
    styleId: "B3",
    slug: "b3-retro-tv-crt-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B3 · Retro TV CRT (Code Engine)",
    nameVi: "B3 · Màn Hình TV CRT Cổ Điển Phát Sáng (Code)",
    nameZh: "复古电视风",
    characterGeometry:
      "Glowing white/gray vector stick figures and crisp animal/object silhouettes rendered purely in code on a dark CRT field.",
    facialExpressions:
      "Minimal luminous phosphor eye/posture cues paired with semantic object-bound connector lines.",
    colorScheme: {
      backgroundHex: "#0B0F14",
      primaryInkHex: "#F1F5F9",
      accentColors: ["#38BDF8", "#F43F5E", "#A3E635", "#94A3B8"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Dark CRT screen #0B0F14, glowing white/gray phosphor lines, subtle 2px scanlines and restrained RGB chromatic aberration.",
    },
    environmentTreatment:
      "Dark CRT signal stage with object-bound semantic connectors, framed surveillance/diagram inserts, and subtle phosphor bloom.",
    composition:
      "High-contrast dark-field diagram and silhouette staging where every connector binds an explicit source and target anchor.",
    animationBehavior:
      "Cue-linked before -> visible process -> after state transitions; CRT scanlines never substitute for genuine local action.",
    narrativeCompatibility: {
      recommendedGenres: ["mystery", "science", "education", "analog-horror", "technology"],
      suitableTopics: ["curious facts", "animal behavior", "short mysteries", "night signals"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 5],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 3,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: true,
      prohibitedVisualTells: ["AI raster mush", "static pose disguised with heavy CRT noise", "unbound decorative lines"],
    },
    frozenCharacterAnchorPrompt:
      "Retro CRT television code-rendered animation on a #0B0F14 dark screen: glowing white and light-gray vector stick silhouettes, semantic object-bound connector lines, subtle 2px CRT scanlines and restrained phosphor bloom.",
    mandatoryNegativePrompt:
      "daylight paper background, photorealistic raster photos, unbound random glitch noise without semantic motion",
  },
  {
    styleId: "B4",
    slug: "b4-survival-thriller-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B4 · Survival Thriller (Code Engine)",
    nameVi: "B4 · Sinh Tồn & Dị Đàm Đô Thị (Găng Trắng)",
    nameZh: "求生短剧风",
    characterGeometry:
      "Simple white circular head, unclothed black stick body and limbs, and compact rounded white cartoon gloves (strictly white gloves, never bare black hands).",
    facialExpressions:
      "Minimal black facial features expressing tense vigilance, dread, and sudden realization under stark shadow.",
    colorScheme: {
      backgroundHex: "#111827",
      primaryInkHex: "#09090B",
      accentColors: ["#FACC15", "#DC2626", "#38BDF8", "#F8FAFC"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Stark light-and-shadow full-color 2D painted environments turning familiar spaces eerie.",
    },
    environmentTreatment:
      "Detailed full-color 2D architectural spaces (elevator motor room, night street, rooftop, corridor) with clear cel shadows and legible night details.",
    composition:
      "Suspenseful foreground/midground/background framing meeting the mandatory first-3-second visual escalation gate.",
    animationBehavior:
      "Story-led local picture state changes every <=3.0 seconds synchronized to speech/events (micro-zooms or subtitle changes alone never count as progression).",
    narrativeCompatibility: {
      recommendedGenres: ["horror", "urban-supernatural", "psychological-horror", "thriller", "mystery"],
      suitableTopics: ["survival rules", "urban legends", "disaster escapes", "anomaly notices"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [2, 3],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 3,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["shots longer than 3.0s without picture state change", "black hands without white gloves", "glossy 3D concept art"],
    },
    frozenCharacterAnchorPrompt:
      "2D survival-thriller animation with organic black contours and stark cel-shaded lighting: stick figure with a simple white circular head, minimal black face, unclothed black stick body and compact rounded white cartoon gloves staged inside eerie familiar 2D environments.",
    mandatoryNegativePrompt:
      "black ungloved stick hands, glossy 3D volumetric CGI, crushed illegible black backgrounds, static dwell exceeding 3 seconds",
  },
  {
    styleId: "B5",
    slug: "b5-avatar-explainer-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B5 · Avatar Explainer (Code Engine)",
    nameVi: "B5 · Nhân Vật Dẫn Chuyện Góc Phải & Sân Khấu Ẩn Dụ",
    nameZh: "角色解说风",
    characterGeometry:
      "Dual-role stage: recognizable bold-outlined cartoon avatar head on a simple stick body speaking at bottom-right + energetic anonymous code-animated stickmen on the left main stage.",
    facialExpressions:
      "Voice-envelope-driven speaking avatar expressions paired with broad physical-comedy reactions on left-stage actors.",
    colorScheme: {
      backgroundHex: "#F7F3EA",
      primaryInkHex: "#18181B",
      accentColors: ["#DC2626", "#2563EB", "#D97706"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Warm paper #F7F3EA, bold dark ink, restrained red editorial accents, and bold Anton/editorial display titles.",
    },
    environmentTreatment:
      "Editorial paper stage with large bold titles, up-to-3-line semantic captions, and successive lead visual metaphors taking over the left stage.",
    composition:
      "Split hierarchy: persistent bottom-right host presenter + left/center main stage where successive lead visuals hand off cleanly without side-by-side clutter.",
    animationBehavior:
      "Causal event relay: former lead group clears or subordinates as the next oversized metaphor or physical gag takes over.",
    narrativeCompatibility: {
      recommendedGenres: ["education", "business", "technology", "comedy", "finance"],
      suitableTopics: ["host-led explainers", "pop culture", "humorous commentary", "mistake breakdowns"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 6],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 3.5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: true,
      prohibitedVisualTells: ["realistic talking-head video", "forced side-by-side ending recap", "static raised arms across beats"],
    },
    frozenCharacterAnchorPrompt:
      "Editorial avatar explainer composition on #F7F3EA warm paper: recurring bold-outlined cartoon presenter on a simple stick body at bottom-right while anonymous dynamic stickmen and oversized visual metaphors perform causal physical relays on the main left stage with bold red/ink editorial typography.",
    mandatoryNegativePrompt:
      "photorealistic talking head webcam, cluttered noun-icon decoration on idle figure, forced recap collage",
  },
  {
    styleId: "B6",
    slug: "b6-meme-story-animation-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B6 · Meme Story Animation (Code Engine)",
    nameVi: "B6 · Hoạt Hình Meme Kể Chuyện Tiết Tấu Nhanh",
    nameZh: "动感 Meme 风",
    characterGeometry:
      "Deliberately imperfect painted meme head on multi-angle puppet body (front/side/3-quarter) with visibly heavier limb stroke matched to head width and grounded shoes/cuffs.",
    facialExpressions:
      "Exaggerated painted meme reaction heads (greedy grin, tight blink, shocked stare, speaking swap) landing comedic twists.",
    colorScheme: {
      backgroundHex: "#27242D",
      primaryInkHex: "#171319",
      accentColors: ["#FFFFFF", "#F59E0B", "#EF4444", "#38BDF8"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Matte-gouache painted world layers with soft directional light and pure-white Archivo Black captions outlined in 4px #171319.",
    },
    environmentTreatment:
      "Wide layered matte-gouache painted panoramas (street cafe, kiosk, hotel, arcade) supporting parallax and independent background patron life.",
    composition:
      "Portrait-first (9:16 Eiffel V44 standard) & native 16:9 dynamic staging with purposeful 0.95x<->2.26x camera push/pulls and Archivo Black phrase captions.",
    animationBehavior:
      "Quick comedic cuts, verified elbow direction and limb chain occlusion, grounded walking, and snappy punchline holds.",
    narrativeCompatibility: {
      recommendedGenres: ["comedy", "historical-storytelling", "business", "drama"],
      suitableTopics: ["strange history", "scam stories", "comedies with twists"],
      supportedAspectRatios: ["9:16", "16:9"],
      typicalShotDurationSecRange: [2.5, 5],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 3,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["wire-thin V90 arms on portrait cast", "over-polished sterile vector head", "blank caption flash"],
    },
    frozenCharacterAnchorPrompt:
      "Dynamic painted meme story animation: deliberately imperfect painted meme character head with heavy brush-ink stick limbs, multi-view grounded cuffs and shoes inside soft-lit matte-gouache layered environments with punchy Archivo Black outlined captions.",
    mandatoryNegativePrompt:
      "sterile polished vector icons, wire-thin detached arms, photorealistic CGI, ungrounded floating feet",
  },
  {
    styleId: "B7",
    slug: "b7-pixel-theater-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B7 · Pixel Theater (Code Engine)",
    nameVi: "B7 · Kịch Trường Pixel 8-Bit (Code)",
    nameZh: "像素剧场风",
    characterGeometry:
      "Code-drawn pixel-grid white thin-line stick body and round white head with 1–2 small occupation/role accessories attached strictly to body parts.",
    facialExpressions:
      "Simple black pixel facial marks reacting to causal button presses, choices, and environmental consequences.",
    colorScheme: {
      backgroundHex: "#1A1C2C",
      primaryInkHex: "#F4F4F4",
      accentColors: ["#FFCD75", "#38B764", "#41A6F6", "#EF7D57"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Crisp integer-scaled retro pixel palette with pure white thin-line pixel actors and game-inspired props.",
    },
    environmentTreatment:
      "100% code-rendered pixel-art settings (noodle shop, life-choice corridors, ocean horizon) with readable pixel object lettering and reflective typewriter endings.",
    composition:
      "Side-scrolling and theatrical pixel stage framing emphasizing causal contact between character, choice mechanism, and consequence.",
    animationBehavior:
      "Crisp stepped pixel-grid acting, object contact consequences, wave/environment rhythm, and speech-first sound design.",
    narrativeCompatibility: {
      recommendedGenres: ["drama", "comedy", "philosophy", "gaming", "education"],
      suitableTopics: ["life choices", "game-inspired fables", "dark comedy", "what-if timelines"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 6],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 4,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["diffusion pixel-mush images", "sub-pixel anti-aliased blur", "oversized accessories hiding stick silhouette"],
    },
    frozenCharacterAnchorPrompt:
      "Pure deterministic pixel-art theater animation: crisp integer-grid white thin-line pixel stickman with round white head, simple black pixel facial marks, and 1–2 compact role accessories acting inside game-inspired pixel environments.",
    mandatoryNegativePrompt:
      "AI diffusion blurry pixel art, anti-aliased vector gradients, solid white humanoid torso, oversized props",
  },
  {
    styleId: "B8",
    slug: "b8-greek-mythology-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B8 · Greek Mythology (Code Cel Engine)",
    nameVi: "B8 · Thần Thoại Hy Lạp Phân Lớp Điện Ảnh",
    nameZh: "希腊神话风",
    characterGeometry:
      "Slender oval pure-white mask-like cartoon face (or role-distinct mythic skin tone), sleeveless knee-length Greek chiton tunic, 4–5px solid black single-line arms, and fingerless small white round fists.",
    facialExpressions:
      "Expressive 2D mythic cartoon faces (e.g., solid black eye shape with single small white glint dot, deep-brown contour lines, proud/worried/surprised busts).",
    colorScheme: {
      backgroundHex: "#2C1E14",
      primaryInkHex: "#3B2314",
      accentColors: ["#F59E0B", "#FDE047", "#B91C1C", "#38BDF8"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Rich cel-shaded mythic palette with warm golden directional light, deep brown contours, and grouped painted shadows.",
    },
    environmentTreatment:
      "Independent multi-plane hand-painted mythic temples, palace halls, gardens, and foreground doors orchestrated by code camera and occlusion.",
    composition:
      "Native 16:9 & 9:16 whole-cel cinema presentation preserving crown-to-ground full-body contact or clean close-ups without exposing half-body cel bottom edges.",
    animationBehavior:
      "Whole-cel contact poses, material state swaps (e.g. normal bread/wine turning gold on hand contact), finite camera moves, and strictly zero code-jointed scissor-leg walks.",
    narrativeCompatibility: {
      recommendedGenres: ["historical-storytelling", "fantasy", "drama", "mystery"],
      suitableTopics: ["Greek myths", "ancient legends", "fables about power and fate"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 6],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 4,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: true,
      requireSinglePenStrokeQueue: false,
      lockedCameraRequired: false,
      prohibitedVisualTells: ["code-jointed scissor-leg walk", "wide cloth sleeves hiding stick arms", "oversized white gloves", "colored iris realistic eyes", "panning single flat image"],
    },
    frozenCharacterAnchorPrompt:
      "Layered 2D Greek mythology cel animation: expressive 2D mythic character with slender oval face, sleeveless knee-length Greek tunic, 4–5px pure black single-line stick arms and fingerless small white round fists, deep-brown contours and warm golden directional cel lighting across multi-plane painted temple backgrounds.",
    mandatoryNegativePrompt:
      "code-jointed scissor-leg walking, wide cloth sleeves, five-finger hands, colored realistic irises, 3D CGI, single flat image ken-burns pan",
  },
  {
    styleId: "B9",
    slug: "b9-whiteboard-live-sketch-code",
    version: 1,
    engineGroup: "CODE_ENGINE_B",
    isSystemCatalogue: true,
    parentStyleIds: [],
    hybridBlendRatio: null,
    nameEn: "B9 · Whiteboard Live Sketch (Single-Pen Code)",
    nameVi: "B9 · Bảng Trắng Phác Thảo Trực Tiếp Một Ngòi Bút",
    nameZh: "白板图解风",
    characterGeometry:
      "Organic fine black pen strokes progressively drawing simple expressive round-headed stick figures, arrows, labels, and boxes on a clean white canvas.",
    facialExpressions:
      "Hand-sketched minimal pen eyes, brows, and mouth strokes drawn sequentially in explanatory order.",
    colorScheme: {
      backgroundHex: "#FFFFFF",
      primaryInkHex: "#111827",
      accentColors: ["#DC2626", "#6B7280"],
      forbidTechnicalColorCodesInPrompt: false,
      summary: "Pure white canvas, organic fine black pen ink, and restrained red/gray emphasis marks.",
    },
    environmentTreatment:
      "Growing explanatory whiteboard diagram retaining useful prior ink across adjacent semantic beats while adding live lasso-drag, text revision, and alignment edits.",
    composition:
      "Explanatory diagram flow (contour/action -> details -> handwritten label/arrow) tailored natively to 16:9 or 9:16.",
    animationBehavior:
      "Strict global single-pen writing queue across all groups (variable stroke speed + deliberate pen lifts + live mouse drag/edit), never revealing a finished picture via wipe.",
    narrativeCompatibility: {
      recommendedGenres: ["education", "science", "business", "finance", "technology"],
      suitableTopics: ["psychology", "everyday habits", "process diagrams", "before/after comparisons"],
      supportedAspectRatios: ["16:9", "9:16"],
      typicalShotDurationSecRange: [3, 7],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec: 3.5,
      forbidLiquidMorphing: true,
      forbidScissorLegWalk: false,
      requireSinglePenStrokeQueue: true,
      lockedCameraRequired: true,
      prohibitedVisualTells: ["concurrent overlapping pen strokes", "wipe-reveal of pre-drawn image", "recycling completed icons across stories"],
    },
    frozenCharacterAnchorPrompt:
      "Live single-pen whiteboard sketch animation on a pure white canvas: organic fine black pen strokes sequentially drawing expressive round-headed stick figures, relational arrows, and handwritten labels one stroke at a time with natural pen lifts and live diagram editing, accented only with restrained red and gray ink.",
    mandatoryNegativePrompt:
      "simultaneous multi-pen drawing, raster wipe reveals, 3D shading, colored background gradients, pre-made clip-art icons",
  },
];

export const EXTRACTED_STICKMAN_CATALOGUE: StickmanStylePreset[] =
  EXTRACTED_STICKMAN_CATALOGUE_RAW.map((s) => stickmanStylePresetSchema.parse(s));

/**
 * Dynamically parses a `stickman-video-director` Markdown table (`style-selection.md`)
 * so newly added upstream styles (A10+, B10+) are discovered without hardcoding a style count!
 */
export function parseStickmanStyleSelectionMarkdown(markdown: string): Array<{
  id: string;
  engineGroup: "MODEL_ENGINE_A" | "CODE_ENGINE_B";
  nameEn: string;
  nameZh: string;
  shortDescriptionEn: string;
  goodForEn: string;
}> {
  const discovered: Array<{
    id: string;
    engineGroup: "MODEL_ENGINE_A" | "CODE_ENGINE_B";
    nameEn: string;
    nameZh: string;
    shortDescriptionEn: string;
    goodForEn: string;
  }> = [];

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    const cols = line
      .split("|")
      .map((c) => c.trim())
      .filter(Boolean);
    if (cols.length < 6) continue;
    const id = cols[0];
    if (!/^[AB]\d+[A-Z]?$/i.test(id)) continue;
    const upperId = id.toUpperCase();
    discovered.push({
      id: upperId,
      engineGroup: upperId.startsWith("B") ? "CODE_ENGINE_B" : "MODEL_ENGINE_A",
      nameEn: cols[1],
      nameZh: cols[2],
      shortDescriptionEn: cols[3],
      goodForEn: cols[5],
    });
  }
  return discovered;
}

/**
 * B9 Single-Pen Stroke Schedule Verifier (clean-room TypeScript implementation of
 * `b9_check_stroke_schedule.py`): ensures zero concurrent overlapping pen strokes in a scene.
 */
export interface WhiteboardStrokeEvent {
  scene: string;
  strokeId: string;
  gid: string;
  startSec: number;
  endSec: number;
}

export function validateSinglePenStrokeSchedule(strokes: WhiteboardStrokeEvent[]): {
  valid: boolean;
  overlaps: Array<{ scene: string; firstStrokeId: string; secondStrokeId: string; overlapSec: number }>;
} {
  const byScene = new Map<string, WhiteboardStrokeEvent[]>();
  for (const st of strokes) {
    if (st.endSec <= st.startSec) {
      return {
        valid: false,
        overlaps: [
          {
            scene: st.scene,
            firstStrokeId: st.strokeId,
            secondStrokeId: st.strokeId,
            overlapSec: st.startSec - st.endSec,
          },
        ],
      };
    }
    const list = byScene.get(st.scene) ?? [];
    list.push(st);
    byScene.set(st.scene, list);
  }

  const overlaps: Array<{ scene: string; firstStrokeId: string; secondStrokeId: string; overlapSec: number }> = [];
  for (const [scene, list] of byScene.entries()) {
    const sorted = [...list].sort((a, b) => a.startSec - b.startSec);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (curr.startSec < prev.endSec - 1e-6) {
        overlaps.push({
          scene,
          firstStrokeId: prev.strokeId,
          secondStrokeId: curr.strokeId,
          overlapSec: Number((prev.endSec - curr.startSec).toFixed(4)),
        });
      }
    }
  }
  return { valid: overlaps.length === 0, overlaps };
}

/**
 * Creates a non-destructive Hybrid Stickman Style from two distinct parent styles
 * while preserving both parents untouched in the catalogue.
 */
export function composeHybridStickmanStyle(
  primary: StickmanStylePreset,
  secondary: StickmanStylePreset,
  blendRatio = 0.6,
  customName?: { nameEn?: string; nameVi?: string },
): StickmanStylePreset {
  const r = Math.max(0.15, Math.min(0.85, blendRatio));
  const pctA = Math.round(r * 100);
  const pctB = 100 - pctA;
  const hybridSlug = `hybrid-${primary.styleId.toLowerCase()}-${secondary.styleId.toLowerCase()}-${pctA}`;

  return stickmanStylePresetSchema.parse({
    styleId: `HYB-${primary.styleId}+${secondary.styleId}`,
    slug: hybridSlug,
    version: 1,
    engineGroup: "HYBRID",
    isSystemCatalogue: false,
    parentStyleIds: [primary.styleId, secondary.styleId],
    hybridBlendRatio: r,
    nameEn: customName?.nameEn ?? `Hybrid (${pctA}% ${primary.styleId} + ${pctB}% ${secondary.styleId})`,
    nameVi: customName?.nameVi ?? `Phong cách Lai (${pctA}% ${primary.styleId} + ${pctB}% ${secondary.styleId})`,
    nameZh: "",
    characterGeometry: `${primary.characterGeometry} [Hybrid secondary accent (${pctB}%): ${secondary.characterGeometry}]`,
    facialExpressions: primary.facialExpressions,
    colorScheme: {
      backgroundHex: secondary.colorScheme.backgroundHex,
      primaryInkHex: primary.colorScheme.primaryInkHex,
      accentColors: Array.from(
        new Set([...primary.colorScheme.accentColors.slice(0, 2), ...secondary.colorScheme.accentColors.slice(0, 2)]),
      ),
      forbidTechnicalColorCodesInPrompt:
        primary.colorScheme.forbidTechnicalColorCodesInPrompt &&
        secondary.colorScheme.forbidTechnicalColorCodesInPrompt,
      summary: `Hybrid palette combining ${primary.styleId} character ink with ${secondary.styleId} atmospheric stage (${pctA}/${pctB}).`,
    },
    environmentTreatment: secondary.environmentTreatment,
    composition: `${primary.composition} Blended staging: ${secondary.composition}`,
    animationBehavior: primary.animationBehavior,
    narrativeCompatibility: {
      recommendedGenres: Array.from(
        new Set([
          ...primary.narrativeCompatibility.recommendedGenres,
          ...secondary.narrativeCompatibility.recommendedGenres,
        ]),
      ),
      suitableTopics: Array.from(
        new Set([
          ...primary.narrativeCompatibility.suitableTopics,
          ...secondary.narrativeCompatibility.suitableTopics,
        ]),
      ),
      supportedAspectRatios: ["9:16", "16:9"],
      typicalShotDurationSecRange: [
        Math.min(
          primary.narrativeCompatibility.typicalShotDurationSecRange[0],
          secondary.narrativeCompatibility.typicalShotDurationSecRange[0],
        ),
        Math.max(
          primary.narrativeCompatibility.typicalShotDurationSecRange[1],
          secondary.narrativeCompatibility.typicalShotDurationSecRange[1],
        ),
      ],
    },
    motionRestrictions: {
      maxPrincipalStateDwellSec:
        primary.motionRestrictions.maxPrincipalStateDwellSec ??
        secondary.motionRestrictions.maxPrincipalStateDwellSec,
      forbidLiquidMorphing:
        primary.motionRestrictions.forbidLiquidMorphing || secondary.motionRestrictions.forbidLiquidMorphing,
      forbidScissorLegWalk:
        primary.motionRestrictions.forbidScissorLegWalk || secondary.motionRestrictions.forbidScissorLegWalk,
      requireSinglePenStrokeQueue:
        primary.motionRestrictions.requireSinglePenStrokeQueue ||
        secondary.motionRestrictions.requireSinglePenStrokeQueue,
      lockedCameraRequired:
        primary.motionRestrictions.lockedCameraRequired && secondary.motionRestrictions.lockedCameraRequired,
      prohibitedVisualTells: Array.from(
        new Set([
          ...primary.motionRestrictions.prohibitedVisualTells,
          ...secondary.motionRestrictions.prohibitedVisualTells,
        ]),
      ),
    },
    frozenCharacterAnchorPrompt: `${primary.frozenCharacterAnchorPrompt} Stage & lighting treatment: ${secondary.environmentTreatment}`,
    mandatoryNegativePrompt: `${primary.mandatoryNegativePrompt}, ${secondary.mandatoryNegativePrompt}`,
  });
}

/**
 * Compiles a distinct, style-authentic keyframe + motion + negative prompt tuple for a shot
 * using the exact chosen StickmanStylePreset (never one generic stickman prompt!).
 */
export function compileStickmanShotPrompts(input: {
  style: StickmanStylePreset;
  aspectRatio: "9:16" | "16:9";
  actionSummary: string;
  cameraMove: string;
  framing: string;
  injectedAssetDescriptors: string[];
  plannedDurationSec: number;
}): {
  keyframePrompt: string;
  motionPrompt: string;
  negativePrompt: string;
} {
  const { style, aspectRatio, actionSummary, cameraMove, framing, injectedAssetDescriptors, plannedDurationSec } =
    input;
  const orientationText = aspectRatio === "9:16" ? "vertical 9:16 portrait" : "horizontal 16:9 landscape";

  const colorClause = style.colorScheme.forbidTechnicalColorCodesInPrompt
    ? style.colorScheme.summary.replace(/#[0-9A-Fa-f]{6}/g, "").trim()
    : `${style.colorScheme.summary} (background ${style.colorScheme.backgroundHex}, primary ink ${style.colorScheme.primaryInkHex})`;

  const assetClause =
    injectedAssetDescriptors.length > 0
      ? `Canonical Cast & Props: ${injectedAssetDescriptors.join(" | ")}.`
      : "";

  const keyframePrompt = [
    `[${style.styleId} — ${style.nameEn}] STRICT ASPECT RATIO LOCK: ${orientationText}.`,
    style.frozenCharacterAnchorPrompt,
    `Character geometry: ${style.characterGeometry}`,
    `Expressions: ${style.facialExpressions}`,
    `Palette: ${colorClause}.`,
    `Environment & Composition (${framing}): ${style.environmentTreatment} ${style.composition}`,
    assetClause,
    `Action state: ${actionSummary}`,
  ]
    .filter(Boolean)
    .join(" ");

  const restrictionClauses: string[] = [];
  if (style.motionRestrictions.forbidLiquidMorphing) {
    restrictionClauses.push("no abstract liquid morphing");
  }
  if (style.motionRestrictions.forbidScissorLegWalk) {
    restrictionClauses.push("whole-cel pose transitions only, zero scissor-leg jointed walk");
  }
  if (style.motionRestrictions.requireSinglePenStrokeQueue) {
    restrictionClauses.push("sequential single-pen stroke growth with natural pen lifts");
  }
  if (style.motionRestrictions.maxPrincipalStateDwellSec !== null) {
    restrictionClauses.push(
      `meaningful visual state progression within <=${style.motionRestrictions.maxPrincipalStateDwellSec}s`,
    );
  }

  const motionPrompt = [
    `Timed ${plannedDurationSec.toFixed(1)}s ${style.styleId} animation (${orientationText}), camera: ${style.motionRestrictions.lockedCameraRequired ? "locked static frame" : cameraMove}.`,
    `Action performance: ${actionSummary}.`,
    `Animation grammar: ${style.animationBehavior}`,
    restrictionClauses.length > 0 ? `Motion discipline: ${restrictionClauses.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const negativePrompt = Array.from(
    new Set([
      ...style.mandatoryNegativePrompt.split(",").map((s) => s.trim()),
      ...style.motionRestrictions.prohibitedVisualTells,
    ]),
  )
    .filter(Boolean)
    .join(", ");

  return { keyframePrompt, motionPrompt, negativePrompt };
}

let stickmanSeeded = false;

async function writeStickmanMirror(slug: string, version: number, preset: StickmanStylePreset): Promise<void> {
  try {
    const p = resolveKey(`director/stickman-styles/${slug}-v${version}.json`);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, JSON.stringify(preset, null, 2), "utf8");
  } catch {
    // Safe fallback when build-time env secrets are absent
  }
}

export async function ensureStickmanCatalogueSeeded(): Promise<void> {
  if (stickmanSeeded) return;
  for (const preset of EXTRACTED_STICKMAN_CATALOGUE) {
    await writeStickmanMirror(preset.slug, preset.version, preset);
    try {
      await db
        .insert(directorStickmanStyles)
        .values({
          styleId: preset.styleId,
          slug: preset.slug,
          version: preset.version,
          engineGroup: preset.engineGroup,
          isSystemCatalogue: true,
          parentStyleIds: preset.parentStyleIds,
          nameEn: preset.nameEn,
          nameVi: preset.nameVi,
          payload: preset,
        })
        .onConflictDoNothing();
    } catch {
      // Fallback gracefully when running offline before DB push
    }
  }
  stickmanSeeded = true;
}

export function resetStickmanSeedFlagForTests(): void {
  stickmanSeeded = false;
}

export async function listStickmanStyles(): Promise<StickmanStylePreset[]> {
  await ensureStickmanCatalogueSeeded();
  try {
    const rows = await db
      .select()
      .from(directorStickmanStyles)
      .orderBy(desc(directorStickmanStyles.version));
    if (rows.length >= EXTRACTED_STICKMAN_CATALOGUE.length) {
      return rows.map((r) => stickmanStylePresetSchema.parse(r.payload));
    }
  } catch {
    // Fallback to mirror/in-memory
  }

  try {
    const dir = resolveKey("director/stickman-styles");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
    const out: StickmanStylePreset[] = [];
    for (const f of files) {
      out.push(stickmanStylePresetSchema.parse(JSON.parse(await readFile(path.join(dir, f), "utf8"))));
    }
    if (out.length > 0) return out;
  } catch {
    // Ignore
  }
  return EXTRACTED_STICKMAN_CATALOGUE;
}

export async function getStickmanStyleByIdOrSlug(idOrSlug: string): Promise<StickmanStylePreset> {
  const all = await listStickmanStyles();
  const norm = idOrSlug.trim().toLowerCase();
  return (
    all.find(
      (s) =>
        s.styleId.toLowerCase() === norm ||
        s.slug.toLowerCase() === norm ||
        (norm === "a1" && s.styleId === "A1-LIGHT") ||
        (norm === "a2" && s.styleId === "A2A"),
    ) ?? EXTRACTED_STICKMAN_CATALOGUE[0]
  );
}

/**
 * Saves or versions a Custom or Hybrid Stickman Style (`version = prev + 1` on existing slug,
 * never mutating prior versions!).
 */
export async function saveVersionedCustomStickmanStyle(
  input: Omit<StickmanStylePreset, "version" | "isSystemCatalogue"> & { slug?: string },
): Promise<StickmanStylePreset> {
  await ensureStickmanCatalogueSeeded();
  const all = await listStickmanStyles();
  const cleanSlug =
    (input.slug ?? input.styleId)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || `custom-stickman-${randomUUID().slice(0, 6)}`;

  const existingVersions = all.filter((s) => s.slug === cleanSlug).map((s) => s.version);
  const nextVersion = existingVersions.length > 0 ? Math.max(...existingVersions) + 1 : 1;

  const preset = stickmanStylePresetSchema.parse({
    ...input,
    slug: cleanSlug,
    version: nextVersion,
    isSystemCatalogue: false,
  });

  await writeStickmanMirror(preset.slug, preset.version, preset);
  try {
    await db.insert(directorStickmanStyles).values({
      styleId: preset.styleId,
      slug: preset.slug,
      version: preset.version,
      engineGroup: preset.engineGroup,
      isSystemCatalogue: false,
      parentStyleIds: preset.parentStyleIds,
      nameEn: preset.nameEn,
      nameVi: preset.nameVi,
      payload: preset,
    });
  } catch {
    // Mirror persisted
  }
  return preset;
}
