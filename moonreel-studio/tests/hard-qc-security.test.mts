import { analyzerSkip } from "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import sharp from "sharp";

import { POST as authSessionPost } from "../src/app/api/auth/session/route";
import { POST as directorIdPost } from "../src/app/api/director/[id]/route";
import { POST as dnaIdPost } from "../src/app/api/dna/[id]/route";
import { GET as filesGet } from "../src/app/api/files/[...path]/route";
import { GET as healthGet } from "../src/app/api/health/route";
import { POST as orchestrationPost } from "../src/app/api/orchestration/route";
import { POST as qaPost } from "../src/app/api/qa/route";
import { POST as uploadImagePost } from "../src/app/api/uploads/image/route";
import {
  CodeSandboxSecurityViolationError,
  CustomCodeExecutionDisabledError,
  executeSandboxedCodeShotRender,
  inspectOsSandboxIsolationCapability,
} from "../src/lib/director/code-sandbox-engine";
import { codeSceneProductionSpecSchema } from "../src/lib/director/schema";
import { startCanonicalProductionLifecycle } from "../src/lib/orchestration/canonical-pipeline";
import { exec } from "../src/lib/pipeline/render";
import { MockDeterministicProvider } from "../src/lib/providers/mock-provider";
import {
  evaluateCompletedVideoGenreFidelity,
  evaluateStrictGenreMatchGate,
} from "../src/lib/qa/genre-fidelity";
import { validateCompletedOutputMp4Independently } from "../src/lib/qa/independent-output-validator";
import { inspectProjectQuality } from "../src/lib/qa/project-qa";
import { evaluateProductionReleaseReadinessGate } from "../src/lib/qa/release-readiness-gate";
import { inspectShotQuality } from "../src/lib/qa/shot-qa";
import {
  UnauthorizedExternalVisionAdapterError,
  assessVisualSemanticQuality,
  registerVisualSemanticAdapter,
} from "../src/lib/qa/visual-semantic-qa";
import {
  ExplicitProviderAuthorizationRequiredError,
  assertExplicitProviderAuthorization,
  grantOwnerProviderAuthorization,
  mintSignedAssetAccessToken,
  redactSecretsFromText,
  resetRateLimiterForTests,
  revokeOwnerProviderAuthorization,
  validateCredentialStrength,
} from "../src/lib/security";
import {
  fetchWithPinnedDnsAndSafeRedirects,
  isPrivateOrReservedIpAddress,
} from "../src/lib/security/network-guard";
import { resolveKey, saveFile } from "../src/lib/storage";
import {
  createDnaTemplate,
  transitionDnaVersionLifecycle,
} from "../src/lib/video-dna/crud";
import { buildStarterSixteenLayerDna } from "../src/lib/video-dna/defaults";
import {
  evaluateProductionRunAgainstDna,
  executeDnaProductionReuse,
} from "../src/lib/video-dna/production-reuse";
import { downloadAuthorizedPublicVideo } from "../src/lib/video-intelligence/ingest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");

process.env.MUSE2API_KEY = "p10_secret_muse2api_key_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c";
process.env.STORAGE_DIR = "/tmp/moonreel-phase10-test-storage";


const pool = new Pool({ connectionString: process.env.DATABASE_URL });

test.after(async () => {
  delete process.env.MOONREEL_SECURITY_ENFORCE_AUTH;
  delete process.env.MOONREEL_OWNER_TOKEN;
  delete process.env.MOONREEL_EDITOR_TOKEN;
  delete process.env.MOONREEL_SESSION_SECRET;
  delete process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION;
  resetRateLimiterForTests();
  await pool.end();
});

