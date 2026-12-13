import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STARTER_STYLE_PRESETS,
  buildStarterSixteenLayerDna,
  computeDnaChecksum,
} from "../src/lib/video-dna/defaults";
import {
  sixteenLayerVideoDnaSchema,
  videoDnaExportBundleSchema,
  type VideoDnaExportBundle,
} from "../src/lib/video-dna/schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "../starter-dna-library");
fs.mkdirSync(OUT_DIR, { recursive: true });

const EXPORTED_AT = "2026-12-09T09:15:00Z";

interface StarterSpec {
  filename: string;
  slug: string;
  name: string;
  description: string;
  genreSlug: string;
  subgenreSlug: string;
  visualFamilySlug: string;
  aspectRatio: "9:16" | "16:9";
  stylePresetSlug: string | null;
  customize?: (dna: ReturnType<typeof buildStarterSixteenLayerDna>) => void;
}

const specs: StarterSpec[] = [
  {
    filename: "stickman-b1-explainer.dna.json",
    slug: "stickman-b1-explainer",
    name: "Stickman B1 Minimalist Finance & Productivity Explainer",
    description:
      "Clean #FDFDFC off-white canvas, geometric stick-figure acting, 3-5s semantic beats, and locked tripod framing for high-retention vertical explainers.",
    genreSlug: "education",
    subgenreSlug: "finance-productivity",
    visualFamilySlug: "stickman-2d",
    aspectRatio: "9:16",
    stylePresetSlug: null,
    customize: (dna) => {
      dna.visual.params.fixedCanvasHex = "#FDFDFC";
      dna.visual.params.mediumDescriptor =
        "Clean minimalist 2D vector stickman animation with bold black ink linework on #FDFDFC off-white ground";
      dna.camera.params.lockedTripodOnly = true;
    },
  },
  {
    filename: "hand-drawn-crayon-f8f6ef.dna.json",
    slug: "hand-drawn-crayon-f8f6ef",
    name: "Hand-Drawn Warm Paper Wax-Crayon Explainer (#F8F6EF)",
    description:
      "Anti-flicker #F8F6EF cream paper canvas, 3 saturated wax-crayon semantic accents, 2-4 word keyword labels, and 15% bottom caption safe zone.",
    genreSlug: "education",
    subgenreSlug: "visual-metaphor-explainer",
    visualFamilySlug: "hand-drawn",
    aspectRatio: "9:16",
    stylePresetSlug: "warm-paper-wax-crayon",
  },
  {
    filename: "cinematic-lowkey-horror-mystery.dna.json",
    slug: "cinematic-lowkey-horror-mystery",
    name: "Cinematic Low-Key Folklore Horror & Mystery",
    description:
      "16:9 35mm low-key chiaroscuro lighting (#141824 shadow anchor), strict 180-degree spatial axis lock, -14 LUFS narrative mix, and >=0.4s dramatic pre-payoff silence.",
    genreSlug: "horror",
    subgenreSlug: "folklore-mystery",
    visualFamilySlug: "cinematic-ai",
    aspectRatio: "16:9",
    stylePresetSlug: null,
    customize: (dna) => {
      dna.content.params.domainSlug = "fiction-narrative";
      dna.visual.params.fixedCanvasHex = null;
      dna.visual.params.mediumDescriptor =
        "35mm anamorphic low-key atmospheric mystery cinematography with practical lantern motivation and subtle film grain";
      dna.colorAndLighting.params.contrastProfile = "low_key";
      dna.sound.params.cutAlignedSfxAccents = true;
    },
  },
  {
    filename: "deterministic-code-motion-graphics.dna.json",
    slug: "deterministic-code-motion-graphics",
    name: "Deterministic Zero-Quota Code Motion Graphics & Data Charts",
    description:
      "100% deterministic local SVG-to-MP4 kinetic typography, diagrams, and animated bar/line charts with zero external diffusion quota consumption.",
    genreSlug: "education",
    subgenreSlug: "data-motion-graphics",
    visualFamilySlug: "motion-graphics",
    aspectRatio: "16:9",
    stylePresetSlug: null,
    customize: (dna) => {
      dna.visual.params.fixedCanvasHex = "#0F172A";
      dna.visual.params.mediumDescriptor =
        "Crisp vector motion graphics and kinetic data visualization rendered deterministically at 24fps";
      dna.generation.params.defaultProviderId = "code-motion";
      dna.generation.params.workflowMode = "code_motion_deterministic";
    },
  },
  {
    filename: "audio-first-longform-story.dna.json",
    slug: "audio-first-longform-story",
    name: "Audio-First Long-Form Narrative Story (SHA-256 Voice Lock)",
    description:
      "Preserves uploaded master narration bit-for-bit, aligns chapterized visuals to acoustic silence boundaries, and enforces strict pan/zoom prohibition when static atmospheric plates are locked.",
    genreSlug: "storytelling",
    subgenreSlug: "longform-audio-narrative",
    visualFamilySlug: "illustrated-story",
    aspectRatio: "16:9",
    stylePresetSlug: null,
    customize: (dna) => {
      dna.content.params.domainSlug = "fiction-narrative";
      dna.timeline.params.targetTotalDurationSecRange = [300, 1800];
      dna.timeline.params.masterClock = "voice";
      dna.camera.params.lockedTripodOnly = true;
      dna.camera.prohibitedCharacteristics.push("unauthorized artificial zoompan on locked plates");
    },
  },
];

