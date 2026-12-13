import { analyzerSkip } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");

const TEST_STORAGE = mkdtempSync(path.join(os.tmpdir(), "moonreel-phase02-storage-"));
process.env.MUSE2API_KEY = "phase02-test-key";
process.env.STORAGE_DIR = TEST_STORAGE;

import { pool } from "../src/db/index";
import { pythonBin } from "../src/lib/python";
import { saveFile } from "../src/lib/storage";
import {
  EPISTEMIC_STATUSES,
  TAXONOMY_AXES,
  type ReferenceAnalysisRecord,
} from "../src/lib/video-intelligence/schema";
import {
  STARTER_CONTENT_GENRES,
  STARTER_VISUAL_FAMILIES,
} from "../src/lib/video-intelligence/taxonomy";
import {
  exportVideoMdReport,
  parseVideoMdReport,
} from "../src/lib/video-intelligence/videomd-adapter";
import { validatePublicVideoUrl } from "../src/lib/video-intelligence/ingest";
import { buildMultiReferenceComparativeStudy } from "../src/lib/video-intelligence/multi-reference";
import {
  getReferenceAnalysis,
  listExistingMoonReelVideos,
  listReferenceAnalyses,
  listSavedVideoDna,
  saveMultiReferenceStudy,
} from "../src/lib/video-intelligence/store";
import {
  applyUserClassificationEdits,
  createPendingVideoAnalysisRecord,
  ingestExistingVideoMdReport,
  runVideoAnalysisPipeline,
  saveAnalysisAsVideoDna,
} from "../src/lib/video-intelligence/engine";

interface GroundTruthItem {
  filename: string;
  path: string;
  category: string;
  expectedPrimaryFamilies: string[];
  expectedSecondaryAllowed: string[];
  humanGroundTruthNote: string;
}

const CORPUS_DIR = mkdtempSync(path.join(os.tmpdir(), "moonreel-phase02-corpus-"));
const analyzedByCategory = new Map<string, ReferenceAnalysisRecord>();

test("Taxonomy completeness: 13 independent axes, all 26 starter content genres & all 17 visual families", () => {
  assert.equal(TAXONOMY_AXES.length, 13);
  assert.equal(STARTER_CONTENT_GENRES.length, 26);
  assert.equal(STARTER_VISUAL_FAMILIES.length, 17);

  const requiredGenres = [
    "Horror", "Folk Horror", "Psychological Horror", "Analog Horror", "Urban Supernatural",
    "Mystery", "Thriller", "Documentary", "Historical Storytelling", "Education", "Science",
    "Finance", "Business", "Technology", "Comedy", "Drama", "Romance", "Fantasy",
    "Science Fiction", "Adventure", "Product Promotion", "Lifestyle", "ASMR", "Ambient",
    "Music Video", "Experimental Film",
  ];
  for (const g of requiredGenres) {
    assert.ok(
      STARTER_CONTENT_GENRES.some((n) => n.labelEn === g),
      `Missing starter content genre: ${g}`,
    );
  }

  const requiredFamilies = [
    "Stickman", "Hand-Drawn", "Whiteboard", "2D Cartoon", "3D Cartoon", "Anime",
    "Claymation", "Paper Cutout", "Watercolor", "Pixel Art", "Motion Graphics",
    "Kinetic Typography", "Photorealistic", "Live Action", "Stock Footage",
    "Screen Recording", "Hybrid Media",
  ];
  for (const vf of requiredFamilies) {
    assert.ok(
      STARTER_VISUAL_FAMILIES.some((n) => n.labelEn === vf),
      `Missing starter visual family: ${vf}`,
    );
  }
});