async function synthesizeMp4WithOptionalSrt(params: {
  storageKey: string;
  bgHex: string;
  width: number;
  height: number;
  durationSec: number;
  withAudioTone?: boolean;
  embeddedSubtitles?: Array<{ startSec: number; endSec: number; text: string }>;
}): Promise<string> {
  const tmpRaw = path.join(os.tmpdir(), `p10-raw-${crypto.randomUUID()}.mp4`);
  const tmpSrt = path.join(os.tmpdir(), `p10-sub-${crypto.randomUUID()}.srt`);
  const tmpMux = path.join(os.tmpdir(), `p10-mux-${crypto.randomUUID()}.mp4`);
  try {
    await exec("ffmpeg", [
      "-y",
      "-hide_banner",
      "-f",
      "lavfi",
      "-i",
      `color=c=${params.bgHex}:s=${params.width}x${params.height}:r=24:d=${params.durationSec}`,
      "-f",
      "lavfi",
      "-i",
      params.withAudioTone !== false
        ? `sine=frequency=260:duration=${params.durationSec}`
        : `anullsrc=r=44100:cl=stereo:d=${params.durationSec}`,
      "-t",
      String(params.durationSec),
      ...(params.withAudioTone !== false ? ["-af", "volume=2.2"] : []),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      tmpRaw,
    ]);

    if (params.embeddedSubtitles && params.embeddedSubtitles.length > 0) {
      const fmtTs = (s: number) => {
        const hh = String(Math.floor(s / 3600)).padStart(2, "0");
        const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
        const ss = String(Math.floor(s % 60)).padStart(2, "0");
        const ms = String(Math.round((s - Math.floor(s)) * 1000)).padStart(3, "0");
        return `${hh}:${mm}:${ss},${ms}`;
      };
      const srtBody = params.embeddedSubtitles
        .map((c, idx) => `${idx + 1}\n${fmtTs(c.startSec)} --> ${fmtTs(c.endSec)}\n${c.text}\n`)
        .join("\n");
      fs.writeFileSync(tmpSrt, srtBody, "utf8");
      await exec("ffmpeg", [
        "-y",
        "-hide_banner",
        "-i",
        tmpRaw,
        "-i",
        tmpSrt,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-map",
        "1:s:0",
        "-c:v",
        "copy",
        "-c:a",
        "copy",
        "-c:s",
        "mov_text",
        tmpMux,
      ]);
      await saveFile(params.storageKey, fs.readFileSync(tmpMux));
    } else {
      await saveFile(params.storageKey, fs.readFileSync(tmpRaw));
    }
    return params.storageKey;
  } finally {
    for (const f of [tmpRaw, tmpSrt, tmpMux]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

test("Zero hardcoded quality scores: unmeasured attributes return UNKNOWN or NOT_EVALUATED and measured attributes track real signals", async () => {
  // 1a. Source code audit: zero fixed quality constants in production-reuse.ts
  const prSource = fs.readFileSync(
    path.join(STUDIO_ROOT, "src/lib/video-dna/production-reuse.ts"),
    "utf8",
  );
  for (const bannedLiteral of [
    "emotion: 90",
    "character: 92",
    "world: 91",
    "voice: 92",
    "sound: 90",
    "typography: 94",
    "generation: 93",
  ]) {
    assert.equal(
      prSource.includes(bannedLiteral),
      false,
      `Found prohibited hardcoded quality literal '${bannedLiteral}' in production-reuse.ts`,
    );
  }

  const dna = buildStarterSixteenLayerDna({
    mainGenreSlug: "education",
    aspectRatio: "9:16",
    visualFamilySlug: "hand-drawn-crayon-paper",
  });
  dna.visual.params.fixedCanvasHex = "#F8F6EF";

  // 1b. Pre-render check (no video artifact): unmeasured layers MUST return NOT_EVALUATED, never fabricated scores!
  const preRenderEval = await evaluateProductionRunAgainstDna({
    dna,
    ideaOrScript: "Ba bước lập ngân sách cá nhân đơn giản.\nTách riêng tài khoản tiết kiệm tự động.",
    storyboard: [
      {
        sceneIndex: 1,
        segmentIndex: 0,
        beatRole: "golden_hook",
        durationSec: 2.5,
        narration: "Ba bước lập ngân sách cá nhân đơn giản.",
        visualComposition: "Medium shot on #F8F6EF canvas",
        cameraMove: "static",
        continuesPrevious: false,
      },
      {
        sceneIndex: 2,
        segmentIndex: 0,
        beatRole: "clean_close",
        durationSec: 4.0,
        narration: "Tách riêng tài khoản tiết kiệm tự động.",
        visualComposition: "Wide shot on #F8F6EF canvas",
        cameraMove: "static",
        continuesPrevious: false,
      },
    ],
    compiledPrompts: [],
    videoArtifactKeyForInspection: null,
    artifactClassification: "NONE",
  });

  for (const mustBeNotEvaluated of [
    "emotion",
    "visual",
    "character",
    "world",
    "colorAndLighting",
    "voice",
    "sound",
    "typography",
    "generation",
    "quality",
  ]) {
    assert.equal(
      preRenderEval.layerScores[mustBeNotEvaluated],
      "NOT_EVALUATED",
      `Layer '${mustBeNotEvaluated}' must be NOT_EVALUATED when no media exists, got ${String(preRenderEval.layerScores[mustBeNotEvaluated])}`,
    );
  }
  assert.equal(typeof preRenderEval.layerScores.content, "number");
  assert.equal(typeof preRenderEval.layerScores.narrative, "number");

  // 1c. Animatic preview check: visual & colorAndLighting are measured from actual pixels, while unrendered voice/sound/character/world/emotion/generation remain NOT_EVALUATED
  const tpl = await createDnaTemplate({
    slug: `p10-evidence-dna-${Date.now().toString(36)}`,
    name: "P10 Evidence-Based Scoring DNA",
    genreSlug: "education",
    sixteenLayers: dna,
  });
  await transitionDnaVersionLifecycle({
    templateId: tpl.template.id,
    versionId: tpl.version.id,
    nextStatus: "APPROVED",
  });

  const reuse = await executeDnaProductionReuse({
    templateId: tpl.template.id,
    versionId: tpl.version.id,
    ideaOrScript: "Hai nguyên tắc ghi chép giúp nhớ lâu.\nÔn tập ngắt quãng sau hai mươi bốn giờ.",
    renderPreviewVideo: true,
  });
  assert.equal(typeof reuse.comparison.layerScores.visual, "number");
  assert.equal(typeof reuse.comparison.layerScores.colorAndLighting, "number");
  assert.equal(reuse.comparison.layerScores.emotion, "NOT_EVALUATED");
  assert.equal(reuse.comparison.layerScores.character, "NOT_EVALUATED");
  assert.equal(reuse.comparison.layerScores.world, "NOT_EVALUATED");
  assert.equal(reuse.comparison.layerScores.voice, "NOT_EVALUATED");
  assert.equal(reuse.comparison.layerScores.sound, "NOT_EVALUATED");
  assert.equal(reuse.comparison.layerScores.generation, "NOT_EVALUATED");

  // 1d. Production master without character/provider telemetry returns UNKNOWN (never fabricated numbers!), and wrong canvas color drops measured visual score!
  const wrongCanvasMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/wrong_canvas_master.mp4",
    bgHex: "0x0B132B", // Dark navy violating #F8F6EF locked canvas!
    width: 720,
    height: 1280,
    durationSec: 4.0,
    withAudioTone: true,
  });
  const masterEval = await evaluateProductionRunAgainstDna({
    dna,
    ideaOrScript: "Hai nguyên tắc ghi chép giúp nhớ lâu.",
    storyboard: reuse.run.storyboard,
    compiledPrompts: reuse.run.compiledPrompts,
    videoArtifactKeyForInspection: wrongCanvasMp4,
    artifactClassification: "PROVIDER_PRODUCTION_MASTER",
  });
  assert.equal(masterEval.layerScores.character, "UNKNOWN");
  assert.equal(masterEval.layerScores.world, "UNKNOWN");
  assert.equal(masterEval.layerScores.generation, "UNKNOWN");
  assert.equal(typeof masterEval.layerScores.voice, "number", "Real non-silent audio track measured via EBU R128");
  assert.equal(typeof masterEval.layerScores.sound, "number", "Real sound loudness measured via EBU R128");
  assert.ok(
    (masterEval.layerScores.visual as number) < 75,
    `Dark navy canvas against #F8F6EF rule must drop measured visual score (<75), got ${String(masterEval.layerScores.visual)}`,
  );
});

test("Strict Genre Matching: all 4 mandatory negative regression cases blocked, UNKNOWN triggers manual review, zero fallback on failure & API override firewall", { skip: analyzerSkip }, async () => {
  // 2a. Verify all 4 mandatory regression cases directly in the Strict Genre Match Gate
  const g1 = evaluateStrictGenreMatchGate({
    expectedPrimaryGenre: "horror",
    observedClassification: "education",
    completedVideoTitle: "Cinematic Horror",
  });
  assert.equal(g1.compatible, false);
  assert.equal(g1.gateAction, "HARD_REJECT");
  assert.equal(g1.rejectionCode, "WRONG_PRIMARY_GENRE");

  const g2 = evaluateStrictGenreMatchGate({
    expectedPrimaryGenre: "horror",
    observedClassification: "unknown",
    completedVideoTitle: "Horror Reference",
  });
  assert.equal(g2.compatible, false);
  assert.equal(g2.isUnknownClassification, true);
  assert.equal(g2.gateAction, "REQUIRE_MANUAL_REVIEW");
  assert.equal(g2.rejectionCode, "UNKNOWN_OUTPUT_GENRE_CLASSIFICATION");

  const g3 = evaluateStrictGenreMatchGate({
    expectedPrimaryGenre: "horror",
    observedClassification: "drama",
    completedVideoTitle: "Midnight Horror Drama",
  });
  assert.equal(g3.compatible, false);
  assert.equal(g3.gateAction, "HARD_REJECT");
  assert.equal(g3.rejectionCode, "WRONG_PRIMARY_GENRE");

  const g4 = evaluateStrictGenreMatchGate({
    expectedPrimaryGenre: "finance",
    observedClassification: "stickman",
    completedVideoTitle: "Wall Street Finance Stickman",
  });
  assert.equal(g4.compatible, false);
  assert.equal(g4.gateAction, "HARD_REJECT");
  assert.equal(g4.rejectionCode, "WRONG_PRIMARY_GENRE");

  // 2b. Verify all 4 mandatory regression cases END-TO-END on actual completed MP4 files through evaluateCompletedVideoGenreFidelity!
  const eduMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/reg1_edu.mp4",
    bgHex: "0x243447",
    width: 1280,
    height: 720,
    durationSec: 3.0,
    embeddedSubtitles: [
      {
        startSec: 0.2,
        endSec: 2.8,
        text: "Why does a frightened dog creep closer using canine appeasement signals and body language of dogs?",
      },
    ],
  });
  const unknownMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/reg2_unknown.mp4",
    bgHex: "0x243447",
    width: 1280,
    height: 720,
    durationSec: 3.0,
    withAudioTone: false,
    embeddedSubtitles: [], // Silent clip with zero content cues inside MP4 -> classifies as tax:genre:unknown!
  });
  const dramaMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/reg3_drama.mp4",
    bgHex: "0x243447",
    width: 1280,
    height: 720,
    durationSec: 3.0,
    embeddedSubtitles: [
      {
        startSec: 0.2,
        endSec: 2.8,
        text: "One umbrella. Two wet friends. Don't fast-forward your life when waves go completely silent.",
      },
    ],
  });
  const stickmanWhiteMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/reg4_stickman_visual_only.mp4",
    bgHex: "0xFDFDFC",
    width: 720,
    height: 1280,
    durationSec: 3.0,
    embeddedSubtitles: [
      {
        startSec: 0.2,
        endSec: 2.8,
        text: "Why does a frightened dog creep closer using appeasement signals?",
      },
    ],
  });

  const shot16x9 = await inspectShotQuality({
    shotId: "p10_s16x9",
    clipStorageKey: eduMp4,
    expectedAspectRatio: "16:9",
  });
  const proj16x9 = await inspectProjectQuality({
    videoStorageKey: eduMp4,
    expectedDurationSec: 3.0,
    expectedShotIds: ["p10_s16x9"],
    shotInspections: [shot16x9],
    allowStaticVisuals: true,
  });

  // Case 1 E2E: Expected Horror, classified Education, title "Cinematic Horror" -> HARD_REJECTED
  const e2eCase1 = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Cinematic Horror",
    completedVideoStorageKey: eduMp4,
    expectedDna: { primaryGenreSlug: "horror" },
    shotInspections: [shot16x9],
    projectInspection: proj16x9,
    productionAudit: { outputScriptText: "Terrifying ghost curse at 3 AM!" }, // Even deceptive prompt text cannot save it!
  });
  assert.equal(e2eCase1.classifiedOutputPrimaryGenre, "tax:genre:education");
  assert.equal(e2eCase1.finalVerdict, "HARD_REJECTED");
  assert.ok(e2eCase1.hardRejections.some((h) => h.code === "WRONG_PRIMARY_GENRE"));

  // Case 2 E2E: Expected Horror, classified Unknown, title "Horror Reference" -> MANUAL_REVIEW_REQUIRED
  const e2eCase2 = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Horror Reference",
    completedVideoStorageKey: unknownMp4,
    expectedDna: { primaryGenreSlug: "horror" },
    shotInspections: [shot16x9],
    projectInspection: proj16x9,
    productionAudit: { outputScriptText: "Emergency broadcast 3 AM ghost signal!" },
  });
  assert.equal(e2eCase2.classifiedOutputPrimaryGenre, "tax:genre:unknown");
  assert.equal(e2eCase2.finalVerdict, "MANUAL_REVIEW_REQUIRED");
  assert.ok(e2eCase2.hardRejections.some((h) => h.code === "UNKNOWN_OUTPUT_GENRE_CLASSIFICATION"));

  // Case 3 E2E: Expected Horror, classified Drama without approved compatibility -> HARD_REJECTED
  const e2eCase3 = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Horror Story",
    completedVideoStorageKey: dramaMp4,
    expectedDna: { primaryGenreSlug: "horror" },
    shotInspections: [shot16x9],
    projectInspection: proj16x9,
    productionAudit: { outputScriptText: "Reflective parable." },
  });
  assert.equal(e2eCase3.classifiedOutputPrimaryGenre, "tax:genre:drama");
  assert.equal(e2eCase3.finalVerdict, "HARD_REJECTED");
  assert.ok(e2eCase3.hardRejections.some((h) => h.code === "WRONG_PRIMARY_GENRE"));

  // Case 4 E2E: Expected Finance on a Stickman-medium video whose content is NOT finance -> HARD_REJECTED
  const shot9x16 = await inspectShotQuality({
    shotId: "p10_s9x16",
    clipStorageKey: stickmanWhiteMp4,
    expectedAspectRatio: "9:16",
  });
  const proj9x16 = await inspectProjectQuality({
    videoStorageKey: stickmanWhiteMp4,
    expectedDurationSec: 3.0,
    expectedShotIds: ["p10_s9x16"],
    shotInspections: [shot9x16],
    allowStaticVisuals: true,
  });
  const e2eCase4 = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Stickman Finance Wall Street",
    completedVideoStorageKey: stickmanWhiteMp4,
    expectedDna: { primaryGenreSlug: "finance" },
    shotInspections: [shot9x16],
    projectInspection: proj9x16,
    productionAudit: { outputScriptText: "Wall Street CapEx cash flow!" },
  });
  assert.notEqual(e2eCase4.finalVerdict, "APPROVED_FOR_RELEASE");
  assert.equal(e2eCase4.finalVerdict, "HARD_REJECTED");

  // 2c. Analysis failure (missing/unreadable MP4) NEVER falls back to expectedDna.primaryGenreSlug!
  const failedAnalysisEval = await evaluateCompletedVideoGenreFidelity({
    completedVideoTitle: "Horror Masterpiece",
    completedVideoStorageKey: "p10/non_existent_broken_path.mp4",
    expectedDna: { primaryGenreSlug: "horror" },
    shotInspections: [shot16x9],
    projectInspection: proj16x9,
    productionAudit: { outputScriptText: "Clean text." },
  });
  assert.equal(failedAnalysisEval.classifiedOutputPrimaryGenre, "tax:genre:unknown");
  assert.notEqual(failedAnalysisEval.classifiedOutputPrimaryGenre, "horror");
  assert.equal(failedAnalysisEval.finalVerdict, "MANUAL_REVIEW_REQUIRED");

  // 2d. Production API caller attempting test-only override parameters on POST /api/qa is blocked (HTTP 400)!
  for (const forbiddenBody of [
    { action: "run_full_qa_evaluation", forcedWrongPrimaryGenreOverride: "horror" },
    { action: "run_full_qa_evaluation", forcedConfidenceOverride: 0.99 },
    { action: "run_full_qa_evaluation", runClosedLoopVideoIntelligence: false },
    { action: "run_full_qa_evaluation", productionAudit: { observedClassificationOverride: "horror" } },
  ]) {
    const req = new NextRequest("http://localhost:3000/api/qa", {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "localhost:3000", Origin: "http://localhost:3000" },
      body: JSON.stringify(forbiddenBody),
    });
    const res = await qaPost(req);
    assert.equal(res.status, 400);
    const data = (await res.json()) as { ok: boolean; error: string };
    assert.equal(data.ok, false);
    assert.match(data.error, /PRODUCTION_QA_OVERRIDE_FORBIDDEN/);
  }
});