for (const spec of specs) {
  const dna = buildStarterSixteenLayerDna({
    mainGenreSlug: spec.genreSlug,
    subgenreSlug: spec.subgenreSlug,
    visualFamilySlug: spec.visualFamilySlug,
    aspectRatio: spec.aspectRatio,
  });
  if (spec.customize) {
    spec.customize(dna);
  }
  const validatedDna = sixteenLayerVideoDnaSchema.parse(dna);
  const matchedPreset = spec.stylePresetSlug
    ? STARTER_STYLE_PRESETS.find((p) => p.slug === spec.stylePresetSlug) ?? null
    : null;

  const bundle: VideoDnaExportBundle = videoDnaExportBundleSchema.parse({
    bundleFormat: "moonreel-video-dna-bundle",
    bundleVersion: "3.0",
    exportedAt: EXPORTED_AT,
    template: {
      slug: spec.slug,
      name: spec.name,
      description: spec.description,
      hierarchyLevel: "GENRE",
      genreSlug: spec.genreSlug,
      subgenreSlug: spec.subgenreSlug,
      maturity: "APPROVED_PRODUCTION",
      lifecycleStatus: "APPROVED",
    },
    version: {
      versionNumber: 1,
      changeSummary: "Official v1.0 IP-sanitized starter Video DNA bundle",
      checksumSha256: computeDnaChecksum(validatedDna),
      sixteenLayers: validatedDna,
    },
    stylePreset: matchedPreset
      ? {
          slug: matchedPreset.slug,
          name: matchedPreset.nameEn,
          payload: matchedPreset.payload,
        }
      : null,
  });

  fs.writeFileSync(
    path.join(OUT_DIR, spec.filename),
    `${JSON.stringify(bundle, null, 2)}\n`,
    "utf8",
  );
}

const readme = `# MoonReel Video DNA Starter Library (v1.0)

This directory contains **5 schema-validated, IP-sanitized, 16-layer Video DNA starter bundles** conforming to \`schemas/video-dna-export-bundle.v3.schema.json\`. Any bundle can be imported directly via **Video DNA Library** (\`/[lang]/dna\`) or \`POST /api/dna\` (\`action: "import_bundle"\`).

| Bundle File | Primary Genre | Visual Medium | Aspect Ratio | Key Production Guarantees |
| :--- | :--- | :--- | :--- | :--- |
| \`stickman-b1-explainer.dna.json\` | \`education\` | \`stickman-2d\` | \`9:16\` | Locked \`#FDFDFC\` canvas, tripod-only framing, 3s hook deadline |
| \`hand-drawn-crayon-f8f6ef.dna.json\` | \`education\` | \`hand-drawn\` | \`9:16\` | Anti-flicker \`#F8F6EF\` warm paper, 3 wax-crayon accents, 15% caption safe band |
| \`cinematic-lowkey-horror-mystery.dna.json\` | \`horror\` | \`cinematic-ai\` | \`16:9\` | 35mm low-key chiaroscuro, \`-14 LUFS\` EBU R128, \`>= 0.4s\` pre-payoff silence |
| \`deterministic-code-motion-graphics.dna.json\` | \`education\` | \`motion-graphics\` | \`16:9\` | Zero-quota deterministic local SVG-to-MP4 charts & kinetic typography |
| \`audio-first-longform-story.dna.json\` | \`storytelling\` | \`illustrated-story\` | \`16:9\` | Voice master clock (\`300-1800s\`), locked SHA-256 narration & prohibited pan/zoom |
`;

fs.writeFileSync(path.join(OUT_DIR, "README.md"), readme, "utf8");
console.log(`Exported ${specs.length} starter Video DNA bundles to ${OUT_DIR}`);
