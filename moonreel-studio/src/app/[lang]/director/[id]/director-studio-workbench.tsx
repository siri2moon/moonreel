"use client";

import {
  Camera,
  CheckCircle2,
  Clapperboard,
  Film,
  Layers,
  Lock,
  RefreshCw,
  Sliders,
  Unlock,
  Users,
  Volume2,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useI18n } from "@/i18n/client";
import {
  DIRECTOR_WORKFLOW_STAGES,
  type DirectorProductionSession,
  type DirectorShotNode,
  type StickmanStylePreset,
  type UniversalConsistencyAsset,
} from "@/lib/director/schema";
import { apiFetch } from "@/lib/client/api-fetch";

interface WorkbenchProps {
  initialSession: DirectorProductionSession;
  initialAssets: UniversalConsistencyAsset[];
  stickmanStyles: StickmanStylePreset[];
}

export function DirectorStudioWorkbenchClient({
  initialSession,
  initialAssets,
}: WorkbenchProps) {
  const { locale } = useI18n();
  const isVi = locale === "vi";

  const [session, setSession] = useState<DirectorProductionSession>(initialSession);
  const [assets] = useState<UniversalConsistencyAsset[]>(initialAssets);
  const [selectedShotId, setSelectedShotId] = useState<string>(
    initialSession.timeline.shots[0]?.id ?? "",
  );

  const [scriptDraft, setScriptDraft] = useState(initialSession.validatedScriptText);
  const [authorizeUnlock, setAuthorizeUnlock] = useState(false);

  const selectedShot: DirectorShotNode | undefined =
    session.timeline.shots.find((s) => s.id === selectedShotId) ?? session.timeline.shots[0];

  const [regenAction, setRegenAction] = useState("");
  const [regenCamera, setRegenCamera] = useState("");
  const [regenFraming, setRegenFraming] = useState<DirectorShotNode["framing"]>("medium");

  const [camTripod, setCamTripod] = useState(session.cameraSettings.lockedTripodOnly);
  const [motionFlow, setMotionFlow] = useState(session.motionSettings.maxOpticalFlow);
  const [motionI2vSub, setMotionI2vSub] = useState(session.motionSettings.i2vStaticPromptSubtraction);
  const [audioWpm, setAudioWpm] = useState(session.audioSettings.targetWpm);
  const [audioLufs, setAudioLufs] = useState(session.audioSettings.targetIntegratedLufs);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function postAction(payload: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/director/${session.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { session?: DirectorProductionSession; error?: string };
      if (!res.ok || !data.session) {
        throw new Error(data.error ?? "Operation failed");
      }
      setSession(data.session);
      setScriptDraft(data.session.validatedScriptText);
      setFeedback(okMessage);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & 12-Stage Workflow Progress */}
      <div className="border-border bg-surface/70 space-y-4 rounded-2xl border p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-gold flex items-center gap-2 text-xs font-semibold tracking-wider uppercase">
              <Clapperboard className="h-4 w-4" />
              <span>
                {session.productionMode} · {session.styleEngine}
                {session.selectedStickmanStyleId ? ` (${session.selectedStickmanStyleId})` : ""}
              </span>
            </div>
            <h1 className="mt-1 text-2xl font-bold">{session.title}</h1>
            <div className="text-muted mt-1 flex flex-wrap items-center gap-3 text-xs">
              <span>Genre: {session.genreSlug}</span>
              <span>·</span>
              <span>Aspect Lock: {session.cameraSettings.aspectRatio}</span>
              <span>·</span>
              <span>Provider: {session.providerId}</span>
              <span>·</span>
              <span>
                5-Tier Timeline: {session.timeline.narrativeBeats.length} beats /{" "}
                {session.timeline.scenes.length} scenes / {session.timeline.shots.length} shots /{" "}
                {session.timeline.providerGenerationClips.length} clips /{" "}
                {session.timeline.finalEditSegments.length} edit segments (
                {session.timeline.totalDurationSec.toFixed(1)}s)
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {session.projectId && (
              <Link
                href={`/projects/${session.projectId}`}
                className="border-gold/40 bg-gold/10 text-gold-light rounded-xl border px-3.5 py-2 text-xs font-semibold"
              >
                {isVi ? "Mở Dự án MoonReel Đã Đồng Bộ →" : "Open Synced MoonReel Project →"}
              </Link>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                postAction(
                  {
                    action: "approve_production",
                    stageToApprove: "ALL_GATES",
                    renderMasterPreviewMp4: true,
                    syncToMoonReelProject: true,
                  },
                  isVi
                    ? "Đã phê duyệt sản xuất, dựng MP4 Master Preview và đồng bộ sang MoonReel Projects!"
                    : "Production approved, trimmed Master MP4 rendered & synced to MoonReel Projects!",
                )
              }
              className="bg-gold text-background hover:bg-gold-light flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {session.productionApproved
                ? isVi
                  ? "Đã Duyệt Xuất Bản (Render Lại)"
                  : "Approved (Re-sync & Render)"
                : isVi
                  ? "Phê Duyệt Sản Xuất & Ghép Master MP4"
                  : "Approve Production & Assemble Master MP4"}
            </button>
          </div>
        </div>

        {/* 12 Stages Strip */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {DIRECTOR_WORKFLOW_STAGES.map((stage, idx) => {
            const isGate = session.requiredApprovalGates.includes(stage);
            const isGateApproved = session.approvedGates.some((g) => g.stage === stage);
            return (
              <span
                key={stage}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                  isGate && !isGateApproved
                    ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                }`}
              >
                {idx + 1}. {stage.replace(/_/g, " ")}
                {isGate ? (isGateApproved ? " ✓" : " [GATE]") : ""}
              </span>
            );
          })}
        </div>

        {feedback && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            {feedback}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Master Preview Video Player (when approved/rendered) */}
      {session.masterPreviewVideoKey && (
        <div className="border-gold/30 bg-surface/70 rounded-2xl border p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
            <Film className="text-gold h-4 w-4" />
            {isVi
              ? "Bản Xem Trước Master Edit (Đã Cắt Khớp FinalEditSegments)"
              : "Trimmed Master Edit Preview (Assembled from FinalEditSegments)"}
          </h2>
          <video
            controls
            src={`/api/files/${session.masterPreviewVideoKey}`}
            className="mx-auto max-h-96 rounded-xl border border-white/10 bg-black"
          />
        </div>
      )}

      {/* Row 1: Script Editor + Camera/Motion/Audio Settings */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="border-border bg-surface/60 space-y-3 rounded-2xl border p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              {session.isScriptLocked ? (
                <Lock className="text-gold h-4 w-4" />
              ) : (
                <Unlock className="text-muted h-4 w-4" />
              )}
              {isVi ? "Trình Biên Tập Kịch Bản (Script Editor)" : "Script Editor & Lock Guard"}
            </h2>
            {session.lockedScriptSha256 && (
              <span className="border-gold/30 bg-gold/10 text-gold-light rounded px-2 py-0.5 font-mono text-[10px]">
                SHA-256: {session.lockedScriptSha256.slice(0, 14)}…
              </span>
            )}
          </div>

          <textarea
            rows={5}
            value={scriptDraft}
            onChange={(e) => setScriptDraft(e.target.value)}
            className="border-border bg-background w-full rounded-xl border p-3 text-xs leading-relaxed"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            {session.isScriptLocked && (
              <label className="flex items-center gap-1.5 text-xs text-amber-200">
                <input
                  type="checkbox"
                  checked={authorizeUnlock}
                  onChange={(e) => setAuthorizeUnlock(e.target.checked)}
                />
                <span>
                  {isVi
                    ? "Cấp phép mở khóa để sửa kịch bản gốc"
                    : "Authorize unlocking source narration"}
                </span>
              </label>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                postAction(
                  {
                    action: "update_script",
                    newScriptText: scriptDraft,
                    unlockAuthorization: authorizeUnlock,
                  },
                  isVi ? "Đã cập nhật kịch bản và tái lập kế hoạch!" : "Script updated & re-planned!",
                )
              }
              className="border-border bg-background hover:border-gold/50 rounded-xl border px-3.5 py-1.5 text-xs font-semibold"
            >
              {isVi ? "Xác thực & Cập nhật Kịch bản" : "Validate & Update Script"}
            </button>
          </div>
        </div>

        {/* Camera, Motion & Audio Settings */}
        <div className="border-border bg-surface/60 space-y-4 rounded-2xl border p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Sliders className="text-gold h-4 w-4" />
            {isVi
              ? "Cài đặt Máy quay · Chuyển động · Âm thanh"
              : "Camera · Motion · Audio Director Settings"}
          </h2>

          <div className="grid gap-3 text-xs sm:grid-cols-3">
            <div className="border-border/60 bg-background/50 space-y-2 rounded-xl border p-3">
              <div className="text-gold flex items-center gap-1.5 font-semibold">
                <Camera className="h-3.5 w-3.5" /> Camera
              </div>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={camTripod}
                  onChange={(e) => setCamTripod(e.target.checked)}
                />
                <span>Locked Tripod Only</span>
              </label>
              <div className="text-muted text-[11px]">
                Strict Ratio: <strong>{session.cameraSettings.aspectRatio}</strong> · 180° Axis ON
              </div>
            </div>

            <div className="border-border/60 bg-background/50 space-y-2 rounded-xl border p-3">
              <div className="text-gold flex items-center gap-1.5 font-semibold">
                <RefreshCw className="h-3.5 w-3.5" /> Motion
              </div>
              <label className="block">
                <span className="text-muted text-[11px]">Max Optical Flow</span>
                <input
                  type="number"
                  step="0.5"
                  value={motionFlow}
                  onChange={(e) => setMotionFlow(Number(e.target.value))}
                  className="border-border bg-surface mt-0.5 w-full rounded border px-2 py-1"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={motionI2vSub}
                  onChange={(e) => setMotionI2vSub(e.target.checked)}
                />
                <span>I2V Static Subtraction</span>
              </label>
            </div>

            <div className="border-border/60 bg-background/50 space-y-2 rounded-xl border p-3">
              <div className="text-gold flex items-center gap-1.5 font-semibold">
                <Volume2 className="h-3.5 w-3.5" /> Audio ({session.audioSettings.clockMode})
              </div>
              <label className="block">
                <span className="text-muted text-[11px]">Target WPM</span>
                <input
                  type="number"
                  value={audioWpm}
                  onChange={(e) => setAudioWpm(Number(e.target.value))}
                  className="border-border bg-surface mt-0.5 w-full rounded border px-2 py-1"
                />
              </label>
              <label className="block">
                <span className="text-muted text-[11px]">Target LUFS</span>
                <input
                  type="number"
                  step="0.5"
                  value={audioLufs}
                  onChange={(e) => setAudioLufs(Number(e.target.value))}
                  className="border-border bg-surface mt-0.5 w-full rounded border px-2 py-1"
                />
              </label>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              postAction(
                {
                  action: "update_settings",
                  cameraSettings: { lockedTripodOnly: camTripod },
                  motionSettings: {
                    maxOpticalFlow: motionFlow,
                    i2vStaticPromptSubtraction: motionI2vSub,
                  },
                  audioSettings: {
                    targetWpm: audioWpm,
                    targetIntegratedLufs: audioLufs,
                  },
                },
                isVi ? "Đã lưu cài đặt Camera/Motion/Audio!" : "Saved Camera, Motion & Audio settings!",
              )
            }
            className="border-gold/40 bg-gold/10 text-gold-light rounded-xl border px-4 py-1.5 text-xs font-semibold"
          >
            {isVi ? "Lưu Cài đặt Đạo diễn" : "Save Director Settings"}
          </button>
        </div>
      </div>

      {/* Storyboard Grid & Shot Inspector + Individual Shot Regeneration */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="border-border bg-surface/60 space-y-4 rounded-2xl border p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold">
            {isVi
              ? `Storyboard Trực quan (${session.timeline.shots.length} cú máy — Nhấn để mở Shot Inspector)`
              : `Visual Storyboard (${session.timeline.shots.length} shots — Click to inspect & regenerate)`}
          </h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {session.timeline.shots.map((sh) => (
              <button
                type="button"
                key={sh.id}
                onClick={() => {
                  setSelectedShotId(sh.id);
                  setRegenAction(sh.actionSummary);
                  setRegenCamera(sh.cameraMove);
                  setRegenFraming(sh.framing);
                }}
                className={`overflow-hidden rounded-xl border text-left transition ${
                  selectedShot?.id === sh.id
                    ? "border-gold ring-gold/30 ring-2"
                    : "border-border bg-background/50 hover:border-white/30"
                }`}
              >
                {sh.storyboardPreviewKey && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/files/${sh.storyboardPreviewKey}`}
                    alt={sh.id}
                    className="h-40 w-full bg-black/40 object-contain"
                  />
                )}
                <div className="space-y-1 p-2.5 text-xs">
                  <div className="flex items-center justify-between font-semibold">
                    <span>
                      #{sh.shotIndex + 1} · {sh.framing}
                    </span>
                    <span className="text-gold text-[10px]">
                      {sh.plannedDurationSec.toFixed(1)}s · r{sh.revisionCount}
                    </span>
                  </div>
                  <div className="text-muted truncate text-[11px]">
                    {sh.renderRoute === "CODE_SANDBOX" ? "⚡ Code Sandbox" : `🎬 ${sh.providerId}`} ·{" "}
                    {sh.cameraMove}
                  </div>
                  <p className="line-clamp-2 text-[11px] opacity-85">{sh.narrationExcerpt}</p>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Shot Inspector & Individual Shot Regeneration */}
        {selectedShot && (
          <div className="border-border bg-surface/60 space-y-4 rounded-2xl border p-5 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                Shot Inspector · #{selectedShot.shotIndex + 1} ({selectedShot.id})
              </h2>
              <span className="border-gold/30 bg-gold/10 text-gold-light rounded px-2 py-0.5 text-[10px]">
                Rev {selectedShot.revisionCount}
              </span>
            </div>

            <div className="space-y-2">
              <div>
                <span className="text-gold font-semibold">Keyframe / Image Prompt:</span>
                <pre className="border-border/60 bg-background/70 mt-1 max-h-28 overflow-y-auto rounded-lg border p-2 font-mono text-[10px] whitespace-pre-wrap">
                  {selectedShot.compiledKeyframePrompt}
                </pre>
              </div>
              <div>
                <span className="text-gold font-semibold">Motion / Video Prompt:</span>
                <pre className="border-border/60 bg-background/70 mt-1 max-h-24 overflow-y-auto rounded-lg border p-2 font-mono text-[10px] whitespace-pre-wrap">
                  {selectedShot.compiledMotionPrompt}
                </pre>
              </div>
              <div>
                <span className="text-muted font-semibold">Continuity States Injected:</span>
                <div className="mt-1 space-y-1">
                  {selectedShot.assetContinuityStates.map((st) => (
                    <div
                      key={st.assetId}
                      className="border-border/50 bg-background/40 rounded border px-2 py-1 text-[10px]"
                    >
                      <strong className="text-gold-light">{st.canonicalTag}</strong>: {st.costumeState} ·{" "}
                      {st.propStateAndHolder} · {st.physicalCondition} ({st.screenDirectionFacing})
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="border-border/70 space-y-2 border-t pt-3">
              <div className="font-semibold">
                {isVi ? "Tái tạo Riêng Cú máy Này (Surgical Shot Regen)" : "Individual Shot Regeneration"}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={regenFraming}
                  onChange={(e) => setRegenFraming(e.target.value as DirectorShotNode["framing"])}
                  className="border-border bg-background rounded-lg border px-2 py-1.5"
                >
                  <option value="extreme_wide">extreme_wide</option>
                  <option value="wide_establishing">wide_establishing</option>
                  <option value="medium">medium</option>
                  <option value="medium_closeup">medium_closeup</option>
                  <option value="closeup_insert">closeup_insert</option>
                </select>
                <input
                  value={regenCamera}
                  onChange={(e) => setRegenCamera(e.target.value)}
                  placeholder={selectedShot.cameraMove}
                  className="border-border bg-background rounded-lg border px-2 py-1.5"
                />
              </div>
              <textarea
                rows={2}
                value={regenAction}
                onChange={(e) => setRegenAction(e.target.value)}
                placeholder={selectedShot.actionSummary}
                className="border-border bg-background w-full rounded-lg border p-2"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  postAction(
                    {
                      action: "regenerate_shot",
                      shotId: selectedShot.id,
                      overrideActionSummary: regenAction || undefined,
                      overrideCameraMove: regenCamera || undefined,
                      overrideFraming: regenFraming,
                    },
                    isVi
                      ? `Đã tái tạo riêng ${selectedShot.id} mà không ảnh hưởng các cú máy lân cận!`
                      : `Regenerated ${selectedShot.id} while keeping neighboring shots intact!`,
                  )
                }
                className="bg-gold/20 border-gold/50 text-gold-light flex w-full items-center justify-center gap-1.5 rounded-xl border py-2 font-semibold"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {isVi ? "Tái tạo Cú máy Đang chọn" : "Regenerate Selected Shot Only"}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 5-Tier Multi-Level Timeline Visualizer */}
      <div className="border-border bg-surface/60 space-y-4 rounded-2xl border p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Layers className="text-gold h-4 w-4" />
          {isVi
            ? "Dòng Thời Gian Đa Tầng 5 Cấp (Beat → Scene → Shot ↔ Provider Clip → Trimmed Final Edit Segment)"
            : "5-Tier Multi-Level Timeline (Beats → Scenes → Shots ↔ Provider Generation Clips → Final Edit Segments)"}
        </h2>

        <div className="space-y-3 text-xs">
          <div>
            <div className="text-muted mb-1 text-[11px] font-semibold">
              1. Narrative Beats ({session.timeline.narrativeBeats.length}) & 2. Scenes (
              {session.timeline.scenes.length})
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              {session.timeline.scenes.map((sc) => (
                <div key={sc.id} className="border-border/60 bg-background/50 rounded-lg border p-2.5">
                  <div className="flex justify-between font-semibold">
                    <span>
                      {sc.title} ({sc.shotIds.length} shots)
                    </span>
                    <span className="text-gold font-mono text-[11px]">
                      {sc.audioCueStartSec.toFixed(1)}s–{sc.audioCueEndSec.toFixed(1)}s
                    </span>
                  </div>
                  <div className="text-muted mt-1 line-clamp-2 text-[11px]">{sc.narrationText}</div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-muted mb-1 text-[11px] font-semibold">
              4. Provider Generation Clips ({session.timeline.providerGenerationClips.length}) → 5. Final
              Edit Segments ({session.timeline.finalEditSegments.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead>
                  <tr className="border-border/60 text-muted border-b">
                    <th className="py-1.5 pr-3">Final Segment</th>
                    <th className="py-1.5 pr-3">Master Time</th>
                    <th className="py-1.5 pr-3">Shot</th>
                    <th className="py-1.5 pr-3">Provider Clip (Raw Duration)</th>
                    <th className="py-1.5 pr-3">Source Sub-Clip Trim</th>
                    <th className="py-1.5">Transition</th>
                  </tr>
                </thead>
                <tbody>
                  {session.timeline.finalEditSegments.map((seg) => {
                    const clip = session.timeline.providerGenerationClips.find(
                      (c) => c.id === seg.generationClipId,
                    );
                    return (
                      <tr key={seg.id} className="border-border/30 border-b">
                        <td className="py-1.5 pr-3 font-mono font-semibold">{seg.id}</td>
                        <td className="text-gold py-1.5 pr-3 font-mono">
                          {seg.timelineStartSec.toFixed(2)}s → {seg.timelineEndSec.toFixed(2)}s
                        </td>
                        <td className="py-1.5 pr-3 font-mono">{seg.shotId}</td>
                        <td className="py-1.5 pr-3 font-mono">
                          {seg.generationClipId} ({clip?.providerId} ·{" "}
                          {clip?.rawGeneratedDurationSec.toFixed(1)}s · covers [
                          {clip?.coveredShotIds.join(", ")}])
                        </td>
                        <td className="py-1.5 pr-3 font-mono text-emerald-300">
                          [{seg.sourceTrimInSec.toFixed(2)}s .. {seg.sourceTrimOutSec.toFixed(2)}s]
                        </td>
                        <td className="py-1.5">{seg.transitionIn}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Universal Asset Registry & Cinematic Bibles Summary */}
      <div className="border-border bg-surface/60 space-y-3 rounded-2xl border p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Users className="text-gold h-4 w-4" />
          {isVi
            ? `Tài sản Nhất quán Đang Khóa Cho Phiên Này (${assets.length})`
            : `Locked Session Consistency Assets (${assets.length})`}
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {assets.map((a) => (
            <div key={a.id} className="border-border/60 bg-background/50 space-y-1.5 rounded-xl border p-3 text-xs">
              <div className="flex items-center justify-between font-mono font-bold">
                <span className="text-gold-light">{a.canonicalTag}</span>
                <span className="text-muted text-[10px]">
                  {a.assetType} · v{a.versionNumber}
                </span>
              </div>
              <p className="text-[11px] opacity-90">{a.canonicalDescription}</p>
              <div className="text-muted text-[10px]">
                Forbidden: {a.forbiddenVariationRules.join(", ") || "none"}
              </div>
              <div className="text-[10px] text-emerald-300">
                Ref Sheets: {a.referenceAssets.length} · Used in {a.usageHistory.length} shot records
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
