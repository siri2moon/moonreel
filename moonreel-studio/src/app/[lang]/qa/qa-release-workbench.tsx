"use client";

import { useState } from "react";
import type { Locale } from "@/i18n/config";
import type {
  GenreFidelityEvaluation,
  ProjectQualityInspection,
  ShotQualityInspection,
  TargetedCorrectionPlan,
} from "@/lib/qa/schema";
import { apiFetch } from "@/lib/client/api-fetch";

interface QaReleaseWorkbenchProps {
  lang: Locale;
  initialEvaluations: GenreFidelityEvaluation[];
  initialProjectInspections: ProjectQualityInspection[];
  initialShotInspections: ShotQualityInspection[];
  initialCorrections: TargetedCorrectionPlan[];
}

export function QaReleaseWorkbench({
  lang,
  initialEvaluations,
  initialProjectInspections,
  initialShotInspections,
  initialCorrections,
}: QaReleaseWorkbenchProps) {
  const vi = lang === "vi";
  const [tab, setTab] = useState<"FIDELITY" | "SHOT_QA" | "PROJECT_QA" | "CORRECTION">("FIDELITY");
  const [evaluations, setEvaluations] = useState(initialEvaluations);
  const [projectInspections, setProjectInspections] = useState(initialProjectInspections);
  const [shotInspections, setShotInspections] = useState(initialShotInspections);
  const [corrections, setCorrections] = useState(initialCorrections);

  const [expectedGenreSlug, setExpectedGenreSlug] = useState("mystery");
  const [threshold, setThreshold] = useState(90);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleRunFullQa() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "run_full_qa_evaluation",
          expectedGenreSlug,
          acceptanceThreshold: threshold,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? "QA evaluation failed");

      const refreshed = await apiFetch("/api/qa");
      const rJson = (await refreshed.json()) as {
        evaluations?: GenreFidelityEvaluation[];
        projectInspections?: ProjectQualityInspection[];
        shotInspections?: ShotQualityInspection[];
        corrections?: TargetedCorrectionPlan[];
      };
      if (rJson.evaluations) setEvaluations(rJson.evaluations);
      if (rJson.projectInspections) setProjectInspections(rJson.projectInspections);
      if (rJson.shotInspections) setShotInspections(rJson.shotInspections);
      if (rJson.corrections) setCorrections(rJson.corrections);
      setFeedback(
        vi
          ? "Đã chạy hoàn tất Kiểm định Cảnh (17 mục), Kiểm định Dự án (16 mục), Thang 100 điểm Thể loại & Chẩn đoán Sửa lỗi!"
          : "Completed 17-point Shot QA, 16-point Project QA, 100-point Genre Fidelity & Targeted Correction plan!",
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.02] p-4 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2">
            <span className="text-muted">{vi ? "Thể loại DNA Đích:" : "Expected DNA Genre:"}</span>
            <input
              value={expectedGenreSlug}
              onChange={(e) => setExpectedGenreSlug(e.target.value)}
              className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 font-mono"
            />
          </label>
          <label className="flex items-center gap-2">
            <span className="text-muted">{vi ? "Ngưỡng Chấp nhận (/100):" : "Threshold (/100):"}</span>
            <input
              type="number"
              min={60}
              max={100}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-20 rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 font-mono"
            />
          </label>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={handleRunFullQa}
          className="bg-gold text-background rounded-xl px-4 py-2 font-bold disabled:opacity-50"
        >
          {vi ? "Chạy Kiểm định Khép kín Toàn diện" : "Run Closed-Loop QA & Genre Fidelity"}
        </button>
      </div>

      {feedback && (
        <div className="border-gold/30 bg-gold/10 text-gold-light rounded-xl border px-4 py-3 text-xs">
          {feedback}
        </div>
      )}

      <div className="flex flex-wrap gap-2 border-b border-white/10 pb-4">
        {(
          [
            ["FIDELITY", vi ? `1. Thang 100 Điểm Thể loại (${evaluations.length})` : `1. 100-Pt Genre Fidelity (${evaluations.length})`],
            ["SHOT_QA", vi ? `2. Kiểm định Cấp Cảnh 17 Mục (${shotInspections.length})` : `2. 17-Check Shot QA (${shotInspections.length})`],
            ["PROJECT_QA", vi ? `3. Kiểm định Dự án 16 Mục (${projectInspections.length})` : `3. 16-Check Project QA (${projectInspections.length})`],
            ["CORRECTION", vi ? `4. Sửa lỗi Phẫu thuật (${corrections.length})` : `4. Targeted Corrections (${corrections.length})`],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
              tab === k
                ? "border-gold/60 bg-gold/15 text-gold-light"
                : "border-white/10 bg-white/[0.03] text-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "FIDELITY" && (
        <div className="space-y-4">
          {evaluations.length === 0 ? (
            <p className="text-muted py-12 text-center text-sm">
              {vi ? "Chưa có phiếu chấm điểm nào." : "No Genre Fidelity evaluations recorded yet."}
            </p>
          ) : (
            evaluations.map((ev) => (
              <div key={ev.evaluationId} className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
                  <div>
                    <h3 className="font-serif text-lg">
                      {vi ? "Điểm Chất lượng:" : "Quality Score:"}{" "}
                      <span className="text-gold font-mono text-xl font-bold">
                        {ev.totalNumericScore} / 100
                      </span>{" "}
                      <span className="text-muted text-xs">
                        ({vi ? "Ngưỡng" : "Threshold"} {ev.acceptanceThreshold}/100)
                      </span>
                    </h3>
                    <p className="text-muted font-mono text-[11px]">
                      Output Genre: {ev.classifiedOutputPrimaryGenre} / {ev.classifiedOutputSubgenre} · DNA:{" "}
                      {ev.expectedDnaPrimaryGenre}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span
                      className={`rounded-lg border px-3 py-1 font-mono text-xs font-bold ${
                        ev.finalVerdict === "APPROVED_FOR_RELEASE"
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {ev.finalVerdict}
                    </span>
                    {/* Confidence displayed strictly separately from quality score! */}
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                        ev.separateConfidenceReport.isLowConfidence
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                          : "border-sky-500/30 bg-sky-500/10 text-sky-200"
                      }`}
                    >
                      {vi ? "Độ tin cậy độc lập:" : "Separate Epistemic Confidence:"}{" "}
                      {(ev.separateConfidenceReport.overallEpistemicConfidence * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>

                {ev.hardRejections.length > 0 && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5">
                    <p className="font-semibold text-rose-200">
                      {vi
                        ? "Vi phạm Điều kiện Từ chối Cứng (Không bao giờ bị ghi đè bởi điểm số)"
                        : "Hard Rejection Conditions Triggered (Never Overridden by Numeric Score)"}
                    </p>
                    {ev.hardRejections.map((hr) => (
                      <p key={hr.code} className="mt-1 font-mono text-[11px] text-rose-100">
                        [{hr.code}] {hr.explanation}
                      </p>
                    ))}
                  </div>
                )}

                <div className="grid gap-2 md:grid-cols-4">
                  {Object.values(ev.dimensions).map((d) => (
                    <div key={d.dimensionKey} className="rounded-xl border border-white/10 bg-black/30 p-3">
                      <div className="flex items-center justify-between font-mono">
                        <span className="text-gold font-bold">
                          {d.earnedPoints}/{d.maxPoints}
                        </span>
                        <span className="text-muted text-[10px]">
                          conf {(d.confidence * 100).toFixed(0)}%
                        </span>
                      </div>
                      <p className="mt-1 font-semibold">{d.dimensionKey}</p>
                      <p className="text-muted mt-0.5 text-[10px]">{d.evidenceSummary}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "SHOT_QA" && (
        <div className="grid gap-3 md:grid-cols-2">
          {shotInspections.map((s) => (
            <div key={s.inspectionId} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.02] p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold">{s.shotId}</span>
                <span className="font-mono">
                  {s.overallShotScore}/100 · {s.passed ? "PASS" : "FAIL"}
                </span>
              </div>
              {s.rejectedFrames.length > 0 && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-200">
                  {s.rejectedFrames.map((rf) => (
                    <p key={`${rf.frameIndex}-${rf.failureCode}`}>
                      t={rf.timestampSec}s [{rf.failureCode}]: {rf.reason} ({rf.frameStorageKey})
                    </p>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === "PROJECT_QA" && (
        <div className="space-y-3">
          {projectInspections.map((p) => (
            <div key={p.inspectionId} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.02] p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold">{p.videoStorageKey}</span>
                <span className="font-mono">
                  {p.overallProjectTechnicalScore}/100 · A/V Drift {p.avSyncDriftSec}s
                </span>
              </div>
              <p className="text-muted font-mono text-[11px]">
                Black Frames: {p.detectedBlackFrameTimestampsSec.length} · Flashes:{" "}
                {p.detectedFlashTimestampsSec.length} · Freezes: {p.detectedFreezeWindows.length} ·
                LUFS: {p.measuredIntegratedLufs ?? "N/A"}
              </p>
            </div>
          ))}
        </div>
      )}

      {tab === "CORRECTION" && (
        <div className="space-y-3">
          {corrections.map((c) => (
            <div key={c.correctionPlanId} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.02] p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold">
                  Status: {c.status} · fullProjectRegenerated={String(c.fullProjectRegenerated)}
                </span>
                <span className="text-emerald-300 font-mono text-[11px]">
                  Preserved: {c.preservedApprovedShotIds.length} · Affected: {c.affectedShotIds.length}
                </span>
              </div>
              {c.diagnoses.map((d) => (
                <div key={d.shotId} className="rounded-lg bg-black/40 p-2.5">
                  <p className="font-mono font-semibold">
                    {d.shotId} [{d.failureCodes.join(", ")}] · {d.responsibilityLayer} · Attempt{" "}
                    {d.retryAttempt}/{d.maxAutoRetries} → {d.action}
                  </p>
                  <p className="text-muted mt-1">{d.singleVariableChange}</p>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