test("Visual-Semantic QA: rejects impostor character geometry sharing identical average RGB color, evaluates 9 dimensions + 5 stylized factors, and enforces manual review on low confidence", { skip: analyzerSkip }, async () => {
  // Synthesize Canonical Stylized Character Reference (Round chibi head, bilateral eyes, rounded cobalt torso on #F8F6EF paper)
  const canonicalCharacterSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="0 0 384 384">
    <rect width="384" height="384" fill="#F8F6EF"/>
    <circle cx="192" cy="128" r="56" fill="#FCE7D2" stroke="#18181B" stroke-width="8"/>
    <circle cx="172" cy="122" r="7" fill="#18181B"/>
    <circle cx="212" cy="122" r="7" fill="#18181B"/>
    <path d="M 176 148 Q 192 160 208 148" stroke="#18181B" stroke-width="5" fill="none"/>
    <rect x="144" y="186" width="96" height="124" rx="36" fill="#2563EB" stroke="#18181B" stroke-width="8"/>
  </svg>`;
  const refBuf = await sharp(Buffer.from(canonicalCharacterSvg)).png().toBuffer();
  await saveFile("p10/vqa/canonical_chibi_ref.png", refBuf);

  // Frame A: Matching stylized character (slightly shifted pose on same #F8F6EF canvas)
  const matchingFrameSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="0 0 384 384">
    <rect width="384" height="384" fill="#F8F6EF"/>
    <circle cx="196" cy="130" r="55" fill="#FCE7D2" stroke="#18181B" stroke-width="8"/>
    <circle cx="176" cy="124" r="7" fill="#18181B"/>
    <circle cx="216" cy="124" r="7" fill="#18181B"/>
    <path d="M 180 150 Q 196 162 212 150" stroke="#18181B" stroke-width="5" fill="none"/>
    <rect x="148" y="188" width="96" height="122" rx="36" fill="#2563EB" stroke="#18181B" stroke-width="8"/>
  </svg>`;
  await saveFile("p10/vqa/matching_frame_1.png", await sharp(Buffer.from(matchingFrameSvg)).png().toBuffer());
  await saveFile("p10/vqa/matching_frame_2.png", await sharp(Buffer.from(matchingFrameSvg)).png().toBuffer());

  // Frame B: IMPOSTOR character using the EXACT SAME palette (#F8F6EF, #FCE7D2, #2563EB, #18181B) so RGB cosine similarity is ~0.99,
  // but drawn as fragmented wide horizontal spikes/triangles (completely wrong silhouette, shape language, facial symmetry & anatomy)!
  const impostorSameColorSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="384" viewBox="0 0 384 384">
    <rect width="384" height="384" fill="#F8F6EF"/>
    <polygon points="24,180 360,165 340,225 40,215" fill="#2563EB" stroke="#18181B" stroke-width="7"/>
    <polygon points="40,70 130,45 95,130" fill="#FCE7D2" stroke="#18181B" stroke-width="6"/>
    <polygon points="270,280 355,260 330,350" fill="#FCE7D2" stroke="#18181B" stroke-width="6"/>
    <polygon points="60,295 140,275 110,355" fill="#2563EB" stroke="#18181B" stroke-width="6"/>
  </svg>`;
  await saveFile("p10/vqa/impostor_frame_1.png", await sharp(Buffer.from(impostorSameColorSvg)).png().toBuffer());
  await saveFile("p10/vqa/impostor_frame_2.png", await sharp(Buffer.from(impostorSameColorSvg)).png().toBuffer());

  // 3a. Matching stylized character passes all 9 semantic dimensions + 5 stylized character factors!
  const matchedVqa = await assessVisualSemanticQuality({
    shotId: "p10_vqa_match_01",
    representativeFrameStorageKeys: ["p10/vqa/matching_frame_1.png", "p10/vqa/matching_frame_2.png"],
    characterReferenceStorageKeys: ["p10/vqa/canonical_chibi_ref.png"],
    requiredCharacterTags: ["@char_chibi"],
    expectedArtStyleDescriptor: "2D hand-drawn crayon flat illustration",
    expectStaticOrControlledMotion: true,
    minConfidenceThreshold: 0.75,
  });
  assert.equal(matchedVqa.separatedFromDeterministicTechnicalQa, true);
  assert.equal(matchedVqa.pixelColorSimilarityUsedAsIdentityProof, false);
  assert.equal(Object.keys(matchedVqa.dimensions).length, 9);
  assert.equal(matchedVqa.stylizedCharacterEvaluation.evaluated, true);
  assert.ok((matchedVqa.stylizedCharacterEvaluation.silhouette ?? 0) >= 0.75);
  assert.ok((matchedVqa.stylizedCharacterEvaluation.shapeLanguage ?? 0) >= 0.75);
  assert.equal(matchedVqa.dimensions.characterIdentity.passed, true);
  assert.equal(matchedVqa.verdict, "APPROVED");
  assert.ok(matchedVqa.limitations.length >= 1);

  // 3b. Impostor with identical RGB palette MUST FAIL characterIdentity in Visual-Semantic QA!
  const impostorVqa = await assessVisualSemanticQuality({
    shotId: "p10_vqa_impostor_02",
    representativeFrameStorageKeys: ["p10/vqa/impostor_frame_1.png", "p10/vqa/impostor_frame_2.png"],
    characterReferenceStorageKeys: ["p10/vqa/canonical_chibi_ref.png"],
    requiredCharacterTags: ["@char_chibi"],
    expectedArtStyleDescriptor: "2D hand-drawn crayon flat illustration",
  });
  assert.equal(impostorVqa.dimensions.characterIdentity.passed, false);
  assert.equal(impostorVqa.verdict, "REJECTED");

  // 3c. Missing canonical character reference OR low semantic confidence triggers MANUAL_REVIEW_REQUIRED (backed by Postgres CHECK)
  const missingRefVqa = await assessVisualSemanticQuality({
    shotId: "p10_vqa_missing_ref_03",
    representativeFrameStorageKeys: ["p10/vqa/matching_frame_1.png"],
    characterReferenceStorageKeys: [],
    requiredCharacterTags: ["@char_chibi"],
    expectedNarrativeBeat: "Subtle psychological realization in foggy courtyard",
    minConfidenceThreshold: 0.78,
  });
  assert.equal(missingRefVqa.dimensions.characterIdentity.status, "UNKNOWN");
  assert.equal(missingRefVqa.requiresManualReview, true);
  assert.equal(missingRefVqa.verdict, "MANUAL_REVIEW_REQUIRED");

  // PostgreSQL CHECK constraint blocks inserting low-confidence semantic row with requires_manual_review = FALSE
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO hqc_visual_semantic_assessments (shot_id, adapter_id, semantic_confidence, min_confidence_threshold, passed, requires_manual_review, assessment_payload)
         VALUES ('bad_sql_shot', 'local', 0.55, 0.75, TRUE, FALSE, '{}'::jsonb)`,
      ),
    /chk_hqc_low_semantic_conf_requires_manual_review/,
  );

  // 3d. Paid external VLM adapter blocked unless explicitly authorized
  registerVisualSemanticAdapter({
    adapterId: "paid-cloud-vision-pro",
    isPaidExternalApi: true,
    async evaluate() {
      return { dimensions: {} };
    },
  });
  await assert.rejects(
    () =>
      assessVisualSemanticQuality({
        shotId: "p10_paid_block",
        representativeFrameStorageKeys: ["p10/vqa/matching_frame_1.png"],
        adapterId: "paid-cloud-vision-pro",
        explicitlyAuthorizeExternalVisionApi: false,
      }),
    UnauthorizedExternalVisionAdapterError,
  );
});

