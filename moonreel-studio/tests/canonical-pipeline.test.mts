import "./helpers/test-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const STUDIO_ROOT = path.resolve(import.meta.dirname, "..");
const TEST_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "moonreel-rc3-phase12-16-"));

process.env.MUSE2API_KEY ??= "rc3-offline-test-muse2api-key-32chars-minimum";
process.env.STORAGE_DIR = TEST_STORAGE_DIR;

const {
  allocateVisualDurationsToMasterClock,
  isExplicitProductionApprovalRequested,
  mayMarkCanonicalProductionCompleted,
  resolveRequiredAcceptanceThreshold,
} = await import("../src/lib/orchestration/canonical-pipeline");
const { unifiedAudioTrackItemSchema } = await import("../src/lib/postproduction/schema");
const { verifyLockedNarrationInRenderedOutput } = await import(
  "../src/lib/postproduction/audio-engine"
);
const { evaluateVisualSemanticEvidencePolicy } = await import(
  "../src/lib/qa/release-readiness-gate"
);
const {
  assertMultimodalCredentialTransportSecurity,
  buildExternalMultimodalRequestBody,
  describeMultimodalProviderState,
  parseMultimodalSemanticObservation,
} = await import(
  "../src/lib/video-intelligence/multimodal-adapter"
);

after(() => {
  fs.rmSync(TEST_STORAGE_DIR, { recursive: true, force: true });
});

test("canonical production approval is false by default and true only when explicit", () => {
  assert.equal(isExplicitProductionApprovalRequested({}), false);
  assert.equal(isExplicitProductionApprovalRequested({ autoApproveProduction: false }), false);
  assert.equal(isExplicitProductionApprovalRequested({ autoApproveProduction: true }), true);
});

test("DNA workbench calls canonical orchestration, persists lifecycle progress, and exposes explicit approval", () => {
  const source = fs.readFileSync(
    path.join(STUDIO_ROOT, "src/app/[lang]/dna/[id]/dna-template-workbench.tsx"),
    "utf8",
  );
  const handler = source.slice(
    source.indexOf("async function handleProduceFromTemplate"),
    source.indexOf("async function handleSubmitFeedback"),
  );
  assert.match(handler, /apiFetch\("\/api\/orchestration"/);
  assert.match(handler, /action:\s*"start_canonical_production"/);
  assert.match(handler, /autoApproveProduction:\s*false/);
  assert.doesNotMatch(handler, /action:\s*"produce"/);
  assert.match(source, /window\.localStorage\.setItem/);
  assert.match(source, /action:\s*"approve_lifecycle"/);
});

test("canonical audio roles accept locked narration and all requested supporting tracks", () => {
  for (const role of [
    "LOCKED_NARRATION",
    "DIALOGUE",
    "NATIVE_PROVIDER_AUDIO",
    "AMBIENCE",
    "MUSIC",
    "SFX",
  ]) {
    const parsed = unifiedAudioTrackItemSchema.parse({
      trackId: `track-${role}`,
      assetId: "asset-1",
      role,
      sourceTrimInSec: 0,
      sourceTrimOutSec: 1,
      timelineStartSec: 0,
      gainLinear: 1,
      duckUnderDialogue: role !== "LOCKED_NARRATION",
      isLockedNarration: role === "LOCKED_NARRATION",
    });
    assert.equal(parsed.role, role);
  }
});

test("locked narration remains the master clock for short and 60-minute timelines", () => {
  for (const durationSec of [60, 180, 900, 1800, 3600]) {
    const allocations = allocateVisualDurationsToMasterClock([2, 3, 4, 5, 6], durationSec);
    const total = allocations.reduce((sum, value) => sum + value, 0);
    assert.ok(Math.abs(total - durationSec) < 0.00001, `${durationSec}s allocation drifted by ${total - durationSec}`);
    assert.ok(allocations.every((value) => value > 0));
  }
});

test("rendered AAC narration passes checksum, duration, and decoded-waveform similarity verification", async () => {
  const fixtureDir = path.join(TEST_STORAGE_DIR, "rc3-audio-integrity");
  fs.mkdirSync(fixtureDir, { recursive: true });
  const narrationPath = path.join(fixtureDir, "locked.wav");
  const finalPath = path.join(fixtureDir, "final.mp4");
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
    "-c:a", "pcm_s16le", narrationPath,
  ]);
  execFileSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=black:s=640x360:r=24:d=2",
    "-i", narrationPath,
    "-map", "0:v:0", "-map", "1:a:0",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-t", "2", finalPath,
  ]);
  const sourceSha = crypto.createHash("sha256").update(fs.readFileSync(narrationPath)).digest("hex");
  const report = await verifyLockedNarrationInRenderedOutput({
    narrationStorageKey: "rc3-audio-integrity/locked.wav",
    renderedVideoStorageKey: "rc3-audio-integrity/final.mp4",
    expectedSourceSha256: sourceSha,
  });
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.sourceSha256Matches, true);
  assert.ok(report.cosineSimilarity >= 0.97);
  assert.ok(report.sampleCoverageRatio >= 0.995);
});

