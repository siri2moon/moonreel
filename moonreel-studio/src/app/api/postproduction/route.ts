import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { exec } from "@/lib/pipeline/render";
import {
  createAudioFirstProductionPlan,
  listAudioFirstPlansFromDb,
} from "@/lib/postproduction/audio-engine";
import {
  controlBatchCampaign,
  createBatchCampaign,
  listBatchCampaignsFromDb,
  parseBatchManifestInput,
} from "@/lib/postproduction/batch-engine";
import {
  adjustAndApproveShortCandidate,
  extractConfigurableShortCandidates,
  listShortCandidatesFromDb,
  renderApprovedShortCandidate,
} from "@/lib/postproduction/shorts-engine";
import {
  acquireAndCacheStockAsset,
  listStockAttributionsFromDb,
  searchStockMediaCandidates,
} from "@/lib/postproduction/stock-media-adapter";
import {
  executeUnifiedRenderJob,
  listUnifiedRenderJobsFromDb,
} from "@/lib/postproduction/unified-renderer";
import { saveFile } from "@/lib/storage";

export async function GET() {
  const [renderJobs, audioFirstPlans, stockAttributions, batches, shortCandidates] =
    await Promise.all([
      listUnifiedRenderJobsFromDb(20),
      listAudioFirstPlansFromDb(20),
      listStockAttributionsFromDb(25),
      listBatchCampaignsFromDb(20),
      listShortCandidatesFromDb(25),
    ]);

  return NextResponse.json({
    ok: true,
    renderJobs,
    audioFirstPlans,
    stockAttributions,
    batches,
    shortCandidates,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "");

    if (action === "search_and_acquire_stock") {
      const aspectRatio =
        body.aspectRatio === "9:16" || body.aspectRatio === "1:1" ? body.aspectRatio : "16:9";
      const searched = await searchStockMediaCandidates({
        scriptSegment: String(body.scriptSegment || "Đêm mưa trên phố cổ ánh đèn vàng"),
        aspectRatio,
        minDurationSec: Number(body.minDurationSec ?? 4),
        genreSlug: String(body.genreSlug || "mystery"),
      });
      const top = searched.candidates[0];
      if (!top) {
        return NextResponse.json({ ok: false, error: "No matching stock candidates" }, { status: 404 });
      }
      const asset = await acquireAndCacheStockAsset({
        candidate: top,
        stockFootageEnabled: body.stockFootageEnabled !== false,
        requiresCinematicAnimationOnly: Boolean(body.requiresCinematicAnimationOnly),
        ownerAuthorizedCinematicSubstitution: Boolean(body.ownerAuthorizedCinematicSubstitution),
      });
      return NextResponse.json({ ok: true, keywords: searched.keywords, asset });
    }

    if (action === "create_demo_audio_first_plan") {
      let narrationKey = body.narrationStorageKey ? String(body.narrationStorageKey) : "";
      if (!narrationKey) {
        // Synthesize a clean 9-second acoustic narration waveform with natural pauses for offline studio preview
        const tmpWav = path.join(os.tmpdir(), `moonreel-af-${crypto.randomUUID()}.wav`);
        try {
          await exec("ffmpeg", [
            "-y",
            "-hide_banner",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=240:duration=2.6",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono:d=0.6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=280:duration=2.8",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono:d=0.6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=220:duration=2.4",
            "-filter_complex",
            "[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[a]",
            "-map",
            "[a]",
            tmpWav,
          ]);
          narrationKey = `uploads/audio/audio_first_${Date.now().toString(36)}.wav`;
          await saveFile(narrationKey, fs.readFileSync(tmpWav));
        } finally {
          if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
        }
      }

      const strategy =
        body.visualStrategy === "FULL_MOTION_VIDEO" ||
        body.visualStrategy === "STILL_IMAGE_CINEMATIC_SEQUENCE" ||
        body.visualStrategy === "HYBRID_STILL_AND_ANIMATION"
          ? body.visualStrategy
          : "SELECTIVE_KEY_MOMENT_ANIMATION";

      const plan = await createAudioFirstProductionPlan({
        title: String(body.title || "Audio-First Long-Form Story Timeline"),
        narrationStorageKey: narrationKey,
        transcriptText: String(
          body.transcriptText ||
            "Bí mật nào ẩn sau cánh cửa gỗ cũ kỹ? Suốt mười năm không ai dám bước vào căn phòng cuối hành lang. Nhưng đêm nay sự thật cuối cùng đã lộ diện!",
        ),
        visualStrategy: strategy,
        dnaProhibitsPanZoom: Boolean(body.dnaProhibitsPanZoom),
        configuredPanZoomMode:
          body.configuredPanZoomMode === "NONE_LOCKED" ? "NONE_LOCKED" : "GENTLE_PUSH_IN",
        chapterDurationTargetSec: Number(body.chapterDurationTargetSec ?? 30),
      });

      return NextResponse.json({ ok: true, plan });
    }

    if (action === "run_demo_unified_render") {
      const aspectRatio =
        body.aspectRatio === "9:16" || body.aspectRatio === "1:1" ? body.aspectRatio : "16:9";
      const qualityProfile =
        body.qualityProfile === "STANDARD_720P" || body.qualityProfile === "MASTER_1080P"
          ? body.qualityProfile
          : "PREVIEW_DRAFT";
      const dnaProhibitsPanZoom = Boolean(body.dnaProhibitsPanZoom);

      // Materialize lightweight multi-source demo assets (Still Image + Motion Clip + Narration + BGM)
      const stillPng = await sharp({
        create: { width: 1280, height: 720, channels: 3, background: { r: 26, g: 38, b: 57 } },
      })
        .png()
        .toBuffer();
      const stillKey = `postprod-demo/still_${Date.now().toString(36)}.png`;
      await saveFile(stillKey, stillPng);

      const tmpClip = path.join(os.tmpdir(), `moonreel-uclip-${crypto.randomUUID()}.mp4`);
      const tmpVo = path.join(os.tmpdir(), `moonreel-uvo-${crypto.randomUUID()}.wav`);
      let clipKey = "";
      let voKey = "";
      try {
        await exec("ffmpeg", [
          "-y",
          "-hide_banner",
          "-f",
          "lavfi",
          "-i",
          "color=c=0x334155:s=1280x720:r=24:d=3",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-pix_fmt",
          "yuv420p",
          tmpClip,
        ]);
        await exec("ffmpeg", [
          "-y",
          "-hide_banner",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=260:duration=5.0",
          tmpVo,
        ]);
        clipKey = `postprod-demo/muse_clip_${Date.now().toString(36)}.mp4`;
        voKey = `postprod-demo/vo_${Date.now().toString(36)}.wav`;
        await saveFile(clipKey, fs.readFileSync(tmpClip));
        await saveFile(voKey, fs.readFileSync(tmpVo));
      } finally {
        if (fs.existsSync(tmpClip)) fs.unlinkSync(tmpClip);
        if (fs.existsSync(tmpVo)) fs.unlinkSync(tmpVo);
      }

      const renderJobId = crypto.randomUUID();
      const result = await executeUnifiedRenderJob({
        spec: {
          schemaVersion: "6.0",
          renderJobId,
          projectId: null,
          directorSessionId: null,
          dnaVersionId: null,
          title: String(body.title || "Unified Multi-Source Chapterized Master"),
          aspectRatio,
          qualityProfile,
          targetFps: 24,
          dnaProhibitsPanZoom,
          stockFootageEnabled: false,
          requiresCinematicAnimationOnly: false,
          subtitles: {
            embedSoftSubtitles: true,
            burnInSubtitles: Boolean(body.burnInSubtitles),
            fontSizePx: 42,
          },
          branding: {
            enabled: Boolean(body.enableWatermark ?? true),
            watermarkText: String(body.watermarkText || "MOONREEL STUDIO"),
            position: "top_right",
            opacity: 0.75,
          },
          exportThumbnail: true,
          audioMixDna: {
            targetIntegratedLufs: -14,
            maxTruePeakDbtp: -1.0,
            bgmDuckUnderDialogueLinear: 0.25,
            normalizeLoudness: true,
          },
          assets: [
            {
              assetId: "a_still_01",
              sourceType: "GENERATED_STILL_IMAGE",
              storageKey: stillKey,
              sha256: crypto.createHash("sha256").update(stillPng).digest("hex"),
              mimeType: "image/png",
              durationSec: 0,
              width: 1280,
              height: 720,
              characterTagIds: ["@char_lead"],
              stockAttribution: null,
            },
            {
              assetId: "a_muse_02",
              sourceType: "MUSE_VIDEO",
              storageKey: clipKey,
              sha256: "museclipsha256demo",
              mimeType: "video/mp4",
              durationSec: 3,
              width: 1280,
              height: 720,
              characterTagIds: ["@char_lead"],
              stockAttribution: null,
            },
            {
              assetId: "a_vo_main",
              sourceType: "VOICEOVER",
              storageKey: voKey,
              sha256: "vomainsha256demo",
              mimeType: "audio/wav",
              durationSec: 5,
              width: null,
              height: null,
              characterTagIds: [],
              stockAttribution: null,
            },
          ],
          visualTimeline: [
            {
              itemId: "v_ch0_01",
              chapterIndex: 0,
              assetId: "a_still_01",
              sourceType: "GENERATED_STILL_IMAGE",
              sourceTrimInSec: 0,
              sourceTrimOutSec: 2.5,
              timelineStartSec: 0,
              timelineEndSec: 2.5,
              isImportantNarrativeMoment: true,
              requestedPanZoom: "GENTLE_PUSH_IN",
              effectivePanZoom: "GENTLE_PUSH_IN",
              transitionIn: "hard_cut",
              transitionDurationSec: 0,
              fitStrategy: "CONTAIN_PAD_SAFE",
              captionText: "Bí mật mở đầu chương một trong đêm sương.",
            },
            {
              itemId: "v_ch1_02",
              chapterIndex: 1,
              assetId: "a_muse_02",
              sourceType: "MUSE_VIDEO",
              sourceTrimInSec: 0,
              sourceTrimOutSec: 2.5,
              timelineStartSec: 2.5,
              timelineEndSec: 5.0,
              isImportantNarrativeMoment: true,
              requestedPanZoom: "NONE_LOCKED",
              effectivePanZoom: "NONE_LOCKED",
              transitionIn: "hard_cut",
              transitionDurationSec: 0,
              fitStrategy: "BLURRED_BACKDROP_SAFE",
              captionText: "Sự thật bất ngờ hé lộ ở chương hai!",
            },
          ],
          audioTracks: [
            {
              trackId: "trk_vo_1",
              assetId: "a_vo_main",
              role: "VOICEOVER",
              sourceTrimInSec: 0,
              sourceTrimOutSec: 5.0,
              timelineStartSec: 0,
              gainLinear: 1.0,
              duckUnderDialogue: false,
              isLockedNarration: false,
            },
          ],
          dramaticSilences: [],
        },
      });

      return NextResponse.json({ ok: true, result });
    }

    if (action === "create_batch") {
      const format = body.format === "CSV" ? "CSV" : "JSON";
      const items = parseBatchManifestInput(format, String(body.manifestText ?? ""), {
        providerProfileId: String(body.providerProfileId || "muse2api:muse-spark-v1.5"),
      });
      const campaign = await createBatchCampaign({
        name: String(body.name || `Batch Campaign ${new Date().toISOString().slice(0, 10)}`),
        sourceMode: format === "CSV" ? "CSV_IMPORT" : "JSON_IMPORT",
        priority: Number(body.priority ?? 60),
        items,
      });
      return NextResponse.json({ ok: true, campaign });
    }

    if (action === "control_batch") {
      const ctrl = String(body.batchAction ?? "START_OR_RESUME") as
        | "START_OR_RESUME"
        | "PAUSE"
        | "CANCEL"
        | "STEP_EXECUTE_NEXT"
        | "SET_PRIORITY";
      const campaign = await controlBatchCampaign({
        batchId: String(body.batchId),
        action: ctrl,
        newPriority: body.newPriority !== undefined ? Number(body.newPriority) : undefined,
        maxStepItems: body.maxStepItems !== undefined ? Number(body.maxStepItems) : 1,
      });
      return NextResponse.json({ ok: true, campaign });
    }

    if (action === "extract_shorts") {
      const jobs = await listUnifiedRenderJobsFromDb(5);
      const targetJob =
        jobs.find((j) => j.id === body.renderJobId) ?? jobs[0];
      if (!targetJob || !targetJob.outputVideoKey) {
        return NextResponse.json(
          { ok: false, error: "Run a Unified Render first to extract Shorts candidates" },
          { status: 400 },
        );
      }
      const candidates = await extractConfigurableShortCandidates({
        renderJobId: targetJob.id,
        sourceVideoKey: targetJob.outputVideoKey,
        sourceAspect: targetJob.aspectRatio as "16:9" | "9:16" | "1:1",
        visualTimeline: targetJob.specPayload.visualTimeline,
        config: {
          shortCount: Number(body.shortCount ?? 2),
          targetDurationSec: Number(body.targetDurationSec ?? 3),
          ctaText: String(body.ctaText || "Xem trọn tập trên kênh"),
          brandBadgeText: String(body.brandBadgeText || "MOONREEL"),
        },
      });
      return NextResponse.json({ ok: true, candidates });
    }

    if (action === "approve_short") {
      const updated = await adjustAndApproveShortCandidate({
        shortCandidateId: String(body.shortCandidateId),
        newStartSec: body.newStartSec !== undefined ? Number(body.newStartSec) : undefined,
        newEndSec: body.newEndSec !== undefined ? Number(body.newEndSec) : undefined,
        newHookHeadline: body.newHookHeadline ? String(body.newHookHeadline) : undefined,
        decision: body.decision === "REJECTED" ? "REJECTED" : "APPROVED",
      });
      return NextResponse.json({ ok: true, candidate: updated });
    }

    if (action === "render_short") {
      const rendered = await renderApprovedShortCandidate(String(body.shortCandidateId));
      return NextResponse.json({ ok: true, candidate: rendered });
    }

    return NextResponse.json({ ok: false, error: `Unknown action '${action}'` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
}