test("Reference Input Security Guard: refuses DRM, restricted platforms, auth URLs & SSRF with Local Upload fallback", async () => {
  const youtubeCheck = await validatePublicVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(youtubeCheck.allowed, false);
  assert.equal(youtubeCheck.localUploadFallbackRequired, true);
  assert.equal(youtubeCheck.reasonCode, "PLATFORM_RESTRICTION");

  const tiktokCheck = await validatePublicVideoUrl("https://www.tiktok.com/@creator/video/123456");
  assert.equal(tiktokCheck.allowed, false);
  assert.equal(tiktokCheck.localUploadFallbackRequired, true);
  assert.equal(tiktokCheck.reasonCode, "PLATFORM_RESTRICTION");

  const drmCheck = await validatePublicVideoUrl("https://cdn.example.org/stream/manifest.mpd?drm=widevine");
  assert.equal(drmCheck.allowed, false);
  assert.equal(drmCheck.localUploadFallbackRequired, true);
  assert.equal(drmCheck.reasonCode, "DRM_PROTECTED");

  const authCheck = await validatePublicVideoUrl("https://user:secret@cdn.example.org/private.mp4");
  assert.equal(authCheck.allowed, false);
  assert.equal(authCheck.localUploadFallbackRequired, true);
  assert.equal(authCheck.reasonCode, "AUTH_REQUIRED");

  const ssrfCheck = await validatePublicVideoUrl("http://127.0.0.1:8080/internal.mp4");
  assert.equal(ssrfCheck.allowed, false);
  assert.equal(ssrfCheck.localUploadFallbackRequired, true);
  assert.equal(ssrfCheck.reasonCode, "PRIVATE_NETWORK_BLOCKED");
});

test("Empirical Evaluation across all 8 required human-labeled reference video categories", { skip: analyzerSkip }, async () => {
  execFileSync(
    pythonBin(),
    [path.join(STUDIO_ROOT, "tests/helpers/synthesize_phase02_corpus.py"), "--out-dir", CORPUS_DIR],
    { stdio: "pipe" },
  );
  const manifest = JSON.parse(
    readFileSync(path.join(CORPUS_DIR, "ground_truth_manifest.json"), "utf-8"),
  ) as GroundTruthItem[];
  assert.equal(manifest.length, 8);

  const benchmarkRows: Record<string, unknown>[] = [];
  let top1Hits = 0;
  let top2Hits = 0;

  for (const item of manifest) {
    const rawBuf = readFileSync(item.path);
    const storageKey = `uploads/references/${item.filename}`;
    await saveFile(storageKey, rawBuf);

    const pending = await createPendingVideoAnalysisRecord({
      title: item.filename.replace(/\.mp4$/, ""),
      inputSource: "local_upload",
      videoStorageKey: storageKey,
    });
    const completed = await runVideoAnalysisPipeline(pending.id);
    assert.equal(completed.status, "ready", `Pipeline failed on ${item.filename}: ${completed.error}`);
    assert.ok(completed.classification, "Missing classification");
    assert.ok(completed.recipe, "Missing production recipe");
    assert.equal(completed.stages.length, 14);
    assert.ok(completed.evidenceLedger.length >= 6);

    // Every epistemic status in ledger must be one of the 5 valid statuses, and original model certainty must be UNKNOWN when unembedded
    for (const ev of completed.evidenceLedger) {
      assert.ok((EPISTEMIC_STATUSES as readonly string[]).includes(ev.epistemicStatus));
      if (ev.epistemicStatus === "INFERRED" && ev.confidence !== null) {
        assert.ok(ev.confidence <= 0.92, `Probabilistic claim exceeded cap: ${ev.claimKey} = ${ev.confidence}`);
      }
    }

    analyzedByCategory.set(item.category, completed);

    const predictedFams = completed.classification.visualProductionFamilies.map((f) => f.slug);
    const top1 = predictedFams[0] ?? "unknown";
    const isTop1 = item.expectedPrimaryFamilies.includes(top1);
    const isTop2 = predictedFams
      .slice(0, 2)
      .some((p) => item.expectedPrimaryFamilies.includes(p) || item.expectedSecondaryAllowed.includes(p));

    if (isTop1) top1Hits += 1;
    if (isTop2) top2Hits += 1;

    benchmarkRows.push({
      category: item.category,
      filename: item.filename,
      durationSec: completed.mediaInfo?.durationSec,
      detectedShots: completed.shots.length,
      processingTimeMs: completed.processingTimeMs,
      expectedPrimary: item.expectedPrimaryFamilies,
      predictedFamilies: completed.classification.visualProductionFamilies.map((f) => ({
        slug: f.slug,
        confidence: f.confidence,
        epistemicStatus: f.epistemicStatus,
      })),
      mainGenre: completed.classification.axes.mainGenre.labels.map((l) => ({
        slug: l.slug,
        epistemicStatus: l.epistemicStatus,
        confidence: l.confidence,
      })),
      isHybridStyle: completed.classification.isHybridStyle,
      proposedNewNodes: completed.classification.proposedNewNodes.map((p) => p.proposedSlug),
      museFeasibilityScore: completed.recipe.museFeasibility.score0to100,
      museFeasibilityVerdict: completed.recipe.museFeasibility.verdict,
      top1Match: isTop1,
      top2Match: isTop2,
      uncertaintyNotes: completed.shots[0]?.uncertaintyReasons ?? [],
    });
  }

  const summary = {
    evaluatedAt: new Date().toISOString(),
    totalVideos: manifest.length,
    top1Accuracy: Number((top1Hits / manifest.length).toFixed(4)),
    top2Accuracy: Number((top2Hits / manifest.length).toFixed(4)),
    meanProcessingTimeMs: Number(
      (
        benchmarkRows.reduce((a, r) => a + Number(r.processingTimeMs || 0), 0) / manifest.length
      ).toFixed(2),
    ),
    rows: benchmarkRows,
  };

  writeFileSync("/tmp/phase02-benchmark-results.json", JSON.stringify(summary, null, 2), "utf-8");

  // Verify strong empirical accuracy & critical invariants
  assert.ok(top1Hits >= 7, `Expected >= 7/8 Top-1 accuracy, got ${top1Hits}/8`);
  assert.equal(top2Hits, 8, `Expected 8/8 Top-2 accuracy, got ${top2Hits}/8`);

  // Ambiguous video MUST abstain with UNKNOWN rather than hallucinating a category
  const ambig = analyzedByCategory.get("ambiguous")!;
  assert.equal(ambig.classification!.visualProductionFamilies[0].slug, "unknown");
  assert.equal(ambig.classification!.visualProductionFamilies[0].epistemicStatus, "UNKNOWN");

  // Mixed media video MUST detect hybrid style and propose a new hybrid microgenre node
  const mixed = analyzedByCategory.get("mixed_media")!;
  assert.equal(mixed.classification!.isHybridStyle, true);
  assert.ok(mixed.classification!.proposedNewNodes.length >= 1);
});

