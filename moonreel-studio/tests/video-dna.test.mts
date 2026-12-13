import { analyzerSkip } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");

const TEST_STORAGE = mkdtempSync(path.join(os.tmpdir(), "moonreel-phase03-storage-"));
process.env.MUSE2API_KEY = "phase03-test-key";
process.env.STORAGE_DIR = TEST_STORAGE;

import { eq } from "drizzle-orm";
import { db, pool } from "../src/db/index";
import { characters, niches, projects, scenes } from "../src/db/schema";
import { projectDnaBindings } from "../src/db/schema-dna";
import { resolveKey, saveFile } from "../src/lib/storage";
import {
  createPendingVideoAnalysisRecord,
  runVideoAnalysisPipeline,
} from "../src/lib/video-intelligence/engine";
import { getReferenceAnalysis, upsertReferenceAnalysis } from "../src/lib/video-intelligence/store";
import {
  DNA_16_LAYER_KEYS,
  DNA_LIFECYCLE_STATUSES,
  sixteenLayerVideoDnaSchema,
} from "../src/lib/video-dna/schema";
import {
  STARTER_STYLE_PRESETS,
  buildStarterSixteenLayerDna,
  evaluateDnaProviderCompatibility,
} from "../src/lib/video-dna/defaults";
import {
  DnaInheritanceConflictError,
  compareDnaVersions,
  composeHybridStylePresets,
  resolveInheritedVideoDna,
} from "../src/lib/video-dna/inheritance";
import {
  createDnaTemplate,
  createDnaTemplateFromAnalysis,
  duplicateDnaTemplate,
  ensureVideoDnaCatalogSeeded,
  exportDnaTemplateBundle,
  getDnaTemplate,
  getDnaTemplateDetail,
  getDnaVersion,
  getNicheDnaProfile,
  importDnaTemplateBundle,
  listDnaVersionsForTemplate,
  listGenreTaxonomyTree,
  listStylePresets,
  listTemplateReferenceLinks,
  pinProjectToApprovedDnaVersion,
  searchDnaTemplates,
  transitionDnaVersionLifecycle,
  updateOrCreateNewDnaVersion,
  upsertAssetBible,
  upsertNicheDnaProfile,
} from "../src/lib/video-dna/crud";
import {
  executeDnaProductionReuse,
  listProductionRunsForTemplate,
  recordProductionFeedback,
} from "../src/lib/video-dna/production-reuse";

after(async () => {
  await pool.end();
});

function synthesizeShortReferenceMp4(outPath: string): void {
  // 3 distinct 2-second visual shots on warm paper #F8F6EF so shot detection & keyframe extraction work deterministically
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=#F8F6EF:s=360x640:d=2:r=12,drawbox=x=40:y=120:w=280:h=160:color=#E63946@1:t=fill",
      "-f",
      "lavfi",
      "-i",
      "color=c=#F8F6EF:s=360x640:d=2:r=12,drawbox=x=60:y=260:w=240:h=200:color=#1D3557@1:t=fill",
      "-f",
      "lavfi",
      "-i",
      "color=c=#F8F6EF:s=360x640:d=2:r=12,drawbox=x=80:y=180:w=200:h=240:color=#FFB703@1:t=fill",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:duration=6",
      "-filter_complex",
      "[0:v][1:v][2:v]concat=n=3:v=1:a=0[outv]",
      "-map",
      "[outv]",
      "-map",
      "3:a",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      outPath,
    ],
    { stdio: "pipe" },
  );
}

