"use client";

import { useState } from "react";
import type { Locale } from "@/i18n/config";
import type {
  AudioFirstProductionPlan,
  BatchCampaign,
  ChapterArtifactRecord,
  ExtractedShortCandidate,
  ResourceUsageReport,
  StockMediaAttribution,
} from "@/lib/postproduction/schema";
import { apiFetch } from "@/lib/client/api-fetch";

interface RenderSummaryRow {
  id: string;
  title: string;
  aspectRatio: string;
  qualityProfile: string;
  status: string;
  outputVideoKey: string | null;
  outputSrtKey: string | null;
  outputThumbnailKey: string | null;
  chapters: ChapterArtifactRecord[];
  resourceReport: ResourceUsageReport | null;
}

interface PostProductionDashboardProps {
  lang: Locale;
  initialRenders: RenderSummaryRow[];
  initialAudioFirstPlans: AudioFirstProductionPlan[];
  initialStockAttributions: StockMediaAttribution[];
  initialBatches: BatchCampaign[];
  initialShortCandidates: ExtractedShortCandidate[];
}

export function PostProductionDashboard({
  lang,
  initialRenders,
  initialAudioFirstPlans,
  initialStockAttributions,
  initialBatches,
  initialShortCandidates,
}: PostProductionDashboardProps) {
  const vi = lang === "vi";
  const [activeTab, setActiveTab] = useState<
    "UNIFIED_RENDER" | "AUDIO_FIRST" | "BATCH" | "SHORTS" | "STOCK"
  >("UNIFIED_RENDER");

  const [renders, setRenders] = useState(initialRenders);
  const [audioPlans, setAudioPlans] = useState(initialAudioFirstPlans);
  const [stockList, setStockList] = useState(initialStockAttributions);
  const [batches, setBatches] = useState(initialBatches);
  const [shorts, setShorts] = useState(initialShortCandidates);

  const [renderTitle, setRenderTitle] = useState("Master Multi-Chapter Story Cut");
  const [renderAspect, setRenderAspect] = useState<"16:9" | "9:16" | "1:1">("16:9");
  const [renderQuality, setRenderQuality] = useState<
    "PREVIEW_DRAFT" | "STANDARD_720P" | "MASTER_1080P"
  >("PREVIEW_DRAFT");
  const [dnaProhibitsPanZoom, setDnaProhibitsPanZoom] = useState(true);
  const [burnInSubtitles, setBurnInSubtitles] = useState(true);

  const [afStrategy, setAfStrategy] = useState<
    | "SELECTIVE_KEY_MOMENT_ANIMATION"
    | "FULL_MOTION_VIDEO"
    | "STILL_IMAGE_CINEMATIC_SEQUENCE"
    | "HYBRID_STILL_AND_ANIMATION"
  >("SELECTIVE_KEY_MOMENT_ANIMATION");
  const [afTranscript, setAfTranscript] = useState(
    "Bí mật nào ẩn sau cánh cửa gỗ cũ kỹ? Suốt mười năm không ai dám bước vào căn phòng cuối hành lang. Nhưng đêm nay sự thật cuối cùng đã lộ diện!",
  );

  const [batchName, setBatchName] = useState("Q4 Multi-Script Series Batch");
  const [batchFormat, setBatchFormat] = useState<"CSV" | "JSON">("CSV");
  const [batchManifest, setBatchManifest] = useState(
    'title,scriptText,channelProfileSlug,aspectRatio,targetDurationSec,priority\n"Tập 01: Ngọn Hải Đăng","Ánh đèn chớp tắt giữa màn sương biển đêm.",mystery-vi,9:16,24,80\n"Tập 02: Chiếc La Bàn Đồng","Kim la bàn xoay ngược khi bước qua thềm đá.",mystery-vi,16:9,36,60',
  );

  const [stockQuery, setStockQuery] = useState("Đêm mưa trên phố cổ ánh đèn vàng");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function refreshAll() {
    const res = await apiFetch("/api/postproduction");
    const data = (await res.json()) as {
      ok?: boolean;
      renderJobs?: {
        id: string;
        title: string;
        aspectRatio: string;
        qualityProfile: string;
        status: string;
        outputVideoKey: string | null;
        outputSrtKey: string | null;
        outputThumbnailKey: string | null;
        chaptersPayload: ChapterArtifactRecord[];
        resourceReport: ResourceUsageReport | null;
      }[];
      audioFirstPlans?: AudioFirstProductionPlan[];
      stockAttributions?: StockMediaAttribution[];
      batches?: BatchCampaign[];
      shortCandidates?: ExtractedShortCandidate[];
    };
    if (data.ok) {
      if (data.renderJobs) {
        setRenders(
          data.renderJobs.map((r) => ({
            id: r.id,
            title: r.title,
            aspectRatio: r.aspectRatio,
            qualityProfile: r.qualityProfile,
            status: r.status,
            outputVideoKey: r.outputVideoKey,
            outputSrtKey: r.outputSrtKey,
            outputThumbnailKey: r.outputThumbnailKey,
            chapters: r.chaptersPayload,
            resourceReport: r.resourceReport,
          })),
        );
      }
      if (data.audioFirstPlans) setAudioPlans(data.audioFirstPlans);
      if (data.stockAttributions) setStockList(data.stockAttributions);
      if (data.batches) setBatches(data.batches);
      if (data.shortCandidates) setShorts(data.shortCandidates);
    }
  }

  async function callPostApi(payload: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/postproduction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? "Operation failed");
      await refreshAll();
      setFeedback(okMessage);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 border-b border-white/10 pb-4">
        {(
          [
            ["UNIFIED_RENDER", vi ? "1. Kết xuất Hợp nhất & Báo cáo Tài nguyên" : "1. Unified Renderer & Telemetry"],
            ["AUDIO_FIRST", vi ? "2. Sản xuất Audio-First (Khóa Âm thanh)" : "2. Audio-First Production Mode"],
            ["BATCH", vi ? `3. Bàn điều phối Batch (${batches.length})` : `3. Batch Production Dashboard (${batches.length})`],
            ["SHORTS", vi ? `4. Shorts Có Duyệt (${shorts.length})` : `4. Configurable Shorts (${shorts.length})`],
            ["STOCK", vi ? `5. Kho Tư liệu Tùy chọn (${stockList.length})` : `5. Optional Stock Media (${stockList.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
              activeTab === key
                ? "border-gold/60 bg-gold/15 text-gold-light"
                : "border-white/10 bg-white/[0.03] text-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {feedback && (
        <div className="border-gold/30 bg-gold/10 text-gold-light rounded-xl border px-4 py-3 text-xs">
          {feedback}
        </div>
      )}

      {activeTab === "UNIFIED_RENDER" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-5">
            <h2 className="font-serif text-lg">
              {vi ? "Bộ Kết xuất Dòng thời gian Hợp nhất (FFmpeg)" : "Unified Timeline & Long-Form Chapter Renderer"}
            </h2>
            <label className="block space-y-1">
              <span className="text-muted">{vi ? "Tiêu đề Bản dựng" : "Render Title"}</span>
              <input
                value={renderTitle}
                onChange={(e) => setRenderTitle(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Tỷ lệ Khung hình" : "Output Aspect Ratio"}</span>
                <select
                  value={renderAspect}
                  onChange={(e) => setRenderAspect(e.target.value as "16:9" | "9:16" | "1:1")}
                  className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-2"
                >
                  <option value="16:9">16:9 Landscape</option>
                  <option value="9:16">9:16 Vertical</option>
                  <option value="1:1">1:1 Square</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Cấp Chất lượng" : "Quality Profile"}</span>
                <select
                  value={renderQuality}
                  onChange={(e) =>
                    setRenderQuality(
                      e.target.value as "PREVIEW_DRAFT" | "STANDARD_720P" | "MASTER_1080P",
                    )
                  }
                  className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-2"
                >
                  <option value="PREVIEW_DRAFT">PREVIEW_DRAFT (Fast)</option>
                  <option value="STANDARD_720P">STANDARD_720P</option>
                  <option value="MASTER_1080P">MASTER_1080P</option>
                </select>
              </label>
            </div>
            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={dnaProhibitsPanZoom}
                  onChange={(e) => setDnaProhibitsPanZoom(e.target.checked)}
                />
                <span>
                  {vi
                    ? "Video DNA cấm Pan/Zoom giả tạo (khóa tĩnh toàn pipeline)"
                    : "Video DNA Prohibits Artificial Pan/Zoom (Locked Static)"}
                </span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={burnInSubtitles}
                  onChange={(e) => setBurnInSubtitles(e.target.checked)}
                />
                <span>
                  {vi
                    ? "Xuất cả phụ đề mềm (.srt / mov_text) + phụ đề đốt cứng"
                    : "Embed Soft Subtitles (.srt) + Burned-In Captions"}
                </span>
              </label>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                callPostApi(
                  {
                    action: "run_demo_unified_render",
                    title: renderTitle,
                    aspectRatio: renderAspect,
                    qualityProfile: renderQuality,
                    dnaProhibitsPanZoom,
                    burnInSubtitles,
                  },
                  vi
                    ? "Đã kết xuất thành công bản dựng đa chương kèm báo cáo tài nguyên & đồng bộ A/V!"
                    : "Completed chapterized unified render with A/V sync & resource usage report!",
                )
              }
              className="bg-gold text-background w-full rounded-xl px-4 py-2.5 font-bold disabled:opacity-50"
            >
              {vi ? "Chạy Kết xuất Đa Chương & Đo Đồng bộ A/V" : "Run Chapterized Unified Render"}
            </button>
          </div>

          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-7">
            <h3 className="font-serif text-lg">
              {vi ? "Lịch sử Kết xuất & Báo cáo Sử dụng Tài nguyên" : "Rendered Masters & Resource Telemetry Reports"}
            </h3>
            {renders.length === 0 ? (
              <p className="text-muted py-10 text-center">
                {vi ? "Chưa có bản dựng nào." : "No unified renders executed yet."}
              </p>
            ) : (
              renders.map((r) => (
                <div key={r.id} className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{r.title}</span>
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                      {r.aspectRatio} · {r.qualityProfile} · {r.chapters.length} chapters
                    </span>
                  </div>
                  <p className="text-muted font-mono text-[11px]">
                    MP4: {r.outputVideoKey} | SRT: {r.outputSrtKey ?? "none"} | Thumb:{" "}
                    {r.outputThumbnailKey ?? "none"}
                  </p>
                  {r.resourceReport && (
                    <div className="grid grid-cols-3 gap-2 rounded-lg bg-black/40 p-2.5 font-mono text-[10px]">
                      <div>
                        Wall: {r.resourceReport.wallTimeMs}ms · Passes: {r.resourceReport.ffmpegPassCount}
                      </div>
                      <div>
                        Peak RSS: {(r.resourceReport.peakRssBytes / (1024 * 1024)).toFixed(1)} MiB
                      </div>
                      <div className="text-emerald-300">
                        A/V Drift: {r.resourceReport.avSyncDriftSec}s · LUFS:{" "}
                        {r.resourceReport.measuredIntegratedLufs ?? "N/A"}
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === "AUDIO_FIRST" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-5">
            <h2 className="font-serif text-lg">
              {vi ? "Chế độ Sản xuất Audio-First (Khóa SHA-256)" : "Audio-First Production Mode (Locked Narration)"}
            </h2>
            <p className="text-muted">
              {vi
                ? "Phân tích khoảng lặng âm học từ bản thu thuyết minh có sẵn, giữ nguyên 100% âm thanh gốc không cắt ngắn hay viết lại."
                : "Analyzes acoustic pauses on uploaded long-form narration, preserving 100% of locked audio without rewriting or shortening."}
            </p>
            <label className="block space-y-1">
              <span className="text-muted">{vi ? "Chiến lược Thị giác" : "Visual Timeline Strategy"}</span>
              <select
                value={afStrategy}
                onChange={(e) => setAfStrategy(e.target.value as typeof afStrategy)}
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2"
              >
                <option value="SELECTIVE_KEY_MOMENT_ANIMATION">SELECTIVE_KEY_MOMENT_ANIMATION</option>
                <option value="HYBRID_STILL_AND_ANIMATION">HYBRID_STILL_AND_ANIMATION</option>
                <option value="STILL_IMAGE_CINEMATIC_SEQUENCE">STILL_IMAGE_CINEMATIC_SEQUENCE</option>
                <option value="FULL_MOTION_VIDEO">FULL_MOTION_VIDEO</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-muted">{vi ? "Văn bản Đối chiếu Ngữ nghĩa" : "Transcript Alignment Text"}</span>
              <textarea
                rows={4}
                value={afTranscript}
                onChange={(e) => setAfTranscript(e.target.value)}
                className="w-full rounded-lg border border-white/15 bg-black/40 p-2.5"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                callPostApi(
                  {
                    action: "create_demo_audio_first_plan",
                    visualStrategy: afStrategy,
                    transcriptText: afTranscript,
                    dnaProhibitsPanZoom,
                  },
                  vi
                    ? "Đã khóa SHA-256 bản thu thuyết minh và dựng xong dòng thời gian thị giác Audio-First!"
                    : "Created cryptographically locked Audio-First visual timeline!",
                )
              }
              className="bg-gold text-background w-full rounded-xl px-4 py-2.5 font-bold"
            >
              {vi ? "Phân tích Thuyết minh & Dựng Timeline Audio-First" : "Analyze Narration & Build Audio-First Plan"}
            </button>
          </div>

          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-7">
            <h3 className="font-serif text-lg">
              {vi ? "Kế hoạch Audio-First Đã Khóa Bảo toàn" : "Locked Audio-First Plans"}
            </h3>
            {audioPlans.map((plan) => (
              <div key={plan.planId} className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{plan.title}</span>
                  <span className="text-gold font-mono text-[10px]">
                    {plan.totalAudioDurationSec}s · {plan.visualStrategy}
                  </span>
                </div>
                <p className="text-muted font-mono text-[10px]">
                  SHA-256 Lock: {plan.lockedAudioSha256.slice(0, 24)}... · DNA Prohibits Pan/Zoom:{" "}
                  {String(plan.dnaProhibitsPanZoom)}
                </p>
                <div className="space-y-1">
                  {plan.segments.map((seg) => (
                    <div
                      key={seg.segmentIndex}
                      className="flex items-center justify-between rounded bg-black/40 px-2.5 py-1 text-[11px]"
                    >
                      <span>
                        [{seg.startSec}s-{seg.endSec}s] <b>{seg.semanticRole}</b>: {seg.transcriptText}
                      </span>
                      <span className="font-mono text-[10px] text-sky-300">
                        {seg.assignedVisualKind} ({seg.effectivePanZoom})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "BATCH" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-5">
            <h2 className="font-serif text-lg">
              {vi ? "Tạo Chiến dịch Sản xuất Hàng loạt (CSV / JSON)" : "Create Multi-Project Batch (CSV / JSON)"}
            </h2>
            <input
              value={batchName}
              onChange={(e) => setBatchName(e.target.value)}
              className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2"
            />
            <select
              value={batchFormat}
              onChange={(e) => setBatchFormat(e.target.value as "CSV" | "JSON")}
              className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2"
            >
              <option value="CSV">CSV Manifest</option>
              <option value="JSON">JSON Manifest</option>
            </select>
            <textarea
              rows={6}
              value={batchManifest}
              onChange={(e) => setBatchManifest(e.target.value)}
              className="w-full rounded-lg border border-white/15 bg-black/40 p-2.5 font-mono text-[11px]"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                callPostApi(
                  {
                    action: "create_batch",
                    name: batchName,
                    format: batchFormat,
                    manifestText: batchManifest,
                  },
                  vi
                    ? "Đã khởi tạo chiến dịch Batch kèm ước lượng quota xác thực!"
                    : "Created Batch Campaign with verified provider quota estimates!",
                )
              }
              className="bg-gold text-background w-full rounded-xl px-4 py-2.5 font-bold"
            >
              {vi ? "Khởi tạo Chiến dịch Batch" : "Create Batch Campaign"}
            </button>
          </div>

          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-7">
            <h3 className="font-serif text-lg">
              {vi ? "Điều hành Hàng đợi Batch & Ước lượng Quota Xác thực" : "Batch Queue Controls & Honest Quota Estimates"}
            </h3>
            {batches.map((b) => (
              <div key={b.batchId} className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold">{b.name}</span>
                    <span className="text-muted ml-2 font-mono text-[11px]">
                      [{b.status} · {b.progress.completed}/{b.progress.total} ({b.progress.percentComplete}%)]
                    </span>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        callPostApi(
                          { action: "control_batch", batchId: b.batchId, batchAction: "STEP_EXECUTE_NEXT" },
                          "Executed highest-priority batch item",
                        )
                      }
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] text-emerald-200"
                    >
                      {vi ? "Chạy Mục Ưu tiên" : "Step Run"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        callPostApi(
                          { action: "control_batch", batchId: b.batchId, batchAction: "PAUSE" },
                          "Paused batch",
                        )
                      }
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-200"
                    >
                      {vi ? "Tạm dừng" : "Pause"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        callPostApi(
                          { action: "control_batch", batchId: b.batchId, batchAction: "START_OR_RESUME" },
                          "Resumed batch",
                        )
                      }
                      className="rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] text-sky-200"
                    >
                      {vi ? "Tiếp tục" : "Resume"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        callPostApi(
                          { action: "control_batch", batchId: b.batchId, batchAction: "CANCEL" },
                          "Cancelled batch",
                        )
                      }
                      className="rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] text-rose-200"
                    >
                      {vi ? "Hủy" : "Cancel"}
                    </button>
                  </div>
                </div>
                {b.quotaEstimates.map((q) => (
                  <p key={q.providerProfileId} className="text-muted rounded bg-black/40 p-2 text-[11px]">
                    <b>{q.providerProfileId}</b>: {q.estimatedKeyframeRequests} keyframes +{" "}
                    {q.estimatedVideoClipRequests} clips ({q.totalRequestedVideoSeconds}s, ~
                    {q.estimatedSerialWallMinutes} min) — {q.honestQuotaAdvisory}
                  </p>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "SHORTS" && (
        <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-lg">
                {vi
                  ? "Trích xuất Shorts Có Cấu hình & Cổng Phê duyệt Chủ kênh (Cấm Tự động Đăng)"
                  : "Configurable Shorts Engine & Owner Approval Gate (Zero Auto-Publish)"}
              </h2>
              <p className="text-muted">
                {vi
                  ? "Chủ kênh duyệt hoặc điều chỉnh khoảng thời gian trước khi kết xuất 9:16; không bao giờ tự động đăng lên mạng xã hội."
                  : "Owner approves and adjusts [startSec..endSec] prior to 9:16 Satori+FFmpeg rendering; never publishes automatically."}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                callPostApi(
                  { action: "extract_shorts", shortCount: 2, targetDurationSec: 2.5 },
                  vi
                    ? "Đã trích xuất các ứng viên Shorts (chờ phê duyệt)!"
                    : "Extracted Hook & Cliffhanger Short candidates awaiting owner approval!",
                )
              }
              className="bg-gold text-background rounded-xl px-4 py-2 font-bold"
            >
              {vi ? "Trích xuất Ứng viên Shorts Từ Bản dựng Mới nhất" : "Extract Short Candidates"}
            </button>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {shorts.map((s) => (
              <div key={s.shortCandidateId} className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-gold font-mono font-semibold">{s.criterion}</span>
                  <span className="rounded border border-white/15 px-2 py-0.5 font-mono text-[10px]">
                    {s.approvalStatus} · autoPublished={String(s.autoPublished)}
                  </span>
                </div>
                <p className="font-semibold">{s.hookHeadline}</p>
                <p className="text-muted font-mono text-[11px]">
                  Window: [{s.startSec}s .. {s.endSec}s] ({s.durationSec}s) · Reframe:{" "}
                  {s.reframingStrategy}
                </p>
                {s.renderedShortStorageKey && (
                  <p className="font-mono text-[11px] text-emerald-300">
                    Rendered: {s.renderedShortStorageKey}
                  </p>
                )}
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      callPostApi(
                        {
                          action: "approve_short",
                          shortCandidateId: s.shortCandidateId,
                          decision: "APPROVED",
                        },
                        "Approved Short candidate",
                      )
                    }
                    className="rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-[11px] text-emerald-200"
                  >
                    {vi ? "1. Phê duyệt Khoảng cắt" : "1. Approve Clip"}
                  </button>
                  <button
                    type="button"
                    disabled={busy || s.approvalStatus === "PENDING_OWNER_APPROVAL"}
                    onClick={() =>
                      callPostApi(
                        { action: "render_short", shortCandidateId: s.shortCandidateId },
                        "Rendered approved 9:16 Short",
                      )
                    }
                    className="border-gold/50 bg-gold/15 text-gold-light rounded border px-3 py-1 text-[11px] disabled:opacity-40"
                  >
                    {vi ? "2. Kết xuất Short 9:16" : "2. Render 9:16 Short"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "STOCK" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-5">
            <h2 className="font-serif text-lg">
              {vi ? "Bộ Điều hợp Tư liệu Stock Tùy chọn & Sổ Bản quyền" : "Optional Stock Media Adapter & License Ledger"}
            </h2>
            <input
              value={stockQuery}
              onChange={(e) => setStockQuery(e.target.value)}
              className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                callPostApi(
                  {
                    action: "search_and_acquire_stock",
                    scriptSegment: stockQuery,
                    stockFootageEnabled: true,
                  },
                  vi
                    ? "Đã tìm từ khóa ngữ nghĩa, tải cache SHA-256 và ghi sổ giấy phép tư liệu!"
                    : "Matched semantic keywords, cached asset & logged license attribution!",
                )
              }
              className="bg-gold text-background w-full rounded-xl px-4 py-2.5 font-bold"
            >
              {vi ? "Tìm Tư liệu & Ghi Sổ Giấy phép" : "Match Stock & Record License"}
            </button>
          </div>
          <div className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs lg:col-span-7">
            <h3 className="font-serif text-lg">
              {vi ? "Sổ Ghi công & Giấy phép Tài sản Ngoài" : "External Asset Source & License Attribution Ledger"}
            </h3>
            {stockList.map((st) => (
              <div key={`${st.provider}-${st.externalAssetId}`} className="rounded-xl border border-white/10 bg-black/30 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">
                    {st.provider.toUpperCase()} · {st.externalAssetId}
                  </span>
                  <span className="text-emerald-300">{st.licenseName}</span>
                </div>
                <p className="text-muted text-[11px]">
                  Keyword: &ldquo;{st.searchKeyword}&rdquo; · Creator: {st.creatorName}
                </p>
                <p className="text-muted truncate font-mono text-[10px]">{st.publicSourceUrl}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
