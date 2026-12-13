"use client";

import {
  CheckSquare,
  Dna,
  FileCode2,
  Film,
  Globe,
  Layers,
  ScanSearch,
  Square,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  SectionTitle,
  inputClass,
} from "@/components/ui";
import { useI18n } from "@/i18n/client";
import type {
  MultiReferenceStudyRecord,
  ReferenceAnalysisRecord,
} from "@/lib/video-intelligence/schema";
import type {
  ExistingMoonReelVideoOption,
  SavedVideoDnaEntry,
} from "@/lib/video-intelligence/store";
import { apiFetch } from "@/lib/client/api-fetch";

type IngestTab = "upload" | "url" | "videomd" | "moonreel";

export function IntelligenceHubClient({
  initialAnalyses,
  initialStudies,
  initialDna,
  moonreelVideos,
}: {
  initialAnalyses: ReferenceAnalysisRecord[];
  initialStudies: MultiReferenceStudyRecord[];
  initialDna: SavedVideoDnaEntry[];
  moonreelVideos: ExistingMoonReelVideoOption[];
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const isVi = locale === "vi";

  const [tab, setTab] = useState<IngestTab>("upload");
  const [analyses, setAnalyses] = useState<ReferenceAnalysisRecord[]>(initialAnalyses);
  const [studies, setStudies] = useState<MultiReferenceStudyRecord[]>(initialStudies);
  const [dnaList] = useState<SavedVideoDnaEntry[]>(initialDna);

  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackNeeded, setFallbackNeeded] = useState(false);

  const [publicUrl, setPublicUrl] = useState("");
  const [urlTitle, setUrlTitle] = useState("");

  const [mdTitle, setMdTitle] = useState("");
  const [mdText, setMdText] = useState("");

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [studyTitle, setStudyTitle] = useState("");

  async function refreshAll() {
    const res = await apiFetch("/api/intelligence", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setAnalyses(data.analyses ?? []);
      setStudies(data.studies ?? []);
    }
  }

  async function handleLocalUpload() {
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      let lastId: string | null = null;
      for (const file of files) {
        const res = await apiFetch(
          `/api/uploads/reference-video?name=${encodeURIComponent(file.name)}&title=${encodeURIComponent(file.name.replace(/\.[^.]+$/, ""))}`,
          {
            method: "POST",
            headers: { "Content-Type": file.type || "application/octet-stream" },
            body: file,
          },
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Upload failed");
        lastId = data.record?.id ?? null;
      }
      setFiles([]);
      await refreshAll();
      if (files.length === 1 && lastId) {
        router.push(`/${locale}/intelligence/${lastId}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublicUrl() {
    if (!publicUrl.trim()) return;
    setBusy(true);
    setError(null);
    setFallbackNeeded(false);
    try {
      const res = await apiFetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "public_url", url: publicUrl.trim(), title: urlTitle.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.localUploadFallbackRequired) {
          setFallbackNeeded(true);
        }
        throw new Error((isVi ? data.errorVi : data.error) || data.error || "URL ingestion unavailable");
      }
      setPublicUrl("");
      setUrlTitle("");
      await refreshAll();
      if (data.record?.id) {
        router.push(`/${locale}/intelligence/${data.record.id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleVideoMdImport() {
    if (!mdText.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "videomd_import", title: mdTitle.trim(), markdownContent: mdText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "VIDEO.md import failed");
      setMdText("");
      setMdTitle("");
      await refreshAll();
      if (data.record?.id) {
        router.push(`/${locale}/intelligence/${data.record.id}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleMoonReelAnalyze(item: ExistingMoonReelVideoOption) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "moonreel_video",
          videoStorageKey: item.videoStorageKey,
          title: item.title,
          projectId: item.kind === "project" ? item.id : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to queue MoonReel video");
      router.push(`/${locale}/intelligence/${data.record.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRunComparativeStudy() {
    if (selectedIds.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "multi_reference_study",
          referenceIds: selectedIds,
          title: studyTitle.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Comparative study failed");
      setStudyTitle("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <div className="flex flex-col gap-8">
      {/* 1. Reference Input Hub (4 Supported Sources) */}
      <Card className="p-6">
        <div className="mb-5 flex flex-wrap gap-2">
          {(
            [
              ["upload", t.intelligence.tabs.upload, Upload],
              ["url", t.intelligence.tabs.url, Globe],
              ["videomd", t.intelligence.tabs.videomd, FileCode2],
              ["moonreel", t.intelligence.tabs.moonreel, Film],
            ] as const
          ).map(([id, label, Icon]) => (
            <Button
              key={id}
              size="sm"
              variant={tab === id ? "primary" : "secondary"}
              onClick={() => {
                setTab(id);
                setError(null);
                setFallbackNeeded(false);
              }}
            >
              <Icon /> {label}
            </Button>
          ))}
        </div>

        {error && (
          <div className="mb-4 flex flex-col gap-2">
            <ErrorNote>{error}</ErrorNote>
            {fallbackNeeded && (
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setTab("upload");
                    setError(null);
                    setFallbackNeeded(false);
                  }}
                >
                  <Upload /> {t.intelligence.switchToLocalUpload}
                </Button>
              </div>
            )}
          </div>
        )}

        {tab === "upload" && (
          <div className="flex flex-col gap-4">
            <Field label={t.intelligence.uploadDropTitle} hint={t.intelligence.uploadDropHint}>
              <input
                type="file"
                multiple
                accept=".mp4,.mov,.webm,.mkv,.m4v,video/*"
                className={inputClass}
                onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
              />
            </Field>
            {files.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                {files.map((f) => (
                  <Badge key={f.name} tone="gold">
                    {f.name} ({(f.size / (1024 * 1024)).toFixed(1)} MB)
                  </Badge>
                ))}
              </div>
            )}
            <div>
              <Button disabled={busy || files.length === 0} onClick={handleLocalUpload}>
                <Upload /> {busy ? t.intelligence.uploading : t.intelligence.uploadAction}
              </Button>
            </div>
          </div>
        )}

        {tab === "url" && (
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label={t.intelligence.urlLabel} hint={t.intelligence.urlPolicyHint}>
                <input
                  type="url"
                  value={publicUrl}
                  onChange={(e) => setPublicUrl(e.target.value)}
                  placeholder={t.intelligence.urlPlaceholder}
                  className={inputClass}
                />
              </Field>
              <Field label={isVi ? "Tiêu đề tùy chọn" : "Optional Reference Title"}>
                <input
                  type="text"
                  value={urlTitle}
                  onChange={(e) => setUrlTitle(e.target.value)}
                  placeholder={isVi ? "VD: Video mẫu giải thích tài chính" : "e.g. Finance explainer sample"}
                  className={inputClass}
                />
              </Field>
            </div>
            <div>
              <Button disabled={busy || !publicUrl.trim()} onClick={handlePublicUrl}>
                <Globe /> {t.intelligence.urlAction}
              </Button>
            </div>
          </div>
        )}

        {tab === "videomd" && (
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 md:grid-cols-2">
              <Field label={t.intelligence.videomdTitleLabel}>
                <input
                  type="text"
                  value={mdTitle}
                  onChange={(e) => setMdTitle(e.target.value)}
                  placeholder="Reference VIDEO.md"
                  className={inputClass}
                />
              </Field>
              <Field label={isVi ? "Hoặc nạp tệp VIDEO.md từ máy" : "Or load a local VIDEO.md file"}>
                <input
                  type="file"
                  accept=".md,text/markdown,text/plain"
                  className={inputClass}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setMdTitle((prev) => prev || f.name.replace(/\.md$/i, ""));
                    setMdText(await f.text());
                  }}
                />
              </Field>
            </div>
            <Field label={t.intelligence.videomdContentLabel}>
              <textarea
                rows={7}
                value={mdText}
                onChange={(e) => setMdText(e.target.value)}
                placeholder={"---\nvideomd: 1\nname: sample\nshots: 3\n---\n\n```videomd-timeline\n#01 0.0-3.0 | camera static | made~ hand_drawn 82%\n```"}
                className={`${inputClass} font-mono text-xs`}
              />
            </Field>
            <div>
              <Button disabled={busy || !mdText.trim()} onClick={handleVideoMdImport}>
                <FileCode2 /> {t.intelligence.videomdAction}
              </Button>
            </div>
          </div>
        )}

        {tab === "moonreel" && (
          <div className="flex flex-col gap-3">
            {moonreelVideos.length === 0 ? (
              <p className="text-sm text-muted">{t.intelligence.moonreelEmpty}</p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {moonreelVideos.map((mv) => (
                  <div
                    key={`${mv.kind}-${mv.id}`}
                    className="frost flex items-center justify-between gap-3 rounded-2xl p-4"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{mv.title}</p>
                      <p className="text-xs text-muted">
                        {mv.kind.toUpperCase()} · {mv.aspectRatio}
                      </p>
                    </div>
                    <Button size="sm" disabled={busy} onClick={() => handleMoonReelAnalyze(mv)}>
                      <ScanSearch /> {t.intelligence.moonreelAction}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {/* 2. Multiple-Reference Comparative Learning Bar */}
      <Card className="p-6">
        <SectionTitle
          aside={
            <Button
              size="sm"
              disabled={busy || selectedIds.length < 2}
              onClick={handleRunComparativeStudy}
            >
              <Layers /> {t.intelligence.multiAction(selectedIds.length)}
            </Button>
          }
        >
          {t.intelligence.multiTitle}
        </SectionTitle>
        <p className="mb-3 text-xs text-muted">{t.intelligence.multiHint}</p>
        {selectedIds.length >= 2 && (
          <input
            type="text"
            value={studyTitle}
            onChange={(e) => setStudyTitle(e.target.value)}
            placeholder={
              isVi
                ? "Đặt tên nghiên cứu so sánh (VD: Nhóm 3 video Stickman Tài chính)..."
                : "Optional study title (e.g. 3 Stickman Finance References)..."
            }
            className={`${inputClass} max-w-md`}
          />
        )}

        {studies.length > 0 && (
          <div className="mt-5 flex flex-col gap-4">
            <h3 className="text-xs font-semibold tracking-wider text-gold uppercase">
              {t.intelligence.studiesTitle}
            </h3>
            {studies.map((st) => (
              <div key={st.id} className="frost flex flex-col gap-3 rounded-2xl p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">{st.title}</span>
                  <Badge tone="gold">{st.referenceIds.length} refs</Badge>
                </div>
                <div className="grid gap-3 md:grid-cols-3">
                  <div>
                    <p className="mb-1 font-semibold text-success">
                      {isVi ? "Đặc trưng chung (Bất biến)" : "Common Invariants"}
                    </p>
                    <ul className="flex flex-col gap-1 text-muted">
                      {st.commonCharacteristics.slice(0, 5).map((c, idx) => (
                        <li key={idx}>• {c.dimension}: {c.sharedRule}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="mb-1 font-semibold text-info">
                      {isVi ? "Đặc trưng biến thiên & Tiểu phong cách" : "Variable Traits & Preserved Substyles"}
                    </p>
                    <ul className="flex flex-col gap-1 text-muted">
                      {st.preservedSubstyles.map((sub) => (
                        <li key={sub.substyleSlug}>
                          • {isVi ? sub.labelVi : sub.labelEn} ({sub.memberReferenceIds.length})
                        </li>
                      ))}
                      {st.variableCharacteristics.slice(0, 3).map((v, idx) => (
                        <li key={idx}>• {v.dimension}: {v.observedRange}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="mb-1 font-semibold text-danger">
                      {isVi ? "Phát hiện Ngoại lệ (Outliers)" : "Detected Outliers"}
                    </p>
                    {st.outliers.length === 0 ? (
                      <p className="text-muted">{isVi ? "Không có ngoại lệ thống kê." : "No statistical outliers detected."}</p>
                    ) : (
                      <ul className="flex flex-col gap-1 text-muted">
                        {st.outliers.map((o, idx) => (
                          <li key={idx}>
                            • <strong>{o.referenceTitle}</strong> ({o.metric}: {o.observedValue} vs {o.cohortMedianValue})
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* 3. Analyzed Reference Videos List */}
      <div>
        <SectionTitle>{t.intelligence.libraryTitle}</SectionTitle>
        {analyses.length === 0 ? (
          <Empty icon={<ScanSearch />} title={t.intelligence.libraryEmpty} />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {analyses.map((rec) => {
              const checked = selectedIds.includes(rec.id);
              const primaryFam = rec.classification?.visualProductionFamilies[0];
              const mainGenre = rec.classification?.axes.mainGenre.labels[0];
              return (
                <Card key={rec.id} className="flex flex-col justify-between gap-4 p-5">
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={`/${locale}/intelligence/${rec.id}`}
                        className="line-clamp-1 text-base font-semibold hover:text-gold-light"
                      >
                        {rec.title}
                      </Link>
                      {rec.status === "ready" && (
                        <button
                          type="button"
                          onClick={() => toggleSelect(rec.id)}
                          className="text-gold hover:text-gold-light"
                          title={isVi ? "Chọn để so sánh đa tham chiếu" : "Select for multi-reference comparison"}
                        >
                          {checked ? <CheckSquare className="size-4" /> : <Square className="size-4" />}
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Badge
                        tone={
                          rec.status === "ready"
                            ? "success"
                            : rec.status === "failed"
                              ? "danger"
                              : "info"
                        }
                      >
                        {rec.status.toUpperCase()}
                      </Badge>
                      {rec.mediaInfo && (
                        <Badge tone="muted">
                          {rec.mediaInfo.aspectRatio} · {rec.mediaInfo.durationSec.toFixed(1)}s · {rec.shots.length} shots
                        </Badge>
                      )}
                      {rec.savedDnaId && <Badge tone="gold">DNA</Badge>}
                    </div>

                    {primaryFam && (
                      <p className="text-xs text-muted">
                        <strong>{isVi ? "Họ thị giác:" : "Visual:"}</strong>{" "}
                        {isVi ? primaryFam.labelVi : primaryFam.labelEn}{" "}
                        {primaryFam.confidence !== null ? `(${Math.round(primaryFam.confidence * 100)}%)` : ""}
                      </p>
                    )}
                    {mainGenre && (
                      <p className="text-xs text-muted">
                        <strong>{isVi ? "Thể loại:" : "Genre:"}</strong>{" "}
                        {isVi ? mainGenre.labelVi : mainGenre.labelEn} [{mainGenre.epistemicStatus}]
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2">
                    <span className="text-[11px] text-subtle">
                      {rec.processingTimeMs > 0 ? `${(rec.processingTimeMs / 1000).toFixed(1)}s` : ""}
                    </span>
                    <Link
                      href={`/${locale}/intelligence/${rec.id}`}
                      className="text-xs font-semibold text-gold hover:underline"
                    >
                      {isVi ? "Mở Bàn Phân tích →" : "Open Workbench →"}
                    </Link>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Saved Video DNA Library */}
      {dnaList.length > 0 && (
        <div>
          <SectionTitle>{t.intelligence.dnaLibraryTitle}</SectionTitle>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {dnaList.map((dna) => (
              <Card key={dna.id} className="flex flex-col gap-2 p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Dna className="size-4 text-gold" /> {dna.name}
                  </span>
                  <Badge tone={dna.status === "approved" ? "success" : "gold"}>
                    {dna.status.toUpperCase()} v{dna.version}
                  </Badge>
                </div>
                <p className="font-mono text-xs text-muted">{dna.slug}</p>
                <p className="text-xs text-muted">
                  {dna.dnaPayload.cinematography.aspectRatio} ·{" "}
                  {dna.dnaPayload.temporalPacing.cutsPerMinute.toFixed(1)} cuts/min · mean{" "}
                  {dna.dnaPayload.temporalPacing.meanShotSeconds.toFixed(1)}s
                </p>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