test("16-Layer Video DNA schema & exported Draft 2020-12 JSON Schemas completeness", () => {
  assert.equal(DNA_16_LAYER_KEYS.length, 16);
  assert.deepEqual(DNA_LIFECYCLE_STATUSES, [
    "DRAFT",
    "ANALYZED",
    "PENDING_REVIEW",
    "APPROVED",
    "ACTIVE",
    "DEPRECATED",
    "ARCHIVED",
  ]);

  const starter = buildStarterSixteenLayerDna({
    mainGenreSlug: "education",
    subgenreSlug: "visual-explainer",
    visualFamilySlug: "hand-drawn-crayon-paper",
  });
  const parsed = sixteenLayerVideoDnaSchema.parse(starter);

  for (const key of DNA_16_LAYER_KEYS) {
    const layer = parsed[key];
    assert.ok(Array.isArray(layer.requiredRules), `${key}.requiredRules`);
    assert.ok(Array.isArray(layer.preferredRules), `${key}.preferredRules`);
    assert.ok(Array.isArray(layer.allowedVariations), `${key}.allowedVariations`);
    assert.ok(Array.isArray(layer.prohibitedCharacteristics), `${key}.prohibitedCharacteristics`);
    assert.ok(Array.isArray(layer.supportingEvidence), `${key}.supportingEvidence`);
    assert.equal(typeof layer.confidence, "number", `${key}.confidence`);
    assert.ok(Array.isArray(layer.userOverrides), `${key}.userOverrides`);
    assert.ok(Array.isArray(layer.providerLimitations), `${key}.providerLimitations`);
    assert.equal(typeof layer.params, "object", `${key}.params`);
  }

  for (const schemaFile of [
    "sixteen-layer-video-dna.v3.schema.json",
    "reusable-style-preset.v3.schema.json",
    "niche-channel-dna-profile.v3.schema.json",
    "video-dna-export-bundle.v3.schema.json",
  ]) {
    const p = path.join(STUDIO_ROOT, "schemas", schemaFile);
    assert.ok(existsSync(p), `Missing exported JSON schema ${schemaFile}`);
    const j = JSON.parse(readFileSync(p, "utf-8")) as { $schema?: string; title?: string };
    assert.equal(j.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.ok(j.title && j.title.length > 10);
  }
});

test("Catalog seeding, EXPERIMENTAL vs APPROVED_PRODUCTION genre tree & decoupled Style Presets", async () => {
  await ensureVideoDnaCatalogSeeded();

  const presets = await listStylePresets();
  assert.ok(presets.length >= STARTER_STYLE_PRESETS.length);
  assert.ok(presets.some((p) => p.slug === "warm-paper-wax-crayon"));
  assert.ok(presets.some((p) => p.slug === "amber-noir-cinematic"));

  const genresBefore = await listGenreTaxonomyTree();
  assert.ok(genresBefore.length >= 26);
  assert.ok(genresBefore.some((g) => g.slug === "folk-horror" && g.maturity === "APPROVED_PRODUCTION"));

  // Creating a template for an uncatalogued micro-genre registers it as EXPERIMENTAL automatically
  const novelSlug = `experimental-microgenre-${Date.now()}`;
  const { template } = await createDnaTemplate({
    slug: `tpl-${novelSlug}`,
    name: "Experimental Microgenre Study",
    genreSlug: novelSlug,
    hierarchyLevel: "GENRE",
  });
  assert.equal(template.maturity, "EXPERIMENTAL");

  const genresAfter = await listGenreTaxonomyTree();
  const learnedNode = genresAfter.find((g) => g.slug === novelSlug);
  assert.ok(learnedNode, "Novel genre node should appear in genre taxonomy tree");
  assert.equal(learnedNode.maturity, "EXPERIMENTAL");
});

let extractedTemplateId = "";
let extractedVersionV1Id = "";
const QUARANTINED_REF_LINE = "exclusive secret archive phrase from original creator 9942";

test("Phase 02 ReferenceAnalysis -> 16-Layer ANALYZED Video DNA extraction & reference linking", { skip: analyzerSkip }, async () => {
  const tmpMp4 = path.join(TEST_STORAGE, "phase03-ref.mp4");
  synthesizeShortReferenceMp4(tmpMp4);
  const buf = readFileSync(tmpMp4);
  const storageKey = "intelligence/phase03-ref/source.mp4";
  await saveFile(storageKey, buf);

  const pending = await createPendingVideoAnalysisRecord({
    title: "Crayon Explainer Reference Sample",
    inputSource: "local_upload",
    videoStorageKey: storageKey,
  });
  const completed = await runVideoAnalysisPipeline(pending.id);
  assert.equal(completed.status, "ready");

  // Inject a distinctive quarantined transcript snippet to test Anti-Clone enforcement later
  if (completed.recipe) {
    completed.recipe.quarantinedReferenceSpecificContent.detectedTranscriptSnippets.push(
      QUARANTINED_REF_LINE,
    );
    await upsertReferenceAnalysis(completed);
  }
  const verifiedAnalysis = await getReferenceAnalysis(completed.id);
  assert.ok(
    verifiedAnalysis?.recipe?.quarantinedReferenceSpecificContent.detectedTranscriptSnippets.includes(
      QUARANTINED_REF_LINE,
    ),
  );

  const presets = await listStylePresets();
  const crayonPreset = presets.find((p) => p.slug === "warm-paper-wax-crayon");
  assert.ok(crayonPreset);

  const created = await createDnaTemplateFromAnalysis({
    analysisId: completed.id,
    name: "Warm Paper Crayon Explainer DNA",
    slug: `crayon-explainer-dna-${Date.now()}`,
    stylePresetId: crayonPreset.id,
  });

  extractedTemplateId = created.template.id;
  extractedVersionV1Id = created.version.id;

  assert.equal(created.template.lifecycleStatus, "ANALYZED");
  assert.equal(created.version.lifecycleStatus, "ANALYZED");
  assert.equal(created.version.versionNumber, 1);

  const links = await listTemplateReferenceLinks(extractedTemplateId);
  assert.equal(links.length, 1);
  assert.equal(links[0].analysisId, completed.id);
});

test("7-state lifecycle transitions, immutable approved versions & version forking", { skip: analyzerSkip }, async () => {
  // ANALYZED -> PENDING_REVIEW -> APPROVED -> ACTIVE
  const rev = await transitionDnaVersionLifecycle({
    templateId: extractedTemplateId,
    versionId: extractedVersionV1Id,
    nextStatus: "PENDING_REVIEW",
  });
  assert.equal(rev.version.lifecycleStatus, "PENDING_REVIEW");

  const app = await transitionDnaVersionLifecycle({
    templateId: extractedTemplateId,
    versionId: extractedVersionV1Id,
    nextStatus: "APPROVED",
    actor: "studio-owner",
  });
  assert.equal(app.version.lifecycleStatus, "APPROVED");
  assert.equal(app.template.maturity, "APPROVED_PRODUCTION");
  assert.ok(app.version.approvedAt);

  const act = await transitionDnaVersionLifecycle({
    templateId: extractedTemplateId,
    versionId: extractedVersionV1Id,
    nextStatus: "ACTIVE",
    actor: "studio-owner",
  });
  assert.equal(act.version.lifecycleStatus, "ACTIVE");
  assert.equal(act.template.activeVersionId, extractedVersionV1Id);

  // Editing an ACTIVE version via service MUST mint v2 DRAFT while leaving v1 untouched
  const v1Before = await getDnaVersion(extractedVersionV1Id);
  assert.ok(v1Before);

  const modifiedLayers = structuredClone(v1Before.sixteenLayers);
  modifiedLayers.timeline.params.cutsPerMinuteRange = [14, 18];

  const forked = await updateOrCreateNewDnaVersion({
    templateId: extractedTemplateId,
    baseVersionId: extractedVersionV1Id,
    sixteenLayers: modifiedLayers,
    changeSummary: "Test faster 15 CPM pacing in v2 draft",
  });

  assert.equal(forked.createdNewVersion, true);
  assert.equal(forked.version.versionNumber, 2);
  assert.equal(forked.version.lifecycleStatus, "DRAFT");

  const v1After = await getDnaVersion(extractedVersionV1Id);
  assert.equal(v1After?.checksumSha256, v1Before.checksumSha256);
  assert.equal(v1After?.lifecycleStatus, "ACTIVE");

  // Also test DEPRECATED -> ARCHIVED on a disposable template so all 7 states are exercised
  const temp = await createDnaTemplate({
    slug: `lifecycle-archive-test-${Date.now()}`,
    name: "Archive Lifecycle Check",
    genreSlug: "mystery",
  });
  await transitionDnaVersionLifecycle({
    templateId: temp.template.id,
    versionId: temp.version.id,
    nextStatus: "APPROVED",
  });
  const dep = await transitionDnaVersionLifecycle({
    templateId: temp.template.id,
    versionId: temp.version.id,
    nextStatus: "DEPRECATED",
  });
  assert.equal(dep.version.lifecycleStatus, "DEPRECATED");
  const arch = await transitionDnaVersionLifecycle({
    templateId: temp.template.id,
    versionId: temp.version.id,
    nextStatus: "ARCHIVED",
  });
  assert.equal(arch.version.lifecycleStatus, "ARCHIVED");
});

test("5-level deterministic inheritance & non-destructive Hybrid Style Presets", async () => {
  const presets = await listStylePresets();
  const crayon = presets.find((p) => p.slug === "warm-paper-wax-crayon")!;
  const swiss = presets.find((p) => p.slug === "kinetic-swiss-typography")!;
  const crayonOriginalSnapshot = JSON.stringify(crayon.payload);
  const swissOriginalSnapshot = JSON.stringify(swiss.payload);

  const hybrid = composeHybridStylePresets(crayon.payload, swiss.payload, 0.7);
  assert.equal(hybrid.visualOverrides.secondaryHybridFamilySlug, swiss.payload.visualFamilySlug);
  assert.match(hybrid.visualOverrides.mediumDescriptor ?? "", /^Hybrid \[70%/);
  // Verify parent definitions were NOT destroyed or mutated
  assert.equal(JSON.stringify(crayon.payload), crayonOriginalSnapshot);
  assert.equal(JSON.stringify(swiss.payload), swissOriginalSnapshot);

  const genreDna = buildStarterSixteenLayerDna({
    mainGenreSlug: "finance",
    subgenreSlug: "macro-explainer",
    aspectRatio: "16:9",
  });
  const subgenreDna = buildStarterSixteenLayerDna({
    mainGenreSlug: "finance",
    subgenreSlug: "personal-investing",
    aspectRatio: "16:9",
  });
  subgenreDna.voice.params.targetWordsPerMinute = 152;

  const styleDna = buildStarterSixteenLayerDna({
    mainGenreSlug: "finance",
    subgenreSlug: "personal-investing",
    visualFamilySlug: "hand-drawn-crayon-paper",
    aspectRatio: "16:9",
  });

  const { resolved, conflicts, lineageLevelsApplied } = resolveInheritedVideoDna({
    genreDna,
    subgenreDna,
    styleTemplateDna: styleDna,
    primaryStylePreset: crayon.payload,
    secondaryHybridStylePreset: swiss.payload,
    hybridBlendRatio: 0.7,
    channelNicheProfile: {
      nicheId: "00000000-0000-0000-0000-000000000099",
      defaultTemplateId: null,
      compatibleTemplateIds: [],
      defaultGenreSlug: "finance",
      defaultStylePresetId: crayon.id,
      defaultProductionWorkflow: "muse_keyframe_first",
      defaultAspectRatio: "9:16",
      defaultLanguage: "Vietnamese",
      brandAssets: {
        brandName: "Tài Chính Tinh Gọn",
        logoStorageKey: null,
        accentHex: "#E63946",
        secondaryHex: "#1D3557",
        watermarkPolicy: "corner_subtle",
      },
      defaultProviderId: "muse2api",
      customMotionRestrictions: {
        lockedTripodOnly: false,
        maxOpticalFlow: 8,
        bannedCameraMoves: ["whip_pan_transition"],
        maxChainedScenes: 2,
      },
      defaultQualityThresholds: {
        minDnaAlignmentScore: 86,
        targetIntegratedLufs: -14,
        maxTruePeakDbtp: -1.0,
        minHookContrastRatio: 7.5,
        requireAntiCloneOriginality: true,
      },
    },
    projectOverrides: {
      targetDurationSecOverride: 40,
      customProhibitedCharacteristics: ["neon cyberpunk hud"],
    },
    strictRejectConflicts: true,
  });

  assert.equal(conflicts.filter((c) => c.blocking).length, 0);
  assert.equal(lineageLevelsApplied.length, 6);
  assert.equal(resolved.visual.params.aspectRatio, "9:16");
  assert.equal(resolved.voice.params.defaultLanguage, "Vietnamese");
  assert.ok(resolved.timeline.params.targetTotalDurationSecRange[0] <= 40);
  assert.ok(resolved.timeline.params.targetTotalDurationSecRange[1] >= 40);
  assert.equal(resolved.editing.params.maxChainedContinuationShots, 2);
  assert.equal(resolved.quality.params.minDnaAlignmentScore, 86);
  assert.ok(resolved.content.prohibitedCharacteristics.includes("neon cyberpunk hud"));
});

test("Deterministic conflict detection rejects incompatible locked rules & unsupported provider workflows", async () => {
  const presets = await listStylePresets();
  const crayon = presets.find((p) => p.slug === "warm-paper-wax-crayon")!;
  const lockedCrayonDna = buildStarterSixteenLayerDna({
    mainGenreSlug: "education",
    visualFamilySlug: "hand-drawn-crayon-paper",
  });
  lockedCrayonDna.camera.params.lockedTripodOnly = true;

  // Conflict A: Project override tries to paint #000000 over locked #F8F6EF paper canvas rule
  assert.throws(
    () =>
      resolveInheritedVideoDna({
        styleTemplateDna: lockedCrayonDna,
        primaryStylePreset: crayon.payload,
        projectOverrides: {
          fixedCanvasHexOverride: "#000000",
          customProhibitedCharacteristics: [],
        },
        strictRejectConflicts: true,
      }),
    (err: unknown) =>
      err instanceof DnaInheritanceConflictError &&
      err.conflicts.some((c) => c.layer === "visual" && c.blocking),
  );

  // Conflict B: Project override tries to disable tripod lock against lockedTripodOnly
  assert.throws(
    () =>
      resolveInheritedVideoDna({
        styleTemplateDna: lockedCrayonDna,
        projectOverrides: {
          lockedTripodOverride: false,
          customProhibitedCharacteristics: [],
        },
        strictRejectConflicts: true,
      }),
    (err: unknown) =>
      err instanceof DnaInheritanceConflictError &&
      err.conflicts.some((c) => c.layer === "camera" && c.blocking),
  );

  // Conflict C: Requesting ComfyUI First-Last-Frame workflow (`comfyui_flf2v`) on `muse2api`
  assert.throws(
    () =>
      resolveInheritedVideoDna({
        styleTemplateDna: lockedCrayonDna,
        projectOverrides: {
          providerIdOverride: "muse2api",
          workflowModeOverride: "comfyui_flf2v",
          customProhibitedCharacteristics: [],
        },
        strictRejectConflicts: true,
      }),
    (err: unknown) =>
      err instanceof DnaInheritanceConflictError &&
      err.conflicts.some((c) => c.layer === "generation" && c.blocking),
  );

  // Provider compatibility evaluator surfaces muse2api score & limitations transparently
  const compat = evaluateDnaProviderCompatibility(lockedCrayonDna);
  const museCompat = compat.find((c) => c.providerId === "muse2api");
  assert.ok(museCompat && museCompat.status !== "incompatible");
  assert.ok(museCompat.score0to100 >= 80);
});

let testNicheId = "";
let testCharacterId = "";

test("Backward-compatible Niche integration & AssetBible referencing existing characters without duplication", { skip: analyzerSkip }, async () => {
  const [nicheRow] = await db
    .insert(niches)
    .values({
      slug: `phase03-niche-${Date.now()}`,
      name: "Kênh Kiến Thức Minh Họa Sáp Màu",
      description: "Kênh giải thích kiến thức bằng tranh sáp màu trên giấy kem.",
      scriptInstructions: "Giải thích cô đọng, ẩn dụ thị giác rõ ràng.",
      tone: "Ấm áp, gãy gọn, dễ hiểu",
      visualStyle: "Warm paper crayon illustration",
      defaultAspectRatio: "9:16",
      language: "Vietnamese",
    })
    .returning();
  testNicheId = nicheRow.id;

  // Before configuring niche_dna_profiles, legacy niche reads backward-compatibly with sensible defaults!
  const legacyProfile = await getNicheDnaProfile(testNicheId);
  assert.equal(legacyProfile.nicheId, testNicheId);
  assert.equal(legacyProfile.defaultProviderId, "muse2api");
  assert.equal(legacyProfile.defaultAspectRatio, "9:16");

  const presets = await listStylePresets();
  const crayonPreset = presets.find((p) => p.slug === "warm-paper-wax-crayon")!;

  const savedProfile = await upsertNicheDnaProfile({
    nicheId: testNicheId,
    defaultTemplateId: extractedTemplateId,
    compatibleTemplateIds: [extractedTemplateId],
    defaultGenreSlug: "education",
    defaultStylePresetId: crayonPreset.id,
    defaultProductionWorkflow: "muse_keyframe_first",
    defaultAspectRatio: "9:16",
    defaultLanguage: "Vietnamese",
    brandAssets: {
      brandName: "Sổ Tay Sáp Màu",
      logoStorageKey: null,
      accentHex: "#E76F51",
      secondaryHex: "#264653",
      watermarkPolicy: "corner_subtle",
    },
    defaultProviderId: "muse2api",
    customMotionRestrictions: {
      lockedTripodOnly: false,
      maxOpticalFlow: 8,
      bannedCameraMoves: ["whip_pan_transition"],
      maxChainedScenes: 2,
    },
    defaultQualityThresholds: {
      minDnaAlignmentScore: 84,
      targetIntegratedLufs: -14,
      maxTruePeakDbtp: -1.0,
      minHookContrastRatio: 7.0,
      requireAntiCloneOriginality: true,
    },
  });
  assert.equal(savedProfile.defaultTemplateId, extractedTemplateId);
  assert.equal(savedProfile.brandAssets.brandName, "Sổ Tay Sáp Màu");

  // Create native MoonReel character & reference its UUID in asset_bibles (zero table duplication!)
  const [charRow] = await db
    .insert(characters)
    .values({
      name: "Bé Bút Chì",
      appearance: "Chibi wax-crayon mascot wearing a cobalt scarf on #F8F6EF paper",
      personality: "Curious, warm, concise",
      voice: "Warm Vietnamese narrator",
    })
    .returning();
  testCharacterId = charRow.id;

  const bible = await upsertAssetBible({
    name: "Sổ Tay Sáp Màu Season 1 Asset Bible",
    nicheId: testNicheId,
    templateId: extractedTemplateId,
    characterIds: [testCharacterId],
    environments: [
      {
        tag: "@BoiCanhBanHoc",
        name: "Bàn giấy vẽ kem ấm",
        descriptor: "Flat #F8F6EF warm textured sketchbook surface",
        lightingDirection: "Even top-down paper illumination",
      },
    ],
    props: [
      {
        tag: "@DaoCuKinhLup",
        name: "Kính lúp viền mực đen",
        descriptor: "Hand-drawn magnifying glass with sunflower yellow rim",
        scaleAnchor: "palm-sized",
      },
    ],
    brandAssets: savedProfile.brandAssets,
  });
  assert.deepEqual(bible.characterIds, [testCharacterId]);
});

test("Project pinning rejects unapproved DRAFT versions and pins exact immutable ACTIVE version", { skip: analyzerSkip }, async () => {
  const [projRow] = await db
    .insert(projects)
    .values({
      title: "Tại sao lãi kép cần thời gian đủ dài?",
      topic: "Giải thích cơ chế lãi kép qua hình ảnh hạt giống trên giấy kem",
      nicheId: testNicheId,
      aspectRatio: "9:16",
      status: "scripting",
    })
    .returning();

  const versions = await listDnaVersionsForTemplate(extractedTemplateId);
  const draftV2 = versions.find((v) => v.versionNumber === 2 && v.lifecycleStatus === "DRAFT");
  assert.ok(draftV2);

  // Must REJECT pinning DRAFT v2
  await assert.rejects(
    () =>
      pinProjectToApprovedDnaVersion({
        projectId: projRow.id,
        templateId: extractedTemplateId,
        versionId: draftV2.id,
        nicheId: testNicheId,
      }),
    /APPROVED or ACTIVE/,
  );

  // Must SUCCEED pinning ACTIVE v1
  const binding = await pinProjectToApprovedDnaVersion({
    projectId: projRow.id,
    templateId: extractedTemplateId,
    versionId: extractedVersionV1Id,
    nicheId: testNicheId,
  });
  assert.equal(binding.pinnedVersionId, extractedVersionV1Id);
  assert.equal(binding.pinnedVersionNumber, 1);

  const dbBinding = await db.query.projectDnaBindings.findFirst({
    where: eq(projectDnaBindings.projectId, projRow.id),
  });
  assert.ok(dbBinding);
  assert.equal(dbBinding.pinnedVersionNumber, 1);
});

test("Template duplication, filtered search & collision-safe portable bundle import/export", { skip: analyzerSkip }, async () => {
  const dup = await duplicateDnaTemplate(extractedTemplateId, { newName: "Warm Paper Crayon DNA (Fork)" });
  assert.notEqual(dup.template.id, extractedTemplateId);
  assert.equal(dup.template.lifecycleStatus, "DRAFT");
  assert.equal(dup.version.versionNumber, 1);

  const activeMatches = await searchDnaTemplates({
    lifecycleStatus: "ACTIVE",
    providerId: "muse2api",
  });
  assert.ok(activeMatches.some((t) => t.id === extractedTemplateId));

  const bundle = await exportDnaTemplateBundle(extractedTemplateId, extractedVersionV1Id);
  assert.equal(bundle.bundleFormat, "moonreel-video-dna-bundle");
  assert.equal(bundle.bundleVersion, "3.0");

  // Re-importing the same bundle MUST NOT overwrite the existing ACTIVE template!
  const imported = await importDnaTemplateBundle(bundle);
  assert.equal(imported.slugCollisionRenamed, true);
  assert.notEqual(imported.template.id, extractedTemplateId);
  assert.equal(imported.template.lifecycleStatus, "DRAFT");
  assert.equal(imported.template.maturity, "EXPERIMENTAL");

  const originalStillActive = await getDnaTemplate(extractedTemplateId);
  assert.equal(originalStillActive?.lifecycleStatus, "ACTIVE");
  assert.equal(originalStillActive?.activeVersionId, extractedVersionV1Id);
});

let completedRunId = "";

test("End-to-end Production Reuse: Anti-Clone rejection on copied reference text + original MP4 production & 16-layer alignment", { skip: analyzerSkip }, async () => {
  // 11a. Anti-Clone gate MUST reject a script containing quarantined reference dialogue
  await assert.rejects(
    () =>
      executeDnaProductionReuse({
        templateId: extractedTemplateId,
        versionId: extractedVersionV1Id,
        nicheId: testNicheId,
        ideaOrScript: `Bí mật đầu tư hôm nay: ${QUARANTINED_REF_LINE} cho mọi người.`,
        renderPreviewVideo: false,
      }),
    /Anti-Clone Originality check failed/i,
  );

  // 11b. Original Vietnamese script produces storyboard, provider prompts, playable MP4, pinned MoonReel project & 16-layer alignment report
  const result = await executeDnaProductionReuse({
    templateId: extractedTemplateId,
    versionId: extractedVersionV1Id,
    nicheId: testNicheId,
    ideaOrScript:
      "Ba quy tắc ghi chú bằng sơ đồ tư duy giúp não bộ nhớ lâu gấp ba lần khi ôn thi.",
    requestedSceneCount: 3,
    createMoonReelProject: true,
    renderPreviewVideo: true,
  });

  completedRunId = result.run.id;
  assert.equal(result.run.storyboard.length, 3);
  assert.equal(result.run.compiledPrompts.length, 3);
  assert.equal(result.run.pinnedVersionId, extractedVersionV1Id);
  assert.ok(result.run.projectId, "Expected native MoonReel project to be created and pinned");
  assert.ok(result.run.previewVideoKey, "Expected deterministic animatic preview key");
  assert.equal(result.run.outputVideoKey, null, "P0-01: Preview animatic must never be stored as final outputVideoKey");
  assert.equal(result.run.finalProductionVideoKey, null);

  const mp4Path = resolveKey(result.run.previewVideoKey!);
  assert.ok(existsSync(mp4Path), "Rendered original MP4 file must exist on disk");

  // Inspect rendered MP4 with ffprobe
  const probeJson = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=codec_name,width,height:format=duration",
        "-of",
        "json",
        mp4Path,
      ],
      { encoding: "utf-8" },
    ),
  ) as {
    streams: Array<{ codec_name: string; width: number; height: number }>;
    format: { duration: string };
  };
  assert.equal(probeJson.streams[0]?.codec_name, "h264");
  assert.ok((probeJson.streams[0]?.height ?? 0) > (probeJson.streams[0]?.width ?? 0), "9:16 portrait MP4");
  assert.ok(Number(probeJson.format.duration) >= 6);

  // Verify native MoonReel scenes were persisted in PostgreSQL
  const projScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, result.run.projectId!));
  assert.equal(projScenes.length, 3);

  assert.equal(result.comparison.antiCloneOriginalityPassed, true);
  assert.ok(
    result.comparison.overallDnaAlignmentScore >= 85,
    `Expected >=85 alignment score, got ${result.comparison.overallDnaAlignmentScore}`,
  );

  const runs = await listProductionRunsForTemplate(extractedTemplateId);
  assert.ok(runs.some((r) => r.id === completedRunId));
});

