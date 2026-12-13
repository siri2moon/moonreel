"use client";

import { Clapperboard, Lock, Layers, Plus, Sparkles, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useI18n } from "@/i18n/client";
import {
  DIRECTOR_PRODUCTION_MODES,
  DIRECTOR_STYLE_ENGINES,
  type DirectorProductionMode,
  type DirectorProductionSession,
  type DirectorStyleEngine,
  type StickmanStylePreset,
  type UniversalConsistencyAsset,
} from "@/lib/director/schema";
import { apiFetch } from "@/lib/client/api-fetch";

interface DirectorHubProps {
  initialSessions: DirectorProductionSession[];
  initialStickmanStyles: StickmanStylePreset[];
  initialAssets: UniversalConsistencyAsset[];
  genres: Array<{ slug: string; labelEn: string; labelVi: string }>;
  dnaTemplates: Array<{ id: string; name: string; genreSlug: string; lifecycleStatus: string }>;
}

const MODE_DESCRIPTIONS: Record<DirectorProductionMode, { vi: string; en: string }> = {
  FAST_MODE: {
    vi: "Tối giản điểm dừng duyệt cho video ngắn tốc độ cao.",
    en: "Minimal checkpoints for rapid short-form videos.",
  },
  STANDARD_MODE: {
    vi: "Duyệt Tài sản nhất quán & Storyboard trước khi xuất bản.",
    en: "Storyboard and asset consistency checkpoints before render.",
  },
  CINEMATIC_MODE: {
    vi: "Đầy đủ 4 Bộ Kinh thánh Phim, GEO 180°, Scale Law & Match-Cut.",
    en: "Full 4-Bible film pipeline, GEO 180° lock, Scale Law & Match-Cuts.",
  },
  REFERENCE_MODE: {
    vi: "Tuân thủ nghiêm ngặt 16 lớp Video DNA đã duyệt + Anti-Clone.",
    en: "Strict adherence to approved 16-layer Video DNA + Anti-Clone.",
  },
  SCRIPT_LOCK_MODE: {
    vi: "Khóa bất biến SHA-256 lời thoại gốc; chia thời lượng theo timestamp âm thanh.",
    en: "Cryptographic SHA-256 lock on source script; durations driven by audio cues.",
  },
};