test("Independent Completed-MP4 Output Validation: catches renamed [PREVIEW ANIMATIC] substitution via frame OCR, truncated scenes, incomplete narration & timeline drift", async () => {
  // 4a. Valid 2-scene completed MP4 passes all 4 pillars
  const validMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/indep/valid_final.mp4",
    bgHex: "0x2B3A4A",
    width: 1280,
    height: 720,
    durationSec: 4.0,
    withAudioTone: true,
    embeddedSubtitles: [
      { startSec: 0.1, endSec: 1.9, text: "Cảnh mở đầu kiểm tra hồ sơ hiện trường." },
      { startSec: 2.0, endSec: 3.9, text: "Cảnh kết thúc xác nhận dấu vết khớp hoàn toàn." },
    ],
  });

  const validReport = await validateCompletedOutputMp4Independently({
    completedVideoStorageKey: validMp4,
    approvedTimelineDurationSec: 4.0,
    approvedTimelineScenes: [
      {
        sceneIndex: 1,
        shotId: "s1",
        startSec: 0,
        endSec: 2.0,
        expectedNarrationLine: "Cảnh mở đầu kiểm tra hồ sơ hiện trường.",
      },
      {
        sceneIndex: 2,
        shotId: "s2",
        startSec: 2.0,
        endSec: 4.0,
        expectedNarrationLine: "Cảnh kết thúc xác nhận dấu vết khớp hoàn toàn.",
      },
    ],
  });
  assert.equal(validReport.passed, true);
  assert.equal(validReport.requiredScenesExist, true);
  assert.equal(validReport.expectedNarrationComplete, true);
  assert.equal(validReport.durationMatchesTimeline, true);
  assert.equal(validReport.previewSubstitutionDetected, false);

  // 4b. Disguised preview substitution: render a real PREVIEW_ANIMATIC, copy its bytes to a clean production-looking filename `projects/disguised/final.mp4`!
  const dna = buildStarterSixteenLayerDna({ mainGenreSlug: "education", aspectRatio: "16:9" });
  const tpl = await createDnaTemplate({
    slug: `p10-disguise-${Date.now().toString(36)}`,
    name: "P10 Disguise Guard",
    genreSlug: "education",
    sixteenLayers: dna,
  });
  await transitionDnaVersionLifecycle({
    templateId: tpl.template.id,
    versionId: tpl.version.id,
    nextStatus: "APPROVED",
  });
  const animaticRun = await executeDnaProductionReuse({
    templateId: tpl.template.id,
    versionId: tpl.version.id,
    ideaOrScript: "Một dòng thử nghiệm chống tráo bản xem trước.",
    requestedSceneCount: 2,
    renderPreviewVideo: true,
  });
  const disguisedKey = "projects/p10_disguised/final.mp4";
  await saveFile(disguisedKey, fs.readFileSync(resolveKey(animaticRun.run.previewVideoKey!)));

  const disguisedReport = await validateCompletedOutputMp4Independently({
    completedVideoStorageKey: disguisedKey,
    approvedTimelineDurationSec: 4.0,
    approvedTimelineScenes: [
      { sceneIndex: 1, shotId: "s1", startSec: 0, endSec: 2.0, expectedNarrationLine: "Một dòng thử nghiệm" },
      { sceneIndex: 2, shotId: "s2", startSec: 2.0, endSec: 4.0, expectedNarrationLine: "chống tráo bản xem trước" },
    ],
  });
  assert.equal(disguisedReport.previewSubstitutionDetected, true, "In-frame OCR must catch burned-in [PREVIEW ANIMATIC] even when filename is projects/.../final.mp4!");
  assert.equal(disguisedReport.passed, false);

  // PostgreSQL CHECK constraint blocks marking passed = TRUE when preview_substitution_detected = TRUE
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO hqc_independent_output_validations
         (video_storage_key, mp4_sha256, actual_duration_sec, approved_timeline_duration_sec, duration_drift_sec,
          expected_scene_count, verified_scene_count, required_scenes_exist, expected_narration_complete,
          duration_matches_timeline, preview_substitution_detected, passed, validation_payload)
         VALUES ('projects/x/final.mp4', 'abc', 4.0, 4.0, 0.0, 2, 2, TRUE, TRUE, TRUE, TRUE, TRUE, '{}'::jsonb)`,
      ),
    /chk_hqc_preview_substitution_never_passes|chk_hqc_output_validation_integrity/,
  );

  // 4c. Truncated MP4 (missing Scene 3 & timeline duration mismatch) + Silent audio when voiceAudioRequired=true MUST FAIL!
  const truncatedSilentMp4 = await synthesizeMp4WithOptionalSrt({
    storageKey: "p10/indep/truncated_silent.mp4",
    bgHex: "0x2B3A4A",
    width: 1280,
    height: 720,
    durationSec: 2.0, // Approved timeline expects 6.0s across 3 scenes!
    withAudioTone: false, // Silent anullsrc!
    embeddedSubtitles: [{ startSec: 0.1, endSec: 1.8, text: "Chỉ có cảnh đầu tiên." }],
  });

  const truncReport = await validateCompletedOutputMp4Independently({
    completedVideoStorageKey: truncatedSilentMp4,
    approvedTimelineDurationSec: 6.0,
    approvedTimelineScenes: [
      { sceneIndex: 1, shotId: "s1", startSec: 0, endSec: 2.0, expectedNarrationLine: "Chỉ có cảnh đầu tiên." },
      { sceneIndex: 2, shotId: "s2", startSec: 2.0, endSec: 4.0, expectedNarrationLine: "Cảnh hai bị mất hoàn toàn." },
      { sceneIndex: 3, shotId: "s3", startSec: 4.0, endSec: 6.0, expectedNarrationLine: "Cảnh ba cũng bị cắt cụt." },
    ],
    voiceAudioRequired: true,
    captionTrackRequired: true,
  });
  assert.equal(truncReport.passed, false);
  assert.equal(truncReport.requiredScenesExist, false);
  assert.equal(truncReport.expectedNarrationComplete, false);
  assert.equal(truncReport.durationMatchesTimeline, false);
});

test("15-Point Security Hardening: Owner Auth, RBAC, Private Assets/Symlink Guard, Multi-Redirect SSRF, DNS Rebinding Pinning, Streaming Uploads, CSRF, Rate Limits, Credentials, Pinning & Bwrap Isolation", async () => {
  const OWNER_TOKEN = crypto.randomBytes(32).toString("hex");
  const EDITOR_TOKEN = crypto.randomBytes(32).toString("hex");
  const SESSION_SECRET = crypto.randomBytes(32).toString("hex");

  process.env.MOONREEL_SECURITY_ENFORCE_AUTH = "true";
  process.env.MOONREEL_OWNER_TOKEN = OWNER_TOKEN;
  process.env.MOONREEL_EDITOR_TOKEN = EDITOR_TOKEN;
  process.env.MOONREEL_SESSION_SECRET = SESSION_SECRET;
  resetRateLimiterForTests();

  try {
    // 5.1 Credential strength & Secret redaction
    assert.equal(validateCredentialStrength("moonreel").strong, false);
    assert.equal(validateCredentialStrength("change-me-to-a-long-random-string").strong, false);
    assert.equal(validateCredentialStrength(OWNER_TOKEN).strong, true);

    const leakedErr = `Failed connecting postgres://moonreel:SuperSecretDbPass99!@127.0.0.1:5434/moonreel with key ${process.env.MUSE2API_KEY} and Bearer ${OWNER_TOKEN}`;
    const scrubbed = redactSecretsFromText(leakedErr);
    assert.equal(scrubbed.includes("SuperSecretDbPass99!"), false);
    assert.equal(scrubbed.includes(process.env.MUSE2API_KEY!), false);
    assert.equal(scrubbed.includes(OWNER_TOKEN), false);

    const healthRes = await healthGet();
    const healthText = await healthRes.text();
    assert.equal(healthText.includes(process.env.MUSE2API_KEY!), false);

    // 5.2 Owner Authentication (401 unauthenticated) & RBAC (403 EDITOR blocked from generation & DNA/Director approvals; 200/404 OWNER authorized)
    const unauthOrch = await orchestrationPost(
      new Request("http://localhost:3000/api/orchestration", {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "localhost:3000" },
        body: JSON.stringify({ action: "start_canonical_production", title: "Unauth" }),
      }),
    );
    assert.equal(unauthOrch.status, 401);

    const editorOrch = await orchestrationPost(
      new Request("http://localhost:3000/api/orchestration", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "localhost:3000",
          Authorization: `Bearer ${EDITOR_TOKEN}`,
        },
        body: JSON.stringify({ action: "start_canonical_production", title: "Editor Blocked" }),
      }),
    );
    assert.equal(editorOrch.status, 403);

    const editorDnaApprove = await dnaIdPost(
      new NextRequest("http://localhost:3000/api/dna/00000000-0000-0000-0000-000000000001", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "localhost:3000",
          Authorization: `Bearer ${EDITOR_TOKEN}`,
        },
        body: JSON.stringify({ action: "lifecycle", versionId: "v1", nextStatus: "APPROVED" }),
      }),
      { params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000001" }) } as never,
    );
    assert.equal(editorDnaApprove.status, 403);

    const editorDirApprove = await directorIdPost(
      new Request("http://localhost:3000/api/director/00000000-0000-0000-0000-000000000001", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "localhost:3000",
          Authorization: `Bearer ${EDITOR_TOKEN}`,
        },
        body: JSON.stringify({ action: "approve_production" }),
      }),
      { params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000001" }) },
    );
    assert.equal(editorDirApprove.status, 403);

    // 5.3 Owner Session Cookie Login + CSRF Protection (blocks cross-origin & missing X-CSRF-Token)
    const loginRes = await authSessionPost(
      new Request("http://localhost:3000/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json", Host: "localhost:3000" },
        body: JSON.stringify({ action: "login", ownerToken: OWNER_TOKEN }),
      }),
    );
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as { ok: boolean; csrfToken: string };
    assert.equal(loginJson.ok, true);
    const setCookieHeader = loginRes.headers.get("set-cookie") ?? "";
    assert.match(setCookieHeader, /moonreel_owner_session=.*HttpOnly/i);
    assert.match(setCookieHeader, /SameSite=strict/i);
    const sessionTokenMatch = setCookieHeader.match(/moonreel_owner_session=([^;]+)/);
    assert.ok(sessionTokenMatch?.[1]);
    const cookiePair = `moonreel_owner_session=${sessionTokenMatch![1]}; moonreel_csrf=${loginJson.csrfToken}`;

    // Cookie-authenticated POST WITHOUT X-CSRF-Token -> 403 CSRF_TOKEN_INVALID
    const csrfMissingRes = await orchestrationPost(
      new Request("http://localhost:3000/api/orchestration", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "localhost:3000",
          Origin: "http://localhost:3000",
          Cookie: cookiePair,
        },
        body: JSON.stringify({ action: "get_lifecycle", lifecycleId: "00000000-0000-0000-0000-000000000001" }),
      }),
    );
    assert.equal(csrfMissingRes.status, 403);

    // Cross-origin forged POST -> 403 CSRF_ORIGIN_MISMATCH
    const csrfEvilOriginRes = await orchestrationPost(
      new Request("http://localhost:3000/api/orchestration", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "localhost:3000",
          Origin: "https://evil.attacker.example",
          Cookie: cookiePair,
          "X-CSRF-Token": loginJson.csrfToken,
        },
        body: JSON.stringify({ action: "get_lifecycle", lifecycleId: "00000000-0000-0000-0000-000000000001" }),
      }),
    );
    assert.equal(csrfEvilOriginRes.status, 403);

    // 5.4 Private Project Asset Protection & Symlink Escape Guard
    await saveFile("projects/private_p10/secret_clip.txt", Buffer.from("PRIVATE_PROJECT_ASSET", "utf8"));
    const unauthFileRes = await filesGet(
      new NextRequest("http://localhost:3000/api/files/projects/private_p10/secret_clip.txt"),
      { params: Promise.resolve({ path: ["projects", "private_p10", "secret_clip.txt"] }) } as never,
    );
    assert.equal(unauthFileRes.status, 401);

    const signedAssetTok = mintSignedAssetAccessToken({
      storageKey: "projects/private_p10/secret_clip.txt",
      ttlSeconds: 300,
    });
    const signedFileRes = await filesGet(
      new NextRequest(
        `http://localhost:3000/api/files/projects/private_p10/secret_clip.txt?token=${encodeURIComponent(signedAssetTok)}`,
      ),
      { params: Promise.resolve({ path: ["projects", "private_p10", "secret_clip.txt"] }) } as never,
    );
    assert.equal(signedFileRes.status, 200);
    assert.equal(signedFileRes.headers.get("x-content-type-options"), "nosniff");
    assert.match(signedFileRes.headers.get("content-security-policy") ?? "", /sandbox/);

    // A symlink inside STORAGE_DIR that points outside it -> 403 SYMLINK_ESCAPE_BLOCKED.
    const symlinkAbs = resolveKey("projects/private_p10/escaped_symlink.txt");
    if (fs.existsSync(symlinkAbs)) fs.unlinkSync(symlinkAbs);
    const outsideFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "moonreel-outside-")), "secret.txt");
    fs.writeFileSync(outsideFile, "outside storage");
    fs.symlinkSync(outsideFile, symlinkAbs);
    try {
      const symlinkRes = await filesGet(
        new NextRequest("http://localhost:3000/api/files/projects/private_p10/escaped_symlink.txt", {
          headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
        }),
        { params: Promise.resolve({ path: ["projects", "private_p10", "escaped_symlink.txt"] }) } as never,
      );
      assert.equal(symlinkRes.status, 403);
    } finally {
      fs.unlinkSync(symlinkAbs);
    }

    // 5.5 Multi-Redirect SSRF & DNS Rebinding Pinning
    assert.equal(isPrivateOrReservedIpAddress("100.64.1.25"), true, "CGNAT must be blocked");
    assert.equal(isPrivateOrReservedIpAddress("169.254.169.254"), true, "Cloud IMDS must be blocked");
    assert.equal(isPrivateOrReservedIpAddress("::ffff:7f00:1"), true, "Hex IPv4-mapped loopback must be blocked");

    // Redirect chain: Hop 0 public -> Hop 1 public -> Hop 2 302 to http://169.254.169.254/latest/meta-data/ -> BLOCKED!
    const redirectSsrfRes = await downloadAuthorizedPublicVideo(
      "https://cdn.authorized-media.example/video.mp4",
      {
        dnsResolver: async (host) => [{ address: host.includes("example") ? "93.184.216.34" : "127.0.0.1", family: 4 }],
        customHopTransport: async ({ hopIndex }) => {
          if (hopIndex === 0) {
            return {
              statusCode: 302,
              headers: { location: "https://mirror.authorized-media.example/step2.mp4" },
              body: Buffer.alloc(0),
            };
          }
          return {
            statusCode: 307,
            headers: { location: "http://169.254.169.254/latest/meta-data/iam/security-credentials/" },
            body: Buffer.alloc(0),
          };
        },
      },
    );
    assert.equal(redirectSsrfRes.ok, false);
    if (!redirectSsrfRes.ok) {
      assert.equal(redirectSsrfRes.check.reasonCode, "PRIVATE_NETWORK_BLOCKED");
    }

    // DNS Rebinding TOCTOU test: DNS server returns public 93.184.216.34 on lookup #1 and loopback 127.0.0.1 on lookup #2!
    let dnsCalls = 0;
    const rebindingDns = async () => {
      dnsCalls += 1;
      return [{ address: dnsCalls === 1 ? "93.184.216.34" : "127.0.0.1", family: 4 as const }];
    };
    const pinnedFetch = await fetchWithPinnedDnsAndSafeRedirects({
      url: "https://rebind.attacker-controlled.example/clip.mp4",
      maxBytes: 4096,
      policy: { dnsResolver: rebindingDns },
      customHopTransport: async ({ target }) => {
        // Transport receives ONLY the pinned IP from lookup #1 — never re-queries DNS!
        assert.equal(target.pinnedIp, "93.184.216.34");
        return {
          statusCode: 200,
          headers: { "content-type": "video/mp4" },
          body: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00]),
        };
      },
    });
    assert.equal(pinnedFetch.ok, true);
    assert.equal(dnsCalls, 1, "Pinned transport must resolve DNS once per hop, defeating TTL=0 DNS rebinding");
    assert.deepEqual(pinnedFetch.pinnedIpChain, ["93.184.216.34"]);

    // 5.6 Upload Magic-Byte Validation & Forged Content-Length Streaming Size Limit
    const disguisedSvgAsPng = new NextRequest("http://localhost:3000/api/uploads/image?name=evil.png", {
      method: "POST",
      headers: {
        Host: "localhost:3000",
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "image/png",
      },
      body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8"),
    });
    const svgUploadRes = await uploadImagePost(disguisedSvgAsPng);
    assert.equal(svgUploadRes.status, 415);

    // Forged Content-Length: 10 while streaming 4096 bytes against __maxTestBytes=512 -> 413 STREAM_SIZE_LIMIT_EXCEEDED!
    const oversizedChunks = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 8; i++) {
          controller.enqueue(new Uint8Array(512).fill(0x89));
        }
        controller.close();
      },
    });
    const forgedLenReq = new NextRequest(
      "http://localhost:3000/api/uploads/image?name=big.png&__maxTestBytes=512",
      {
        method: "POST",
        headers: {
          Host: "localhost:3000",
          Authorization: `Bearer ${OWNER_TOKEN}`,
          "Content-Length": "10",
        },
        body: oversizedChunks,
        duplex: "half",
      } as never,
    );
    const oversizedRes = await uploadImagePost(forgedLenReq);
    assert.equal(oversizedRes.status, 413);

    // 5.7 API Rate Limiting (auth brute-force tier = 10/min -> 11th bad login gets 429 + Retry-After)
    let hit429 = false;
    for (let attempt = 0; attempt < 13; attempt++) {
      const r = await authSessionPost(
        new Request("http://localhost:3000/api/auth/session", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "localhost:3000",
            "X-Forwarded-For": "203.0.113.77",
          },
          body: JSON.stringify({ action: "login", ownerToken: "wrong-token" }),
        }),
      );
      if (r.status === 429) {
        hit429 = true;
        assert.ok(Number(r.headers.get("retry-after") ?? 0) >= 1);
        break;
      }
    }
    assert.equal(hit429, true, "Brute-force auth requests must hit 429 rate limit");

    // 5.8 Explicit Provider Authorization Ledger + PostgreSQL OWNER CHECK
    await assert.rejects(
      () => assertExplicitProviderAuthorization({ providerId: "unapproved-cloud-gpu:v1" }),
      ExplicitProviderAuthorizationRequiredError,
    );
    await grantOwnerProviderAuthorization({
      principal: {
        authenticated: true,
        actorId: "studio-owner",
        role: "OWNER",
        authMethod: "BEARER_TOKEN",
      },
      providerId: "approved-comfy-gpu:v1",
      allowedOperations: ["image", "video"],
    });
    await assertExplicitProviderAuthorization({
      providerId: "approved-comfy-gpu:v1",
      operation: "video",
    });
    await revokeOwnerProviderAuthorization(
      {
        authenticated: true,
        actorId: "studio-owner",
        role: "OWNER",
        authMethod: "BEARER_TOKEN",
      },
      "approved-comfy-gpu:v1",
    );
    await assert.rejects(
      () => assertExplicitProviderAuthorization({ providerId: "approved-comfy-gpu:v1" }),
      ExplicitProviderAuthorizationRequiredError,
    );

    // 5.9 docker compose publishes Postgres and muse2api on loopback unless MOONREEL_BIND_HOST says otherwise
    const composeYaml = fs.readFileSync(path.join(STUDIO_ROOT, "docker-compose.yml"), "utf8");
    assert.match(composeYaml, /\$\{MOONREEL_BIND_HOST:-127\.0\.0\.1\}:5434:5432/);
    assert.match(composeYaml, /\$\{MOONREEL_BIND_HOST:-127\.0\.0\.1\}:18610:18610/);

    // 5.10 Audited Sandbox Isolation: ZERO node:vm, disabled by default, bwrap+node22-permission when explicitly enabled
    const sandboxSource = fs.readFileSync(
      path.join(STUDIO_ROOT, "src/lib/director/code-sandbox-engine.ts"),
      "utf8",
    );
    assert.equal(/require\(["']node:vm["']\)|from\s+["']node:vm["']/.test(sandboxSource), false, "node:vm must not be used");

    delete process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION;
    const defaultCap = inspectOsSandboxIsolationCapability();
    assert.equal(defaultCap.isolationDriver, "DISABLED");

    const customSpec = codeSceneProductionSpecSchema.parse({
      technology: "svg_procedural",
      provenance: "owner_authored_sandboxed",
      routingReason: "Test default disable",
      fps: 24,
      width: 640,
      height: 360,
      durationSec: 1.5,
      seed: 1,
      declarativePayload: {
        backgroundHex: "#F8F6EF",
        primaryInkHex: "#18181B",
        accentHex: "#E63946",
        headline: "Declarative Safe Chart",
        subheadline: "Zero eval",
        diagramNodes: ["Step 1", "Step 2"],
        dataSeries: [],
        stickmanPose: "none",
        crtScanlines: false,
        singlePenProgressiveDraw: false,
      },
      customRenderExpressionJs: `(t) => "<circle cx='100' cy='100' r='30'/>"`,
    });

    await assert.rejects(
      () =>
        executeSandboxedCodeShotRender({
          sessionId: null,
          shotId: "p10_disabled_custom_js",
          spec: customSpec,
          encodeMp4: false,
        }),
      CustomCodeExecutionDisabledError,
    );

    // Declarative render (customRenderExpressionJs: null) works safely while custom JS is disabled!
    const declRendered = await executeSandboxedCodeShotRender({
      sessionId: null,
      shotId: "p10_declarative_safe",
      spec: { ...customSpec, customRenderExpressionJs: null },
      encodeMp4: false,
    });
    assert.equal(fs.existsSync(resolveKey(declRendered.previewPngKey)), true);

    // When owner explicitly enables MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION=true, bwrap + Node 22 --permission blocks classic vm prototype escape!
    process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION = "true";
    await assert.rejects(
      () =>
        executeSandboxedCodeShotRender({
          sessionId: null,
          shotId: "p10_proto_escape_block",
          spec: {
            ...customSpec,
            customRenderExpressionJs: `(t) => this.constructor.constructor("return process")().env.SECRET`,
          },
          encodeMp4: false,
        }),
      CodeSandboxSecurityViolationError,
    );
  } finally {
    delete process.env.MOONREEL_SECURITY_ENFORCE_AUTH;
    delete process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION;
    resetRateLimiterForTests();
  }
});