test("external multimodal transport builds multipart media bytes and never serializes a local path", async () => {
  const source = fs.readFileSync(
    path.join(STUDIO_ROOT, "src/lib/video-intelligence/multimodal-adapter.ts"),
    "utf8",
  );
  const httpAdapter = source.slice(
    source.indexOf("export class ConfigurableHttpMultimodalAdapter"),
    source.indexOf("const gMm"),
  );
  assert.match(httpAdapter, /postBufferToPinnedPublicUrl/);
  assert.doesNotMatch(httpAdapter, /fullVideoPath:\s*request\.consumedFullVideo/);
  assert.equal(describeMultimodalProviderState(), "LOCAL_FORENSIC");
  assert.equal(
    describeMultimodalProviderState("paid-cloud-video-vlm", {}),
    "MULTIMODAL_UNAVAILABLE",
  );

  const mediaPath = path.join(TEST_STORAGE_DIR, "transport-fixture.mp4");
  const uniqueMediaBytes = Buffer.from("moonreel-real-media-byte-payload-rc3", "utf8");
  fs.writeFileSync(mediaPath, uniqueMediaBytes);
  const built = await buildExternalMultimodalRequestBody({
    request: {
      fullVideoPath: mediaPath,
      fullVideoByteSize: uniqueMediaBytes.length,
      adaptiveShotKeyframes: [],
      timestampedTranscripts: [],
      audioDescriptions: [],
      technicalAnalysis: {} as never,
      shotBoundaries: [],
      metadataHints: null,
      blindMode: true,
      synchronizedShotPackets: [],
      consumedFullVideo: true,
    },
    modelName: "test-model",
    maxKeyframesPerRequest: 4,
    maxFullVideoBytes: 1024,
  });
  assert.match(built.contentType, /^multipart\/form-data; boundary=/);
  assert.ok(built.body.includes(uniqueMediaBytes));
  assert.equal(built.body.includes(Buffer.from(mediaPath, "utf8")), false);
});

test("credentials require HTTPS and malformed provider responses cannot become verified", () => {
  assert.throws(
    () => assertMultimodalCredentialTransportSecurity("http://example.com/analyze", "secret"),
    /require an HTTPS endpoint/,
  );
  assert.equal(
    assertMultimodalCredentialTransportSecurity("https://example.com/analyze", "secret").protocol,
    "https:",
  );
  assert.throws(() => parseMultimodalSemanticObservation({}), /contentThemeSignals/);
  const valid = parseMultimodalSemanticObservation({
    contentThemeSignals: [],
    narrativeFormatId: "unknown",
    characterObservations: { summary: "", hasRecurringCharacter: false, timestamps: [] },
    environmentObservations: { summary: "", timestamps: [] },
    emotionalArcObservations: [],
    metadataHintSignalsOnly: [],
  });
  assert.equal(valid.narrativeFormatId, "unknown");
});

test("missing Visual Semantic QA cannot pass; MOCK evidence is offline-only", () => {
  const missing = evaluateVisualSemanticEvidencePolicy({
    reports: [],
    mockProviderDetected: false,
    allowMockForOfflineVerification: false,
  });
  assert.equal(missing.present, false);
  assert.equal(missing.mockOnlyReviewAllowed, false);

  const mockManual = evaluateVisualSemanticEvidencePolicy({
    reports: [
      {
        isMockArtifact: true,
        verdict: "MANUAL_REVIEW_REQUIRED",
        requiresManualReview: true,
      } as never,
    ],
    mockProviderDetected: true,
    allowMockForOfflineVerification: true,
  });
  assert.equal(mockManual.present, true);
  assert.equal(mockManual.needsManualReview, true);
  assert.equal(mockManual.mockOnlyReviewAllowed, true);
  assert.equal(
    mayMarkCanonicalProductionCompleted({
      releaseApproved: true,
      isMockExecution: true,
      fidelityVerdict: "APPROVED_FOR_RELEASE",
      numericThresholdPassed: true,
      hardRejectionCount: 0,
    }),
    false,
  );
  assert.equal(
    mayMarkCanonicalProductionCompleted({
      releaseApproved: true,
      isMockExecution: false,
      fidelityVerdict: "APPROVED_FOR_RELEASE",
      numericThresholdPassed: true,
      hardRejectionCount: 0,
    }),
    true,
  );
});

test("locked DNA threshold can be raised but never lowered", () => {
  assert.equal(resolveRequiredAcceptanceThreshold({ lockedDnaThreshold: 95 }), 95);
  assert.equal(
    resolveRequiredAcceptanceThreshold({
      lockedDnaThreshold: 95,
      checkpointThreshold: 96,
      projectThresholdOverride: 80,
    }),
    96,
  );
  assert.equal(resolveRequiredAcceptanceThreshold({ lockedDnaThreshold: 85 }), 90);
});

test("canonical HARD_QC covers every shot and invokes mandatory semantic QA", () => {
  const source = fs.readFileSync(
    path.join(STUDIO_ROOT, "src/lib/orchestration/canonical-pipeline.ts"),
    "utf8",
  );
  assert.match(source, /const shotsForQa = checkpoint\.shots;/);
  assert.match(source, /await assessVisualSemanticQuality\(/);
  assert.match(source, /visualSemanticReports,/);
  assert.doesNotMatch(source, /Math\.min\(90,\s*pinnedDna/);
  assert.match(source, /requireLiveProviderForApproval:\s*true/);
});

test("approval endpoint requires approval permission, not a generation-only implicit flag", () => {
  const source = fs.readFileSync(
    path.join(STUDIO_ROOT, "src/app/api/orchestration/route.ts"),
    "utf8",
  );
  assert.match(source, /action === "approve_lifecycle"[\s\S]*?"director:approve"/);
  assert.match(source, /autoApproveProduction:\s*false/);
  assert.doesNotMatch(source, /autoApproveProduction:\s*body\.autoApproveProduction !== false/);
});
