import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  comfyWorkflowTemplateSchema,
  compiledGenerationPacketSchema,
  generationJobRecordSchema,
  musePromptGrammarRuleSchema,
  verifiedProviderModelCapabilitiesSchema,
} from "../src/lib/generation/schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemasDir = path.resolve(__dirname, "..", "schemas");
mkdirSync(schemasDir, { recursive: true });

const exportsList: [string, z.ZodTypeAny, string][] = [
  [
    "verified-provider-model-capabilities.v5.schema.json",
    verifiedProviderModelCapabilitiesSchema,
    "MoonReel v5 Verified 21-Dimension Provider & Model Capabilities",
  ],
  [
    "muse-prompt-grammar-rule.v5.schema.json",
    musePromptGrammarRuleSchema,
    "MoonReel v5 Muse Prompt Intelligence Reusable Grammar Rule",
  ],
  [
    "compiled-generation-packet.v5.schema.json",
    compiledGenerationPacketSchema,
    "MoonReel v5 Compiled 19-Section Generation Packet (Keyframe & Video)",
  ],
  [
    "comfyui-workflow-template.v5.schema.json",
    comfyWorkflowTemplateSchema,
    "MoonReel v5 Allowlisted External ComfyUI Workflow Template",
  ],
  [
    "generation-job-record.v5.schema.json",
    generationJobRecordSchema,
    "MoonReel v5 Idempotent & Quota-Aware Generation Job Record",
  ],
];

for (const [filename, zodSchema, title] of exportsList) {
  const jsonSchema = z.toJSONSchema(zodSchema, { target: "draft-2020-12" });
  const enriched = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    ...jsonSchema,
  };
  const outPath = path.join(schemasDir, filename);
  writeFileSync(outPath, `${JSON.stringify(enriched, null, 2)}\n`, "utf8");
  console.log(`Exported ${filename}`);
}
