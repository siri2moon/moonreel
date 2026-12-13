import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  nicheChannelDnaProfileSchema,
  reusableStylePresetPayloadSchema,
  sixteenLayerVideoDnaSchema,
  videoDnaExportBundleSchema,
} from "../src/lib/video-dna/schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMAS_DIR = path.resolve(__dirname, "../schemas");

const targets = [
  [
    "sixteen-layer-video-dna.v3.schema.json",
    sixteenLayerVideoDnaSchema,
    "MoonReel 16-Layer Executable Video DNA Schema v3.0",
  ],
  [
    "reusable-style-preset.v3.schema.json",
    reusableStylePresetPayloadSchema,
    "MoonReel Decoupled Reusable Visual Style Preset Schema v3.0",
  ],
  [
    "niche-channel-dna-profile.v3.schema.json",
    nicheChannelDnaProfileSchema,
    "MoonReel Niche Channel DNA Production Profile Schema v3.0",
  ],
  [
    "video-dna-export-bundle.v3.schema.json",
    videoDnaExportBundleSchema,
    "MoonReel Portable Video DNA Template Export Bundle Schema v3.0",
  ],
] as const;

for (const [filename, schema, title] of targets) {
  const jsonSchema = z.toJSONSchema(schema, { target: "draft-2020-12" });
  const enriched = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    ...jsonSchema,
  };
  const outPath = path.join(SCHEMAS_DIR, filename);
  writeFileSync(outPath, `${JSON.stringify(enriched, null, 2)}\n`, "utf8");
  console.log(`Exported ${filename} (${JSON.stringify(enriched).length} bytes)`);
}
