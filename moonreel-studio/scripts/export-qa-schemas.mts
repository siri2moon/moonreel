import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  genreFidelityEvaluationSchema,
  genreFidelityRubricWeightsSchema,
  projectQualityInspectionSchema,
  shotQualityInspectionSchema,
  targetedCorrectionPlanSchema,
} from "../src/lib/qa/schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemasDir = path.resolve(__dirname, "..", "schemas");
mkdirSync(schemasDir, { recursive: true });

const exportsList: [string, z.ZodTypeAny, string][] = [
  [
    "shot-quality-inspection.v7.schema.json",
    shotQualityInspectionSchema,
    "MoonReel v7 17-Check Shot-Level Quality Inspection & Rejected Frame Evidence",
  ],
  [
    "project-quality-inspection.v7.schema.json",
    projectQualityInspectionSchema,
    "MoonReel v7 16-Check Project-Level Quality & Signal Integrity Inspection",
  ],
  [
    "genre-fidelity-rubric-weights.v7.schema.json",
    genreFidelityRubricWeightsSchema,
    "MoonReel v7 Configurable 100-Point Genre Fidelity Rubric",
  ],
  [
    "genre-fidelity-evaluation.v7.schema.json",
    genreFidelityEvaluationSchema,
    "MoonReel v7 Genre Fidelity Evaluation, Separate Confidence & Hard Rejections",
  ],
  [
    "targeted-correction-plan.v7.schema.json",
    targetedCorrectionPlanSchema,
    "MoonReel v7 Surgical Shot-Scoped Targeted Correction Plan",
  ],
];

for (const [filename, zodSchema, title] of exportsList) {
  const jsonSchema = z.toJSONSchema(zodSchema, { target: "draft-2020-12" });
  const enriched = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    ...jsonSchema,
  };
  writeFileSync(path.join(schemasDir, filename), `${JSON.stringify(enriched, null, 2)}\n`, "utf8");
  console.log(`Exported ${filename}`);
}
