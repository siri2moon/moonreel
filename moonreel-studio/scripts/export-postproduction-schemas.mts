import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  audioFirstProductionPlanSchema,
  batchCampaignSchema,
  extractedShortCandidateSchema,
  resourceUsageReportSchema,
  stockMediaAttributionSchema,
  unifiedRenderJobSpecSchema,
} from "../src/lib/postproduction/schema";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemasDir = path.resolve(__dirname, "..", "schemas");
mkdirSync(schemasDir, { recursive: true });

const exportsList: [string, z.ZodTypeAny, string][] = [
  [
    "unified-render-job-spec.v6.schema.json",
    unifiedRenderJobSpecSchema,
    "MoonReel v6 Unified 10-Source Timeline Render Job Specification",
  ],
  [
    "audio-first-production-plan.v6.schema.json",
    audioFirstProductionPlanSchema,
    "MoonReel v6 Cryptographically Locked Audio-First Production Plan",
  ],
  [
    "stock-media-attribution.v6.schema.json",
    stockMediaAttributionSchema,
    "MoonReel v6 External Stock Media Provenance & License Record",
  ],
  [
    "batch-campaign.v6.schema.json",
    batchCampaignSchema,
    "MoonReel v6 Multi-Project Batch Campaign & Honest Verified Quota Estimate",
  ],
  [
    "extracted-short-candidate.v6.schema.json",
    extractedShortCandidateSchema,
    "MoonReel v6 Approval-Gated Configurable Short Candidate",
  ],
  [
    "resource-usage-report.v6.schema.json",
    resourceUsageReportSchema,
    "MoonReel v6 Post-Production Resource Usage & A/V Sync Telemetry Report",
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