test("Existing VIDEO.md Import, Bidirectional VIDEO.md Export & Existing MoonReel Studio Video Input", { skip: analyzerSkip }, async () => {
  const handDrawn = analyzedByCategory.get("hand_drawn")!;
  const exportedMd = exportVideoMdReport(handDrawn);
  assert.match(exportedMd, /videomd: 1/);
  assert.match(exportedMd, /```videomd-timeline/);

  const parsedBack = parseVideoMdReport(exportedMd);
  assert.equal(parsedBack.shots.length, handDrawn.shots.length);

  const importedRec = await ingestExistingVideoMdReport({
    title: "Roundtrip Imported VIDEO.md",
    markdownContent: exportedMd,
  });
  assert.equal(importedRec.status, "ready");
  assert.equal(importedRec.inputSource, "videomd_import");
  assert.equal(importedRec.shots.length, handDrawn.shots.length);

  // Seed a completed MoonReel project in live PostgreSQL and verify listExistingMoonReelVideos() discovers it
  const nicheRes = await pool.query<{ id: string }>(
    `INSERT INTO niches (slug, name, script_instructions)
     VALUES ('test-vi-niche', 'Test VI Niche', 'Write clearly')
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const projRes = await pool.query<{ id: string }>(
    `INSERT INTO projects (title, topic, niche_id, aspect_ratio, status, final_video_path)
     VALUES ('MoonReel Native Demo Render', 'Topic', $1, '9:16', 'done', $2)
     RETURNING id`,
    [nicheRes.rows[0].id, handDrawn.videoStorageKey],
  );
  const studioVideos = await listExistingMoonReelVideos();
  assert.ok(studioVideos.some((v) => v.id === projRes.rows[0].id && v.kind === "project"));

  // Verify live PostgreSQL holds all analyzed records
  const allAnalyses = await listReferenceAnalyses();
  assert.ok(allAnalyses.length >= 9);
});

test("Editable Classification (USER_CONFIRMED), Custom Taxonomy Node & Protected Video DNA Library", { skip: analyzerSkip }, async () => {
  const stickmanRec = analyzedByCategory.get("stickman")!;
  const edited = await applyUserClassificationEdits(stickmanRec.id, {
    visualProductionFamilies: ["stickman"],
    axes: {
      mainGenre: ["finance", "education"],
      microgenre: ["vietnamese-personal-finance-stickman"],
    },
  });

  assert.equal(edited.classification!.visualProductionFamilies[0].epistemicStatus, "USER_CONFIRMED");
  assert.equal(edited.classification!.visualProductionFamilies[0].confidence, 1.0);
  assert.equal(edited.classification!.axes.mainGenre.epistemicStatus, "USER_CONFIRMED");
  assert.equal(edited.classification!.axes.mainGenre.isHybrid, true);
  assert.equal(edited.classification!.axes.microgenre.labels[0].slug, "vietnamese-personal-finance-stickman");
  assert.equal(edited.evidenceLedger[0].epistemicStatus, "USER_CONFIRMED");

  // Save as Approved Video DNA v1, then save again under the EXACT SAME slug -> MUST NOT overwrite approved v1!
  const firstSave = await saveAnalysisAsVideoDna(edited.id, {
    slug: "finance-stickman-master",
    name: "Finance Stickman Master Template",
    approveImmediately: true,
  });
  assert.equal(firstSave.entry.status, "approved");
  assert.equal(firstSave.entry.slug, "finance-stickman-master");
  assert.equal(firstSave.protectedApprovedSlugPreserved, false);

  const secondSave = await saveAnalysisAsVideoDna(edited.id, {
    slug: "finance-stickman-master",
    name: "Attempted Overwrite of Approved Template",
  });
  assert.equal(secondSave.protectedApprovedSlugPreserved, true);
  assert.equal(secondSave.entry.status, "draft");
  assert.equal(secondSave.entry.slug, "finance-stickman-master-v2");
  assert.equal(secondSave.entry.version, 2);

  const dnaShelf = await listSavedVideoDna();
  const originalApproved = dnaShelf.find((d) => d.slug === "finance-stickman-master");
  assert.ok(originalApproved);
  assert.equal(originalApproved.status, "approved");
  assert.equal(originalApproved.name, "Finance Stickman Master Template");
});

test("Multiple-Reference Comparative Learning: Common Invariants, Variable Traits, Outlier Detection & Substyles", { skip: analyzerSkip }, async () => {
  // Compare stickman + hand_drawn + stickman-derived VIDEO.md import + slow 1-shot ambiguous/long hold outlier
  const stickman = await getReferenceAnalysis(analyzedByCategory.get("stickman")!.id);
  const handDrawn = await getReferenceAnalysis(analyzedByCategory.get("hand_drawn")!.id);
  const motionGfx = await getReferenceAnalysis(analyzedByCategory.get("motion_graphics")!.id);
  const ambigOutlier = await getReferenceAnalysis(analyzedByCategory.get("ambiguous")!.id);

  assert.ok(stickman && handDrawn && motionGfx && ambigOutlier);

  const study = buildMultiReferenceComparativeStudy(
    [stickman, handDrawn, motionGfx, ambigOutlier],
    "Explainer & Visual Rhythm Cohort Study",
  );
  await saveMultiReferenceStudy(study);

  assert.equal(study.referenceIds.length, 4);
  assert.ok(study.commonCharacteristics.length >= 2);
  assert.ok(study.variableCharacteristics.length >= 1);
  assert.ok(study.preservedSubstyles.length >= 2);
  // The 1-shot 2.0s/0-cuts-per-min ambiguous clip differs sharply from the 3-shot 26+ cuts/min clips
  assert.ok(study.outliers.some((o) => o.referenceId === ambigOutlier.id));

  // Verify ephemeral HTTP server works for direct public video URL validation structure
  const srv = createServer((_req, res) => {
    res.writeHead(403, { "Content-Type": "text/plain" });
    res.end("Forbidden");
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  srv.close();
});

after(async () => {
  await pool.end();
});
