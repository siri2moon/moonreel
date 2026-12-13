"use client";

import {
  ArrowLeft,
  Check,
  Dna,
  Download,
  Edit3,
  FileText,
  Play,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  ErrorNote,
  Field,
  PageHeader,
  SectionTitle,
  Tone,
  inputClass,
} from "@/components/ui";
import { useI18n } from "@/i18n/client";
import {
  EPISTEMIC_STATUSES,
  TAXONOMY_AXES,
  type EpistemicStatus,
  type ReferenceAnalysisRecord,
  type TaxonomyAxis,
} from "@/lib/video-intelligence/schema";
import {
  AXIS_METADATA,
  STARTER_VISUAL_FAMILIES,
} from "@/lib/video-intelligence/taxonomy";
import { apiFetch } from "@/lib/client/api-fetch";

function fileEndpoint(storageKey: string | null | undefined): string | null {
  if (!storageKey) return null;
  return `/api/files/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
}

function epistemicTone(status: EpistemicStatus): Tone {
  switch (status) {
    case "USER_CONFIRMED":
      return "gold";
    case "OBSERVED":
    case "MEASURED":
      return "success";
    case "INFERRED":
      return "info";
    case "UNKNOWN":
      return "muted";
  }
}

export function AnalysisWorkbenchClient({
  initial,
  taxonomyOptions,
}: {
  initial: ReferenceAnalysisRecord;
  taxonomyOptions: Record<string, { slug: string; labelEn: string; labelVi: string }[]>;
}) {
  const { t, locale } = useI18n();
  const isVi = locale === "vi";

  const [record, setRecord] = useState<ReferenceAnalysisRecord>(initial);
  const [activeShotIdx, setActiveShotIdx] = useState<number>(1);
  const [evidenceFilter, setEvidenceFilter] = useState<EpistemicStatus | "ALL">("ALL");
  const [editingClass, setEditingClass] = useState(false);
  const [draftVisualFams, setDraftVisualFams] = useState<string[]>(
    initial.classification?.visualProductionFamilies.map((f) => f.slug) ?? [],
  );
  const [draftAxes, setDraftAxes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [dnaNotice, setDnaNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Poll while queued or analyzing
  useEffect(() => {
    if (record.status !== "queued" && record.status !== "analyzing") return;
    const timer = setInterval(async () => {
      const res = await apiFetch(`/api/intelligence/${record.id}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data.record) {
          setRecord(data.record);
        }
      }
    }, 1800);
    return () => clearInterval(timer);
  }, [record.id, record.status]);

  function seekTo(sec: number, shotIndex?: number) {
    if (shotIndex !== undefined) setActiveShotIdx(shotIndex);
    if (videoRef.current) {
      videoRef.current.currentTime = Math.max(0, sec);
      void videoRef.current.play().catch(() => {});
    }
  }

  function beginEditClassification() {
    if (!record.classification) return;
    setDraftVisualFams(record.classification.visualProductionFamilies.map((f) => f.slug));
    const map: Record<string, string> = {};
    for (const ax of TAXONOMY_AXES) {
      map[ax] = record.classification.axes[ax].labels.map((l) => l.slug).join(", ");
    }
    setDraftAxes(map);
    setEditingClass(true);
  }

  async function saveClassificationEdits() {
    setBusy(true);
    setError(null);
    try {
      const axesPayload: Partial<Record<TaxonomyAxis, string[]>> = {};
      for (const ax of TAXONOMY_AXES) {
        const raw = draftAxes[ax] ?? "";
        const items = raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (items.length > 0) axesPayload[ax] = items;
      }

      const res = await apiFetch(`/api/intelligence/${record.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visualProductionFamilies: draftVisualFams.length ? draftVisualFams : ["unknown"],
          axes: axesPayload,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update classification");
      setRecord(data.record);
      setEditingClass(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmProposedNode(proposedSlug: string) {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/intelligence/${record.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmProposedSlugs: [proposedSlug] }),
      });
      const data = await res.json();
      if (res.ok && data.record) setRecord(data.record);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveAsVideoDna() {
    setBusy(true);
    setError(null);
    setDnaNotice(null);
    try {
      const res = await apiFetch(`/api/intelligence/${record.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_dna", name: `${record.title} DNA` }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save Video DNA");
      if (data.record) setRecord(data.record);
      setDnaNotice(
        data.protectedApprovedSlugPreserved
          ? isVi
            ? `Đã lưu bản nháp mới '${data.entry.slug}' (giữ nguyên Khuôn mẫu Approved gốc không bị ghi đè).`
            : `Saved new draft '${data.entry.slug}' (existing approved template preserved without overwrite).`
          : isVi
            ? `Đã khử IP và lưu vào Thư viện Video DNA: '${data.entry.slug}'`
            : `IP-sanitized and saved to Video DNA Library: '${data.entry.slug}'`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const videoUrl = fileEndpoint(record.videoStorageKey);
  const storyboardUrl = fileEndpoint(record.storyboardStorageKey);
  const totalDur =
    record.mediaInfo?.durationSec ||
    record.shots.reduce((a, s) => a + s.durationSec, 0) ||
    1;
  const activeShot = record.shots.find((s) => s.index === activeShotIdx) ?? record.shots[0] ?? null;

  const filteredEvidence =
    evidenceFilter === "ALL"
      ? record.evidenceLedger
      : record.evidenceLedger.filter((e) => e.epistemicStatus === evidenceFilter);

  return (
    <div className="flex flex-col gap-7">
      <div>
        <Link
          href={`/${locale}/intelligence`}
          className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted hover:text-gold"
        >
          <ArrowLeft className="size-3.5" /> {t.intelligence.backToHub}
        </Link>
        <PageHeader
          eyebrow={`SHA-256 · ${record.sha256.slice(0, 16)}…`}
          title={record.title}
          description={
            record.mediaInfo
              ? `${record.mediaInfo.width}×${record.mediaInfo.height} (${record.mediaInfo.aspectRatio}) · ${record.mediaInfo.fps} fps · ${record.mediaInfo.durationSec.toFixed(2)}s · ${record.shots.length} shots · ${(record.processingTimeMs / 1000).toFixed(2)}s`
              : record.status
          }
          actions={
            <div className="flex flex-wrap gap-2">
              {record.status === "ready" && (
                <>
                  <Button disabled={busy} onClick={handleSaveAsVideoDna}>
                    <Dna /> {record.savedDnaId ? t.intelligence.savedDnaBadge : t.intelligence.saveDna}
                  </Button>
                  <a
                    href={`/api/intelligence/${record.id}/export?format=videomd`}
                    className="frost inline-flex h-10 items-center gap-2 rounded-full px-4 text-xs font-medium hover:text-gold-light"
                  >
                    <FileText className="size-4" /> {t.intelligence.exportVideoMd}
                  </a>
                  <a
                    href={`/api/intelligence/${record.id}/export?format=json`}
                    className="frost inline-flex h-10 items-center gap-2 rounded-full px-4 text-xs font-medium hover:text-gold-light"
                  >
                    <Download className="size-4" /> {t.intelligence.exportJson}
                  </a>
                </>
              )}
            </div>
          }
        />
      </div>

      {error && <ErrorNote>{error}</ErrorNote>}
      {dnaNotice && (
        <div className="flex items-center gap-2 rounded-2xl bg-success/10 px-4 py-3 text-sm text-success ring-1 ring-success/25">
          <ShieldCheck className="size-4 shrink-0" /> {dnaNotice}
        </div>
      )}
      {record.error && <ErrorNote>{record.error}</ErrorNote>}

      {/* 1. 14-Stage Analysis Progress */}
      <Card className="p-6">
        <SectionTitle
          aside={
            <Badge
              tone={
                record.status === "ready"
                  ? "success"
                  : record.status === "failed"
                    ? "danger"
                    : "info"
              }
            >
              {record.status.toUpperCase()}
            </Badge>
          }
        >
          {t.intelligence.progressTitle}
        </SectionTitle>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {record.stages.map((st) => (
            <div
              key={st.stageNumber}
              className="frost flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
            >
              <span className="truncate">{isVi ? st.labelVi : st.labelEn}</span>
              <Badge
                tone={
                  st.status === "completed"
                    ? "success"
                    : st.status === "running"
                      ? "gold"
                      : st.status === "failed"
                        ? "danger"
                        : "muted"
                }
              >
                {st.status}
              </Badge>
            </div>
          ))}
        </div>
      </Card>

      {/* 2. Video Player & Synchronized Shot Timeline */}
      {record.shots.length > 0 && (
        <Card className="p-6">
          <SectionTitle>{t.intelligence.playerTitle}</SectionTitle>
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5">
              {videoUrl ? (
                <video
                  ref={videoRef}
                  src={videoUrl}
                  controls
                  playsInline
                  className="max-h-[420px] w-full rounded-2xl bg-black object-contain"
                />
              ) : (
                <div className="frost flex h-60 items-center justify-center rounded-2xl p-6 text-center text-xs text-muted">
                  {isVi
                    ? "Bản ghi được nhập từ tệp báo cáo VIDEO.md (không đính kèm luồng video thô)."
                    : "Imported from standalone VIDEO.md report (no raw video stream attached)."}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-4 lg:col-span-7">
              {/* Proportional Shot Timeline Bar */}
              <div>
                <p className="mb-2 text-xs text-muted">
                  {isVi
                    ? "Bấm vào từng phân đoạn cảnh trên thanh thời gian để tua trình phát và xem thông số đo lường:"
                    : "Click any shot segment on the timeline bar to seek the player and inspect shot forensics:"}
                </p>
                <div className="flex h-10 w-full overflow-hidden rounded-xl bg-black/50 p-1 ring-1 ring-white/10">
                  {record.shots.map((sh) => {
                    const widthPct = Math.max(3, (sh.durationSec / totalDur) * 100);
                    const isSelected = activeShot?.index === sh.index;
                    return (
                      <button
                        key={sh.id}
                        type="button"
                        style={{ width: `${widthPct}%` }}
                        onClick={() => seekTo(sh.startSec, sh.index)}
                        className={`mx-0.5 flex items-center justify-center truncate rounded-lg px-1 text-[11px] font-semibold transition ${
                          isSelected
                            ? "bg-gold text-[#21180a]"
                            : "bg-white/10 text-foreground hover:bg-gold/25"
                        }`}
                        title={`#${sh.index} (${sh.startSec.toFixed(1)}s–${sh.endSec.toFixed(1)}s) · ${sh.topVisualFamily}`}
                      >
                        #{sh.index}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeShot && (
                <div className="frost flex flex-col gap-3 rounded-2xl p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold">
                      Shot #{activeShot.index} · {activeShot.startSec.toFixed(2)}s – {activeShot.endSec.toFixed(2)}s (
                      {activeShot.durationSec.toFixed(2)}s)
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge tone={epistemicTone(activeShot.epistemicStatus)}>
                        {activeShot.epistemicStatus}
                      </Badge>
                      <Badge tone="gold">
                        {activeShot.topVisualFamily} ({Math.round(activeShot.topVisualFamilyConfidence * 100)}%)
                      </Badge>
                      <Badge tone="muted">rea: {activeShot.reaBaseLabel}</Badge>
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-3">
                    <div>
                      <span className="text-subtle">Camera / Transition:</span>{" "}
                      <strong>
                        {activeShot.cameraMove} / {activeShot.transitionIn}
                      </strong>
                    </div>
                    <div>
                      <span className="text-subtle">Optical Flow / Stepped:</span>{" "}
                      <strong>
                        {activeShot.motion.opticalFlowMean.toFixed(2)} px ·{" "}
                        {Math.round(activeShot.motion.steppedCadenceRatio * 100)}%
                      </strong>
                    </div>
                    <div>
                      <span className="text-subtle">Warm Paper / Grain σ:</span>{" "}
                      <strong>
                        {Math.round(activeShot.visualSemantics.warmPaperRatio * 100)}% ·{" "}
                        {activeShot.visualSemantics.highFreqGrainSigma.toFixed(2)}
                      </strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-subtle">{isVi ? "Bảng màu đo được:" : "Measured Palette:"}</span>
                    {activeShot.visualSemantics.dominantHexPalette.map((hx) => (
                      <span key={hx} className="inline-flex items-center gap-1 rounded-full bg-black/40 px-2 py-0.5 font-mono">
                        <span className="size-3 rounded-full ring-1 ring-white/20" style={{ backgroundColor: hx }} />
                        {hx}
                      </span>
                    ))}
                  </div>

                  {activeShot.ocrItems.length > 0 && (
                    <div>
                      <span className="text-subtle">OCR Text:</span>{" "}
                      <span className="font-mono text-gold-light">
                        {activeShot.ocrItems.map((o) => `${o.text} (${o.normalizedHeightPx1080}px)`).join(" · ")}
                      </span>
                    </div>
                  )}

                  {activeShot.uncertaintyReasons.length > 0 && (
                    <p className="text-[11px] text-muted">
                      {isVi ? "Lưu ý độ bất định:" : "Uncertainty:"} {activeShot.uncertaintyReasons.join(" ")}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* 3. Keyframe Contact Sheet & Storyboard */}
      {(storyboardUrl || record.shots.some((s) => s.adaptiveKeyframes.length > 0)) && (
        <Card className="p-6">
          <SectionTitle>{t.intelligence.contactSheetTitle}</SectionTitle>
          {storyboardUrl && (
            <div className="mb-5">
              <p className="mb-2 text-xs text-muted">rea-video Overview Storyboard</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={storyboardUrl}
                alt="Video Storyboard"
                className="max-h-72 rounded-2xl border border-white/10 object-contain"
              />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {record.shots.map((sh) => (
              <div key={sh.id} className="frost flex flex-col gap-2 rounded-2xl p-3">
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => seekTo(sh.startSec, sh.index)}
                    className="inline-flex items-center gap-1 font-semibold text-gold hover:underline"
                  >
                    <Play className="size-3" /> Shot #{sh.index} ({sh.startSec.toFixed(1)}s–{sh.endSec.toFixed(1)}s)
                  </button>
                  <span className="text-subtle">{sh.topVisualFamily}</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {sh.adaptiveKeyframes.map((kf) => {
                    const u = fileEndpoint(kf.storageKey);
                    return u ? (
                      <button
                        key={kf.storageKey}
                        type="button"
                        onClick={() => seekTo(kf.timeSec, sh.index)}
                        className="group relative overflow-hidden rounded-lg bg-black"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={u} alt={kf.role} className="aspect-video w-full object-cover" />
                        <span className="absolute bottom-0.5 left-0.5 rounded bg-black/75 px-1 text-[9px] text-white">
                          {kf.role} {kf.timeSec.toFixed(1)}s
                        </span>
                      </button>
                    ) : null;
                  })}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 4. 13-Axis Genre Hierarchy & Editable Classification */}
      {record.classification && (
        <Card className="p-6">
          <SectionTitle
            aside={
              !editingClass ? (
                <Button size="sm" variant="secondary" onClick={beginEditClassification}>
                  <Edit3 /> {t.intelligence.editClassification}
                </Button>
              ) : (
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setEditingClass(false)}>
                    {t.intelligence.cancelEdit}
                  </Button>
                  <Button size="sm" disabled={busy} onClick={saveClassificationEdits}>
                    <Check /> {t.intelligence.saveClassification}
                  </Button>
                </div>
              )
            }
          >
            {t.intelligence.taxonomyTitle}
          </SectionTitle>

          <p className="mb-4 text-xs text-muted">{record.classification.hybridSummary}</p>

          {/* Visual Production Families */}
          <div className="mb-5 rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/10">
            <p className="mb-2 text-xs font-semibold text-gold uppercase">
              {isVi ? "Họ Sản xuất Hình ảnh (Visual Production Families)" : "Visual Production Families"}
            </p>
            {!editingClass ? (
              <div className="flex flex-wrap gap-2">
                {record.classification.visualProductionFamilies.map((vf) => (
                  <Badge key={vf.slug} tone={epistemicTone(vf.epistemicStatus)}>
                    {isVi ? vf.labelVi : vf.labelEn}
                    {vf.confidence !== null ? ` · ${Math.round(vf.confidence * 100)}%` : ""} [{vf.epistemicStatus}]
                  </Badge>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {STARTER_VISUAL_FAMILIES.map((fam) => {
                  const active = draftVisualFams.includes(fam.slug);
                  return (
                    <button
                      key={fam.slug}
                      type="button"
                      onClick={() =>
                        setDraftVisualFams((prev) =>
                          prev.includes(fam.slug) ? prev.filter((x) => x !== fam.slug) : [...prev, fam.slug],
                        )
                      }
                      className={`rounded-full px-3 py-1 text-xs transition ${
                        active ? "bg-gold font-semibold text-[#21180a]" : "frost text-muted hover:text-foreground"
                      }`}
                    >
                      {isVi ? fam.labelVi : fam.labelEn}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Proposed New Taxonomy Nodes */}
          {record.classification.proposedNewNodes.length > 0 && (
            <div className="mb-5 rounded-2xl bg-gold/10 p-4 ring-1 ring-gold/25">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-gold-light">
                <Sparkles className="size-3.5" />
                {isVi
                  ? "Đề xuất Nút Phân loại Mới (Mở rộng Cây Thể loại)"
                  : "Proposed New Taxonomy Nodes (Expandable Taxonomy)"}
              </p>
              <div className="flex flex-col gap-2">
                {record.classification.proposedNewNodes.map((pn) => (
                  <div key={pn.proposedSlug} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      <strong>{isVi ? pn.labelVi : pn.labelEn}</strong> ({pn.axis}) — {pn.triggerEvidence}
                    </span>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => handleConfirmProposedNode(pn.proposedSlug)}>
                      <Check /> {isVi ? "Chấp nhận nút mới" : "Accept Node"}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 13 Independent Axes Grid */}
          <div className="grid gap-3 md:grid-cols-2">
            {TAXONOMY_AXES.map((ax) => {
              const axisData = record.classification!.axes[ax];
              const meta = AXIS_METADATA[ax];
              const suggestions = taxonomyOptions[ax] ?? [];
              return (
                <div key={ax} className="frost flex flex-col gap-2 rounded-2xl p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold">{isVi ? meta.labelVi : meta.labelEn}</span>
                    <Badge tone={epistemicTone(axisData.epistemicStatus)}>{axisData.epistemicStatus}</Badge>
                  </div>

                  {!editingClass ? (
                    <div className="flex flex-wrap gap-1.5">
                      {axisData.labels.map((lbl) => (
                        <Badge key={lbl.slug} tone={lbl.slug === "unknown" ? "muted" : "info"}>
                          {isVi ? lbl.labelVi : lbl.labelEn}
                          {lbl.confidence !== null ? ` (${Math.round(lbl.confidence * 100)}%)` : ""}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <Field
                      label={isVi ? "Nhập nhãn (cách nhau dấu phẩy, hỗ trợ tạo nhãn mới)" : "Labels (comma-separated, custom nodes supported)"}
                    >
                      <input
                        type="text"
                        value={draftAxes[ax] ?? ""}
                        onChange={(e) => setDraftAxes((prev) => ({ ...prev, [ax]: e.target.value }))}
                        className={`${inputClass} text-xs`}
                      />
                      {suggestions.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {suggestions.slice(0, 8).map((sug) => (
                            <button
                              key={sug.slug}
                              type="button"
                              onClick={() =>
                                setDraftAxes((prev) => {
                                  const cur = (prev[ax] ?? "")
                                    .split(",")
                                    .map((s) => s.trim())
                                    .filter(Boolean)
                                    .filter((s) => s !== "unknown");
                                  const next = cur.includes(sug.slug) ? cur : [...cur, sug.slug];
                                  return { ...prev, [ax]: next.join(", ") };
                                })
                              }
                              className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-muted hover:text-gold"
                            >
                              +{sug.slug}
                            </button>
                          ))}
                        </div>
                      )}
                    </Field>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* 5. Evidence, Confidence & Provenance Panel */}
      {record.evidenceLedger.length > 0 && (
        <Card className="p-6">
          <SectionTitle
            aside={
              <div className="flex flex-wrap gap-1.5">
                {(["ALL", ...EPISTEMIC_STATUSES] as const).map((st) => (
                  <Button
                    key={st}
                    size="sm"
                    variant={evidenceFilter === st ? "primary" : "secondary"}
                    onClick={() => setEvidenceFilter(st)}
                  >
                    {st}
                  </Button>
                ))}
              </div>
            }
          >
            {t.intelligence.evidenceTitle}
          </SectionTitle>
          <div className="flex flex-col gap-2.5">
            {filteredEvidence.map((ev) => (
              <div key={ev.id} className="frost flex flex-col gap-1.5 rounded-2xl p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{isVi ? ev.titleVi : ev.titleEn}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge tone={epistemicTone(ev.epistemicStatus)}>{ev.epistemicStatus}</Badge>
                    {ev.confidence !== null && (
                      <Badge tone="muted">{Math.round(ev.confidence * 100)}%</Badge>
                    )}
                  </div>
                </div>
                <p className="text-foreground/90">{ev.valueSummary}</p>
                {ev.uncertaintyNote && <p className="text-[11px] text-gold-light">⚠ {ev.uncertaintyNote}</p>}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-subtle">
                  <span>
                    Stage {ev.provenance.stage} · {ev.provenance.tool} ({ev.provenance.method})
                  </span>
                  {ev.timestamps.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {ev.timestamps.slice(0, 4).map((ts, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => seekTo(ts.startSec)}
                          className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-gold hover:underline"
                        >
                          @{ts.startSec.toFixed(1)}s
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 6. Production Methodology & Muse Feasibility Report */}
      {record.recipe && (
        <Card className="p-6">
          <SectionTitle
            aside={
              <Badge
                tone={
                  record.recipe.museFeasibility.score0to100 >= 80
                    ? "success"
                    : record.recipe.museFeasibility.score0to100 >= 65
                      ? "gold"
                      : "info"
                }
              >
                Muse Feasibility: {record.recipe.museFeasibility.score0to100}/100 (
                {record.recipe.museFeasibility.verdict})
              </Badge>
            }
          >
            {t.intelligence.methodologyTitle}
          </SectionTitle>
          <p className="mb-4 text-sm text-muted">{record.recipe.providerNeutralSummary}</p>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="frost rounded-2xl p-4 text-xs">
              <h3 className="mb-2 font-semibold text-success">
                {isVi ? "Quy tắc Bắt buộc Giữ Nhất quán (Invariants)" : "Must Remain Consistent (Invariants)"}
              </h3>
              <ul className="flex flex-col gap-1.5 text-muted">
                {record.recipe.mustRemainConsistent.map((item, i) => (
                  <li key={i}>• {item}</li>
                ))}
              </ul>
            </div>

            <div className="frost rounded-2xl p-4 text-xs">
              <h3 className="mb-2 font-semibold text-info">
                {isVi ? "Thành phần Tự do Sáng tạo Mới (Variables)" : "May Vary Freely (Original Expression)"}
              </h3>
              <ul className="flex flex-col gap-1.5 text-muted">
                {record.recipe.mayVaryFreely.map((item, i) => (
                  <li key={i}>• {item}</li>
                ))}
              </ul>
            </div>

            <div className="frost rounded-2xl p-4 text-xs">
              <h3 className="mb-2 font-semibold text-gold">
                {isVi ? "Phân bố Thời lượng Cảnh & Chuyển động" : "Shot Duration Distribution & Framing"}
              </h3>
              <p className="mb-1 text-muted">
                Min {record.recipe.shotDurationDistribution.minSec}s · P25{" "}
                {record.recipe.shotDurationDistribution.p25Sec}s · Median{" "}
                <strong>{record.recipe.shotDurationDistribution.medianSec}s</strong> · P75{" "}
                {record.recipe.shotDurationDistribution.p75Sec}s · Max{" "}
                {record.recipe.shotDurationDistribution.maxSec}s
              </p>
              <p className="mb-2 text-muted">
                Buckets: &lt;2s ({record.recipe.shotDurationDistribution.buckets.rapidUnder2s}) · 2–4s (
                {record.recipe.shotDurationDistribution.buckets.short2to4s}) · 4–7s (
                {record.recipe.shotDurationDistribution.buckets.medium4to7s}) · &gt;7s (
                {record.recipe.shotDurationDistribution.buckets.longOver7s})
              </p>
              <ul className="flex flex-col gap-1 text-muted">
                {record.recipe.cameraFramingPatterns.map((c, i) => (
                  <li key={i}>• Camera: {c}</li>
                ))}
                {record.recipe.characterMovementPatterns.map((m, i) => (
                  <li key={i}>• Motion: {m}</li>
                ))}
              </ul>
            </div>

            <div className="frost rounded-2xl p-4 text-xs">
              <h3 className="mb-2 font-semibold text-gold">
                {isVi ? "Đánh giá Tái tạo bằng Muse (muse2api)" : "Muse Reproduction Feasibility & Workarounds"}
              </h3>
              <ul className="flex flex-col gap-1.5 text-muted">
                {record.recipe.museFeasibility.recommendedWorkarounds.map((w, i) => (
                  <li key={i}>✓ {w}</li>
                ))}
                {record.recipe.museFeasibility.muse2ApiConstraints.map((c, i) => (
                  <li key={i} className="text-subtle">
                    • Constraint: {c}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>
      )}

      {/* 7. Unsupported / Optional Runtime Capabilities Disclosure */}
      {record.unsupportedCapabilities.length > 0 && (
        <Card className="p-5">
          <SectionTitle>{t.intelligence.unsupportedTitle}</SectionTitle>
          <div className="flex flex-col gap-2 text-xs text-muted">
            {record.unsupportedCapabilities.map((cap) => (
              <div key={cap.capability} className="frost rounded-xl p-3">
                <strong>{cap.capability}</strong> ({cap.status}): {cap.impact}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