test("Release gate: mock footage is never released, and a high score never overrides hard rejections, script tampering or restricted model licenses", async () => {
  const mockProv = new MockDeterministicProvider("NONE");
  const lockedScript = [
    "Cảnh 1: Phong bì niêm phong nằm trên bàn gỗ trong căn phòng điều tra.",
    "Cảnh 2: Tấm bản đồ cũ hé lộ điểm hẹn cuối cùng của vụ án bí ẩn.",
  ].join("\n");

  const completedLc = await startCanonicalProductionLifecycle({
    title: "P10 Release Gate Verified Mystery",
    ideaOrScript: lockedScript,
    isScriptLocked: true,
    language: "vi",
    genreSlug: "mystery",
    aspectRatio: "16:9",
    autoApproveProduction: true,
    enqueueDurableWorker: false,
    executeSynchronously: true,
    providerOverride: mockProv,
  });
  // Mock output can never become COMPLETED (mayMarkCanonicalProductionCompleted), so no final
  // video is recorded. The render itself is kept as MOCK_final.mp4 for offline inspection.
  assert.equal(completedLc.productionState, "QC_REJECTED");
  assert.equal(completedLc.finalVideoStorageKey, null);
  const mockFinalKey = `projects/${completedLc.projectId}/MOCK_final.mp4`;
  completedLc.finalVideoStorageKey = mockFinalKey;

  // Re-inspect & verify all 7 pillars explicitly on the completed project
  const shotInsp = await inspectShotQuality({
    shotId: completedLc.checkpointPayload.shots[0]!.shotId,
    clipStorageKey: completedLc.checkpointPayload.shots[0]!.videoClipStorageKey!,
    expectedAspectRatio: "16:9",
  });
  const indepVal = await validateCompletedOutputMp4Independently({
    projectId: completedLc.projectId,
    lifecycleId: completedLc.id,
    renderJobId: completedLc.renderJobId,
    completedVideoStorageKey: completedLc.finalVideoStorageKey!,
    approvedTimelineScenes: [
      {
        sceneIndex: 1,
        shotId: completedLc.checkpointPayload.shots[0]!.shotId,
        startSec: 0,
        endSec: 2.2,
        expectedNarrationLine: "Cảnh 1: Phong bì niêm phong nằm trên bàn gỗ trong căn phòng điều tra.",
        producedClipStorageKey: completedLc.checkpointPayload.shots[0]!.videoClipStorageKey,
      },
      {
        sceneIndex: 2,
        shotId: completedLc.checkpointPayload.shots[1]!.shotId,
        startSec: 2.2,
        endSec: 4.4,
        expectedNarrationLine: "Cảnh 2: Tấm bản đồ cũ hé lộ điểm hẹn cuối cùng của vụ án bí ẩn.",
        producedClipStorageKey: completedLc.checkpointPayload.shots[1]!.videoClipStorageKey,
      },
    ],
    approvedTimelineDurationSec: 4.4,
  });

  const projInsp = await inspectProjectQuality({
    renderJobId: completedLc.renderJobId,
    videoStorageKey: completedLc.finalVideoStorageKey!,
    expectedDurationSec: indepVal.actualDurationSec,
    expectedShotIds: [shotInsp.shotId],
    shotInspections: [shotInsp],
    allowStaticVisuals: true,
  });
  const gfEval = await evaluateCompletedVideoGenreFidelity({
    projectId: completedLc.projectId,
    renderJobId: completedLc.renderJobId,
    dnaTemplateId: completedLc.dnaTemplateId,
    pinnedDnaVersionId: completedLc.pinnedDnaVersionId,
    completedVideoTitle: "P10 Release Gate Verified Mystery",
    completedVideoStorageKey: completedLc.finalVideoStorageKey!,
    expectedDna: { primaryGenreSlug: "mystery" },
    shotInspections: [shotInsp],
    projectInspection: projInsp,
    productionAudit: { outputScriptText: lockedScript },
  });

  // Mock footage never passes the gate, whatever its scores.
  const approvedGate = await evaluateProductionReleaseReadinessGate({
    projectId: completedLc.projectId!,
    lifecycleId: completedLc.id,
    renderJobId: completedLc.renderJobId,
    finalVideoStorageKey: completedLc.finalVideoStorageKey,
    independentValidation: indepVal,
    shotInspections: [shotInsp],
    projectInspection: projInsp,
    genreFidelityEvaluation: gfEval,
    outputScriptText: lockedScript,
    lockedScriptSha256: completedLc.lockedScriptSha256,
  });
  assert.equal(approvedGate.releaseApproved, false);

  // 6b. High numeric score (~96/100) NEVER overrides a Hard Rejection, tampered script SHA-256, or non-commercial model license!
  const highScoreWithHardReject = structuredClone(gfEval);
  highScoreWithHardReject.totalNumericScore = 98.5;
  highScoreWithHardReject.numericThresholdPassed = true;
  highScoreWithHardReject.hardRejections = [
    {
      code: "LOCKED_VISUAL_STYLE_VIOLATION",
      action: "HARD_REJECT",
      affectedShotIds: [shotInsp.shotId],
      explanation: "Canvas drift violation",
    },
  ];
  highScoreWithHardReject.finalVerdict = "HARD_REJECTED";

  const blockedGate = await evaluateProductionReleaseReadinessGate({
    projectId: completedLc.projectId!,
    lifecycleId: completedLc.id,
    renderJobId: completedLc.renderJobId,
    finalVideoStorageKey: completedLc.finalVideoStorageKey,
    independentValidation: indepVal,
    shotInspections: [shotInsp],
    projectInspection: projInsp,
    genreFidelityEvaluation: highScoreWithHardReject,
    outputScriptText: "Kịch bản đã bị sửa trái phép!",
    lockedScriptSha256: completedLc.lockedScriptSha256,
    usedComfyModelIds: ["flux1-dev-noncommercial"],
  });
  assert.equal(blockedGate.releaseApproved, false);
  assert.equal(blockedGate.gateVerdict, "BLOCKED_HARD_REJECTION");
  assert.equal(blockedGate.pillars.scriptIntegrityConfirmed, false);
  assert.equal(blockedGate.pillars.zeroUnresolvedLicensingIssues, false);
  assert.equal(blockedGate.pillars.zeroHardRejections, false);

  // 6c. PostgreSQL database-kernel CHECK blocks forcing release_approved = TRUE when hard_rejection_count > 0!
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE hqc_release_readiness_gates SET release_approved = TRUE WHERE id = $1`,
        [blockedGate.gateId],
      ),
    /chk_hqc_numeric_never_overrides_hard_rejection|chk_hqc_release_gate_all_pillars/,
  );
});