export function DirectorHubClient({
  initialSessions,
  initialStickmanStyles,
  initialAssets,
  genres,
  dnaTemplates,
}: DirectorHubProps) {
  const { locale } = useI18n();
  const isVi = locale === "vi";
  const router = useRouter();

  const [sessions] = useState(initialSessions);
  const [stickmanStyles, setStickmanStyles] = useState(initialStickmanStyles);
  const [assets, setAssets] = useState(initialAssets);

  const [title, setTitle] = useState("");
  const [briefOrScript, setBriefOrScript] = useState("");
  const [genreSlug, setGenreSlug] = useState(genres[0]?.slug ?? "education");
  const [dnaTemplateId, setDnaTemplateId] = useState("");
  const [productionMode, setProductionMode] = useState<DirectorProductionMode>("STANDARD_MODE");
  const [styleEngine, setStyleEngine] = useState<DirectorStyleEngine>("STICKMAN_ENGINE");
  const [selectedStickmanId, setSelectedStickmanId] = useState(
    initialStickmanStyles.find((s) => s.styleId === "B1")?.styleId ?? "B1",
  );
  const [aspectRatio, setAspectRatio] = useState<"9:16" | "16:9">("9:16");
  const [language, setLanguage] = useState(isVi ? "vi" : "en");
  const [lockScript, setLockScript] = useState(false);
  const [audioCuesRaw, setAudioCuesRaw] = useState("");

  const [hybridPrimary, setHybridPrimary] = useState("A2A");
  const [hybridSecondary, setHybridSecondary] = useState("A6");
  const [hybridRatio, setHybridRatio] = useState(0.6);

  const [newAssetType, setNewAssetType] = useState<"CHARACTER" | "ENVIRONMENT" | "PROP">("CHARACTER");
  const [newAssetName, setNewAssetName] = useState("");
  const [newAssetDesc, setNewAssetDesc] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleCreateSession(e: React.FormEvent) {
    e.preventDefault();
    if (!briefOrScript.trim()) return;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const parsedCues = audioCuesRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, idx) => {
          // Format: `0.0-4.5: Lời thoại câu 1`
          const m = line.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*:\s*(.+)$/);
          if (!m) return null;
          return {
            cueIndex: idx,
            startSec: Number(m[1]),
            endSec: Number(m[2]),
            text: m[3].trim(),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const res = await apiFetch("/api/director", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_session",
          title: title.trim() || undefined,
          creativeBriefOrScript: briefOrScript,
          genreSlug,
          dnaTemplateId: dnaTemplateId || null,
          productionMode,
          styleEngine,
          selectedStickmanStyleId: styleEngine === "STICKMAN_ENGINE" ? selectedStickmanId : null,
          aspectRatio,
          language,
          lockScript: lockScript || productionMode === "SCRIPT_LOCK_MODE",
          audioCueTimestamps: parsedCues.length > 0 ? parsedCues : undefined,
        }),
      });
      const data = (await res.json()) as { session?: DirectorProductionSession; error?: string };
      if (!res.ok || !data.session) {
        throw new Error(data.error ?? "Failed to launch Director session");
      }
      router.push(`/director/${data.session.id}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateHybridStyle() {
    setErrorMsg(null);
    const res = await apiFetch("/api/director", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save_stickman_style",
        hybridPrimaryId: hybridPrimary,
        hybridSecondaryId: hybridSecondary,
        blendRatio: hybridRatio,
      }),
    });
    const data = (await res.json()) as { style?: StickmanStylePreset; error?: string };
    if (res.ok && data.style) {
      setStickmanStyles((prev) => [data.style!, ...prev]);
      setSelectedStickmanId(data.style.styleId);
    } else {
      setErrorMsg(data.error ?? "Failed to compose hybrid style");
    }
  }

  async function handleQuickRegisterAsset(e: React.FormEvent) {
    e.preventDefault();
    if (!newAssetName.trim() || !newAssetDesc.trim()) return;
    const res = await apiFetch("/api/director", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "register_asset",
        assetType: newAssetType,
        name: newAssetName,
        canonicalDescription: newAssetDesc,
        lockedAspectRatio: aspectRatio,
        generateReferenceSheets: true,
      }),
    });
    const data = (await res.json()) as { asset?: UniversalConsistencyAsset; error?: string };
    if (res.ok && data.asset) {
      setAssets((prev) => [data.asset!, ...prev.filter((a) => a.id !== data.asset!.id)]);
      setNewAssetName("");
      setNewAssetDesc("");
    }
  }

  const activeStickman = stickmanStyles.find((s) => s.styleId === selectedStickmanId);

  return (
    <div className="space-y-8">
      {errorMsg && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left 2 Columns: 12-Stage Universal Director Launchpad */}
        <form
          onSubmit={handleCreateSession}
          className="border-border bg-surface/60 space-y-6 rounded-2xl border p-6 lg:col-span-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Clapperboard className="text-gold h-5 w-5" />
              {isVi
                ? "Khởi tạo Luồng Đạo diễn Phổ quát 12 Bước"
                : "Launch 12-Stage Universal Director Workflow"}
            </h2>
            <span className="border-gold/30 bg-gold/10 text-gold-light rounded-full border px-3 py-1 text-xs font-medium">
              {isVi ? "1 câu ý tưởng → Kịch bản hoàn chỉnh" : "1-Sentence Brief → Full Locked Script"}
            </span>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="text-muted mb-1.5 block text-xs font-medium">
                {isVi ? "Tên dự án phim" : "Film Project Title"}
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isVi ? "VD: Ngọn Đèn Cuối Cùng Trên Đèo Gió" : "e.g. The Last Lantern"}
                className="border-border bg-background w-full rounded-xl border px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="text-muted mb-1.5 block text-xs font-medium">
                {isVi ? "Thể loại (Genre Selector)" : "Genre Selector"}
              </label>
              <select
                value={genreSlug}
                onChange={(e) => setGenreSlug(e.target.value)}
                className="border-border bg-background w-full rounded-xl border px-3.5 py-2 text-sm"
              >
                {genres.map((g) => (
                  <option key={g.slug} value={g.slug}>
                    {isVi ? g.labelVi : g.labelEn} ({g.slug})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="text-muted mb-1.5 block text-xs font-medium">
                {isVi ? "Khuôn mẫu Video DNA" : "Approved Video DNA Selector"}
              </label>
              <select
                value={dnaTemplateId}
                onChange={(e) => setDnaTemplateId(e.target.value)}
                className="border-border bg-background w-full rounded-xl border px-3.5 py-2 text-sm"
              >
                <option value="">{isVi ? "— Tự động theo Thể loại —" : "— Auto from Genre —"}</option>
                {dnaTemplates.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} [{d.lifecycleStatus}]
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-muted mb-1.5 block text-xs font-medium">
                {isVi ? "Tỷ lệ khung hình khóa cứng" : "Strict Aspect-Ratio Lock"}
              </label>
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value === "16:9" ? "16:9" : "9:16")}
                className="border-border bg-background w-full rounded-xl border px-3.5 py-2 text-sm"
              >
                <option value="9:16">9:16 Portrait (Shorts / Reels / TikTok)</option>
                <option value="16:9">16:9 Widescreen (YouTube / Cinema)</option>
              </select>
            </div>

            <div>
              <label className="text-muted mb-1.5 block text-xs font-medium">
                {isVi ? "Ngôn ngữ lời thoại & từ khóa" : "Narration & Keyword Language"}
              </label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="border-border bg-background w-full rounded-xl border px-3.5 py-2 text-sm"
              >
                <option value="vi">Tiếng Việt (vi)</option>
                <option value="en">English (en)</option>
                <option value="zh">中文 (zh)</option>
                <option value="ja">日本語 (ja)</option>
                <option value="es">Español (es)</option>
              </select>
            </div>
          </div>

          {/* 5 Production Modes */}
          <div>
            <label className="text-muted mb-2 block text-xs font-medium">
              {isVi ? "Chế độ Sản xuất (5 Production Modes)" : "Production Mode (5 Modes)"}
            </label>
            <div className="grid gap-2.5 sm:grid-cols-5">
              {DIRECTOR_PRODUCTION_MODES.map((m) => (
                <button
                  type="button"
                  key={m}
                  onClick={() => {
                    setProductionMode(m);
                    if (m === "SCRIPT_LOCK_MODE") setLockScript(true);
                    if (m === "CINEMATIC_MODE") setStyleEngine("CINEMATIC_FILM_ENGINE");
                  }}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    productionMode === m
                      ? "border-gold bg-gold/15 text-foreground"
                      : "border-border bg-background/60 text-muted hover:text-foreground"
                  }`}
                >
                  <div className="text-xs font-bold">{m.replace("_MODE", "")}</div>
                  <div className="mt-1 text-[11px] leading-snug opacity-85">
                    {isVi ? MODE_DESCRIPTIONS[m].vi : MODE_DESCRIPTIONS[m].en}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* 4 Specialized Style Engines */}
          <div>
            <label className="text-muted mb-2 block text-xs font-medium">
              {isVi ? "Động cơ Đạo diễn Chuyên biệt" : "Specialized Directing Engine"}
            </label>
            <div className="grid gap-2 sm:grid-cols-4">
              {DIRECTOR_STYLE_ENGINES.map((eng) => (
                <button
                  type="button"
                  key={eng}
                  onClick={() => setStyleEngine(eng)}
                  className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                    styleEngine === eng
                      ? "border-gold bg-gold/15 text-gold-light"
                      : "border-border bg-background/50 text-muted hover:text-foreground"
                  }`}
                >
                  {eng.replace(/_/g, " ")}
                </button>
              ))}
            </div>
          </div>

          {/* Dynamic Stickman Style Picker + Hybrid Composer */}
          {styleEngine === "STICKMAN_ENGINE" && (
            <div className="border-border bg-background/50 space-y-3 rounded-xl border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  {isVi
                    ? `Danh mục Stickman Style Engine (${stickmanStyles.length} phong cách riêng biệt)`
                    : `Stickman Style Catalogue (${stickmanStyles.length} distinct presets)`}
                </span>
                <select
                  value={selectedStickmanId}
                  onChange={(e) => setSelectedStickmanId(e.target.value)}
                  className="border-border bg-surface rounded-lg border px-2.5 py-1.5 text-xs"
                >
                  {stickmanStyles.map((s) => (
                    <option key={`${s.slug}-v${s.version}`} value={s.styleId}>
                      {isVi ? s.nameVi : s.nameEn} [v{s.version} · {s.engineGroup}]
                    </option>
                  ))}
                </select>
              </div>

              {activeStickman && (
                <div className="border-border/60 bg-surface/60 grid gap-2 rounded-lg border p-3 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-gold font-semibold">Geometry:</span>{" "}
                    {activeStickman.characterGeometry}
                  </div>
                  <div>
                    <span className="text-gold font-semibold">Environment:</span>{" "}
                    {activeStickman.environmentTreatment}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-gold font-semibold">Palette:</span>
                    <span
                      className="inline-block h-4 w-4 rounded border border-white/20"
                      style={{ backgroundColor: activeStickman.colorScheme.backgroundHex }}
                      title={activeStickman.colorScheme.backgroundHex}
                    />
                    <span
                      className="inline-block h-4 w-4 rounded border border-white/20"
                      style={{ backgroundColor: activeStickman.colorScheme.primaryInkHex }}
                      title={activeStickman.colorScheme.primaryInkHex}
                    />
                    <span className="truncate opacity-80">{activeStickman.colorScheme.summary}</span>
                  </div>
                  <div>
                    <span className="text-gold font-semibold">Motion rules:</span>{" "}
                    {activeStickman.animationBehavior}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                <span className="text-muted font-medium">
                  {isVi ? "Pha trộn Hybrid không phá hủy:" : "Compose Hybrid Style:"}
                </span>
                <select
                  value={hybridPrimary}
                  onChange={(e) => setHybridPrimary(e.target.value)}
                  className="border-border bg-surface rounded border px-2 py-1"
                >
                  {stickmanStyles.map((s) => (
                    <option key={`hp-${s.slug}-${s.version}`} value={s.styleId}>
                      {s.styleId}
                    </option>
                  ))}
                </select>
                <span>+</span>
                <select
                  value={hybridSecondary}
                  onChange={(e) => setHybridSecondary(e.target.value)}
                  className="border-border bg-surface rounded border px-2 py-1"
                >
                  {stickmanStyles.map((s) => (
                    <option key={`hs-${s.slug}-${s.version}`} value={s.styleId}>
                      {s.styleId}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="0.1"
                  min="0.2"
                  max="0.8"
                  value={hybridRatio}
                  onChange={(e) => setHybridRatio(Number(e.target.value))}
                  className="border-border bg-surface w-16 rounded border px-2 py-1"
                />
                <button
                  type="button"
                  onClick={handleCreateHybridStyle}
                  className="border-gold/40 bg-gold/15 text-gold-light rounded-lg border px-2.5 py-1 font-medium"
                >
                  {isVi ? "Tạo Preset Lai" : "Save Hybrid"}
                </button>
              </div>
            </div>
          )}

          {/* Creative Brief / Script Editor + Script Lock */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-muted text-xs font-medium">
                {isVi
                  ? "Ý tưởng 1 câu, Đề cương hoặc Kịch bản hoàn chỉnh (Script Editor)"
                  : "1-Sentence Brief, Outline, or Complete Script"}
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  checked={lockScript || productionMode === "SCRIPT_LOCK_MODE"}
                  onChange={(e) => setLockScript(e.target.checked)}
                />
                <Lock className="text-gold h-3.5 w-3.5" />
                <span>
                  {isVi
                    ? "Khóa cứng kịch bản (Cấm tự ý viết lại)"
                    : "Lock Script (Never rewrite without auth)"}
                </span>
              </label>
            </div>
            <textarea
              required
              rows={5}
              value={briefOrScript}
              onChange={(e) => setBriefOrScript(e.target.value)}
              placeholder={
                isVi
                  ? "Nhập 1 câu ý tưởng (VD: Tại sao lãi kép bùng nổ ở năm thứ 10?) hoặc toàn bộ lời thoại hoàn chỉnh..."
                  : "Enter a one-sentence concept or a complete voiceover/dialogue script..."
              }
              className="border-border bg-background w-full rounded-xl border p-3.5 text-sm"
            />
          </div>

          {(lockScript || productionMode === "SCRIPT_LOCK_MODE") && (
            <div>
              <label className="text-muted mb-1 block text-xs font-medium">
                {isVi
                  ? "Timestamp Âm thanh cho Kịch bản Khóa (tùy chọn, mỗi dòng `start-end: lời thoại`)"
                  : "Audio Timestamps for Locked Narration (optional, `start-end: line` per row)"}
              </label>
              <textarea
                rows={3}
                value={audioCuesRaw}
                onChange={(e) => setAudioCuesRaw(e.target.value)}
                placeholder={"0.0-4.2: Câu mở đầu gây tò mò.\n4.2-9.5: Cơ chế cốt lõi chuyển biến."}
                className="border-border bg-background w-full rounded-xl border p-2.5 font-mono text-xs"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="bg-gold text-background hover:bg-gold-light flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {submitting
              ? isVi
                ? "Đang chạy 12 chặng Đạo diễn & Dòng thời gian 5 tầng..."
                : "Executing 12-Stage Director Pipeline..."
              : isVi
                ? "Phân tích, Lập Storyboard & Mở Bàn Đạo Diễn"
                : "Execute 12-Stage Plan & Open Director Workbench"}
          </button>
        </form>

        {/* Right Column: Universal Consistency Asset Registry & Recent Sessions */}
        <div className="space-y-6">
          <div className="border-border bg-surface/60 space-y-4 rounded-2xl border p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Users className="text-gold h-4 w-4" />
              {isVi
                ? `Sổ đăng ký Tài sản Nhất quán (${assets.length})`
                : `Universal Asset Registry (${assets.length})`}
            </h3>
            <form onSubmit={handleQuickRegisterAsset} className="space-y-2.5 text-xs">
              <div className="flex gap-2">
                <select
                  value={newAssetType}
                  onChange={(e) =>
                    setNewAssetType(
                      e.target.value as "CHARACTER" | "ENVIRONMENT" | "PROP",
                    )
                  }
                  className="border-border bg-background rounded-lg border px-2 py-1.5"
                >
                  <option value="CHARACTER">CHARACTER (@char_*)</option>
                  <option value="ENVIRONMENT">ENVIRONMENT (@env_*)</option>
                  <option value="PROP">PROP (@prop_*)</option>
                </select>
                <input
                  value={newAssetName}
                  onChange={(e) => setNewAssetName(e.target.value)}
                  placeholder={isVi ? "Tên thực thể..." : "Asset name..."}
                  className="border-border bg-background flex-1 rounded-lg border px-2.5 py-1.5"
                />
              </div>
              <textarea
                rows={2}
                value={newAssetDesc}
                onChange={(e) => setNewAssetDesc(e.target.value)}
                placeholder={
                  isVi
                    ? "Mô tả chuẩn cố định (tiêm nguyên văn vào mỗi shot)..."
                    : "Canonical frozen visual descriptor..."
                }
                className="border-border bg-background w-full rounded-lg border p-2"
              />
              <button
                type="submit"
                className="border-gold/40 bg-gold/10 text-gold-light flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 font-semibold"
              >
                <Plus className="h-3.5 w-3.5" />
                {isVi ? "Khóa Thực thể & Tạo Sheet Tỷ lệ Chuẩn" : "Register Canonical Asset"}
              </button>
            </form>

            <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
              {assets.slice(0, 8).map((a) => (
                <div key={a.id} className="border-border/60 bg-background/50 rounded-lg border p-2.5 text-xs">
                  <div className="flex items-center justify-between font-mono font-semibold">
                    <span className="text-gold-light">{a.canonicalTag}</span>
                    <span className="text-muted text-[10px]">
                      {a.assetType} · v{a.versionNumber}
                    </span>
                  </div>
                  <p className="text-muted mt-1 line-clamp-2 text-[11px]">{a.canonicalDescription}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="border-border bg-surface/60 space-y-3 rounded-2xl border p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Layers className="text-gold h-4 w-4" />
              {isVi ? "Phiên Đạo diễn Gần đây" : "Recent Director Sessions"}
            </h3>
            {sessions.length === 0 ? (
              <p className="text-muted text-xs">
                {isVi ? "Chưa có phiên đạo diễn nào." : "No director sessions created yet."}
              </p>
            ) : (
              <div className="space-y-2">
                {sessions.slice(0, 6).map((s) => (
                  <Link
                    key={s.id}
                    href={`/director/${s.id}`}
                    className="border-border/70 bg-background/60 hover:border-gold/50 block rounded-xl border p-3 transition"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold">{s.title}</span>
                      {s.isScriptLocked && <Lock className="text-gold h-3.5 w-3.5 shrink-0" />}
                    </div>
                    <div className="text-muted mt-1 flex flex-wrap gap-2 text-[11px]">
                      <span>{s.productionMode.replace("_MODE", "")}</span>
                      <span>·</span>
                      <span>{s.timeline.shots.length} shots</span>
                      <span>·</span>
                      <span>{s.timeline.totalDurationSec.toFixed(1)}s</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