test("Learning from Production Feedback stores telemetry & forks approval-gated Candidate Revision without mutating ACTIVE version", { skip: analyzerSkip }, async () => {
  const v1Before = await getDnaVersion(extractedVersionV1Id);
  const tplBefore = await getDnaTemplate(extractedTemplateId);
  assert.ok(v1Before && tplBefore);

  // 12a. Record an ACCEPTED run without candidate revision
  const accepted = await recordProductionFeedback({
    productionRunId: completedRunId,
    verdict: "ACCEPTED",
    ownerFeedback: "Bố cục giấy kem #F8F6EF và nhịp Hook 3 giây rất chuẩn phong cách kênh.",
    qualityMeasurements: { ssimContinuity: 0.94, integratedLufs: -14.1 },
    generateCandidateRevision: false,
  });
  assert.equal(accepted.evaluation.verdict, "ACCEPTED");
  assert.equal(accepted.candidateRevision, null);

  // 12b. Record a REJECTED run with PACING_TOO_SLOW -> must generate Candidate Revision in PENDING_REVIEW
  const rejected = await recordProductionFeedback({
    productionRunId: completedRunId,
    verdict: "REJECTED",
    failureType: "PACING_TOO_SLOW",
    ownerFeedback: "Đoạn giải thích giữa hơi chậm, cần tăng nhịp cắt thêm ~15% cho Shorts.",
    qualityMeasurements: { measuredCpm: 9.5, retentionDropAtSec: 8.2 },
    generateCandidateRevision: true,
  });

  assert.equal(rejected.evaluation.verdict, "REJECTED");
  assert.equal(rejected.evaluation.failureType, "PACING_TOO_SLOW");
  assert.ok(rejected.evaluation.proposedImprovements.length >= 1);
  assert.ok(rejected.candidateRevision, "Expected approval-gated candidate revision version");
  assert.equal(rejected.candidateRevision!.isCandidateRevision, true);
  assert.equal(rejected.candidateRevision!.lifecycleStatus, "PENDING_REVIEW");

  // Verify ACTIVE v1 & template.activeVersionId were NOT modified automatically!
  const v1After = await getDnaVersion(extractedVersionV1Id);
  const tplAfter = await getDnaTemplate(extractedTemplateId);
  assert.equal(v1After?.checksumSha256, v1Before.checksumSha256);
  assert.equal(v1After?.lifecycleStatus, "ACTIVE");
  assert.equal(tplAfter?.activeVersionId, extractedVersionV1Id);

  // Verify structural merge-candidate diff works cleanly
  const diffs = compareDnaVersions(v1After!.sixteenLayers, rejected.candidateRevision!.sixteenLayers);
  assert.ok(diffs.layerDiffs.some((d) => d.layer === "timeline"));

  const detail = await getDnaTemplateDetail(extractedTemplateId);
  assert.ok(detail);
  assert.ok(
    detail.mergeComparisons.some(
      (mc) => mc.candidateVersionId === rejected.candidateRevision!.id && mc.diff.changedLayerCount >= 1,
    ),
  );
});
