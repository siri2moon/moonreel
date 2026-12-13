import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  directorProductionSessionSchema,
  handDrawnShotSpecSchema,
  multiLevelTimelineSchema,
  stickmanStylePresetSchema,
  universalConsistencyAssetSchema,
} from "../src/lib/director/schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMAS_DIR = path.resolve(__dirname, "../schemas");

const targets = [
  [
    "stickman-style-preset.v4.schema.json",
    stickmanStylePresetSchema,
    "MoonReel Stickman Style Engine Preset Schema v4.0",
  ],
  [
    "hand-drawn-shot-spec.v4.schema.json",
    handDrawnShotSpecSchema,
    "MoonReel Multilingual Hand-Drawn Style Engine Shot Schema v4.0",
  ],
  [
    "universal-consistency-asset.v4.schema.json",
    universalConsistencyAssetSchema,
    "MoonReel Universal Multi-Entity Consistency Asset Schema v4.0",
  ],
  [
    "multi-level-timeline.v4.schema.json",
    multiLevelTimelineSchema,
    "MoonReel 5-Tier Decoupled Multi-Level Director Timeline Schema v4.0",
  ],
  [
    "director-production-session.v4.schema.json",
    directorProductionSessionSchema,
    "MoonReel Universal Film Director Production Session Schema v4.0",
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
