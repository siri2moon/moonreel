"use client";

import { useState } from "react";
import type { Locale } from "@/i18n/config";
import type {
  ComfyModelLicenseEntry,
  ComfyWorkflowTemplate,
  CompiledGenerationPacket,
  GenerationJobRecord,
  GenerationPacketVersionRecord,
  MusePromptGrammarRule,
  VerifiedProviderModelCapabilities,
} from "@/lib/generation/schema";
import { apiFetch } from "@/lib/client/api-fetch";

interface PacketWithHistory {
  packet: CompiledGenerationPacket;
  versionHistory: GenerationPacketVersionRecord[];
}

interface ProvidersWorkbenchProps {
  lang: Locale;
  initialProfiles: VerifiedProviderModelCapabilities[];
  grammars: MusePromptGrammarRule[];
  initialPackets: PacketWithHistory[];
  initialJobs: GenerationJobRecord[];
  initialComfyTemplates: ComfyWorkflowTemplate[];
  comfyModelLicenses: ComfyModelLicenseEntry[];
}

function statusBadgeClass(status: string) {
  if (status === "VERIFIED" || status === "APPROVED" || status === "COMPLETED") {
    return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
  }
  if (status === "DOCUMENTED" || status === "COMPILED" || status === "POLLING") {
    return "bg-sky-500/15 text-sky-300 border-sky-500/30";
  }
  if (status === "UNVERIFIED" || status === "EDITED_DRAFT" || status === "PAUSED_QUOTA") {
    return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
  return "bg-rose-500/15 text-rose-300 border-rose-500/30";
}

export function ProvidersWorkbench({
  lang,
  initialProfiles,
  grammars,
  initialPackets,
  initialJobs,
  initialComfyTemplates,
  comfyModelLicenses,
}: ProvidersWorkbenchProps) {
  const vi = lang === "vi";
  const [activeTab, setActiveTab] = useState<
    "INSPECTOR" | "CAPABILITIES" | "GRAMMARS" | "COMFYUI" | "JOBS"
  >("INSPECTOR");

  const [profiles] = useState(initialProfiles);
  const [packets, setPackets] = useState<PacketWithHistory[]>(initialPackets);
  const [jobs, setJobs] = useState<GenerationJobRecord[]>(initialJobs);
  const [comfyTemplates, setComfyTemplates] = useState(initialComfyTemplates);

  const [selectedProfileId, setSelectedProfileId] = useState("muse2api:muse-spark-v1.5");
  const [shotId, setShotId] = useState("shot_01_compass");
  const [aspectRatio, setAspectRatio] = useState<"9:16" | "16:9" | "1:1">("9:16");
  const [durationSec, setDurationSec] = useState(6);
  const [styleEngine, setStyleEngine] = useState("CINEMATIC_ENGINE");
  const [visualSummary, setVisualSummary] = useState(
    "Minh leans toward the walnut study desk, unlatches the brass compass lid with his right thumb, and glances toward the rain-streaked window",
  );
  const [primaryMotion, setPrimaryMotion] = useState(
    "Minh unlatches the brass compass lid with his right thumb (0-2.5s), needle settles north as lamplight glints off glass (2.5-4.5s), he raises gaze toward rain window and holds still (4.5-6.0s)",
  );
  const [refKeysText, setRefKeysText] = useState(
    "references/char_minh_sheet.png, references/env_study_desk.png",
  );
  const [requiresLastFrameLock, setRequiresLastFrameLock] = useState(true);
  const [requiresDeterministicSeed, setRequiresDeterministicSeed] = useState(false);

  const [selectedPacketId, setSelectedPacketId] = useState<string | null>(
    initialPackets[0]?.packet.packetId ?? null,
  );
  const [editPromptText, setEditPromptText] = useState(
    initialPackets[0]?.packet.normalizedPrompt ?? "",
  );
  const [editNegativesText, setEditNegativesText] = useState(
    initialPackets[0]?.packet.negativeConstraints.compiledNegativeString ?? "",
  );
  const [editReason, setEditReason] = useState("");

  const [comfyEndpoint, setComfyEndpoint] = useState("http://127.0.0.1:8188");
  const [comfyDiscovery, setComfyDiscovery] = useState<Record<string, unknown> | null>(null);
  const [workflowImportJson, setWorkflowImportJson] = useState("");
  const [workflowImportSlug, setWorkflowImportSlug] = useState("comfy-custom-keyframe");

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const selectedPacketEntry =
    packets.find((p) => p.packet.packetId === selectedPacketId) ?? packets[0] ?? null;

  async function refreshState() {
    const res = await apiFetch("/api/generation");
    const data = (await res.json()) as {
      ok?: boolean;
      packets?: PacketWithHistory[];
      jobs?: GenerationJobRecord[];
      comfyTemplates?: ComfyWorkflowTemplate[];
    };
    if (data.ok) {
      if (data.packets) setPackets(data.packets);
      if (data.jobs) setJobs(data.jobs);
      if (data.comfyTemplates) setComfyTemplates(data.comfyTemplates);
    }
  }

  async function handleCompileShot() {
    setBusy(true);
    setFeedback(null);
    try {
      const referenceAssetKeys = refKeysText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await apiFetch("/api/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "compile_shot",
          providerProfileId: selectedProfileId,
          shotId,
          aspectRatio,
          durationSec,
          styleEngine,
          visualSummary,
          primaryMotion,
          referenceAssetKeys,
          requiresLastFrameLock,
          requiresDeterministicSeed,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        videoPacket?: CompiledGenerationPacket;
      };
      if (!data.ok) throw new Error(data.error ?? "Compilation failed");
      await refreshState();
      if (data.videoPacket) {
        setSelectedPacketId(data.videoPacket.packetId);
        setEditPromptText(data.videoPacket.normalizedPrompt);
        setEditNegativesText(data.videoPacket.negativeConstraints.compiledNegativeString);
      }
      setFeedback(
        vi
          ? "Đã biên dịch thành công cặp gói KEYFRAME + VIDEO 19 mục!"
          : "Compiled separate 19-section KEYFRAME + VIDEO packets!",
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePromptEdit() {
    if (!selectedPacketEntry) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "edit_packet",
          packetId: selectedPacketEntry.packet.packetId,
          normalizedPrompt: editPromptText,
          negativeConstraints: editNegativesText,
          editReason: editReason || "Manual studio inspection refinement",
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? "Edit failed");
      await refreshState();
      setFeedback(
        vi
          ? "Đã lưu phiên bản chỉnh sửa Prompt mới (chờ phê duyệt)."
          : "Saved new immutable prompt version prior to approval.",
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleApprovePacket() {
    if (!selectedPacketEntry) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve_packet",
          packetId: selectedPacketEntry.packet.packetId,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? "Approval failed");
      await refreshState();
      setFeedback(
        vi ? "Đã phê duyệt Gói Sinh tạo (APPROVED)!" : "Packet marked APPROVED for production!",
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitIdempotentJob(executeMockNow: boolean) {
    if (!selectedPacketEntry) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "submit_job",
          packetId: selectedPacketEntry.packet.packetId,
          executeImmediately:
            executeMockNow && selectedPacketEntry.packet.providerId === "mock-deterministic",
          explicitUserApprovedProviderSwitch: true,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        deduplicated?: boolean;
        job?: GenerationJobRecord;
      };
      if (!data.ok) throw new Error(data.error ?? "Job submission failed");
      await refreshState();
      setActiveTab("JOBS");
      setFeedback(
        data.deduplicated
          ? vi
            ? `Đã chặn gửi trùng Idempotent (giữ nguyên Job ${data.job?.jobId.slice(0, 8)}).`
            : `Idempotency guard prevented duplicate job (reused ${data.job?.jobId.slice(0, 8)}).`
          : vi
            ? `Đã ghi sổ Job ${data.job?.jobId.slice(0, 8)} (${data.job?.status}).`
            : `Submitted job ${data.job?.jobId.slice(0, 8)} (${data.job?.status}).`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleJobAction(jobId: string, action: "cancel_job" | "regenerate_shot") {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/generation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, jobId }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? "Job action failed");
      await refreshState();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTestComfyConnection() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/generation/comfyui", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_connection", baseUrl: comfyEndpoint }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        discovery?: Record<string, unknown>;
        error?: string;
      };
      if (!data.ok) throw new Error(data.error ?? "Connection test error");
      setComfyDiscovery(data.discovery ?? null);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleImportComfyWorkflow() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/generation/comfyui", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_workflow",
          templateSlug: workflowImportSlug,
          name: workflowImportSlug,
          packetKind: "KEYFRAME",
          workflowJson: workflowImportJson,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!data.ok) throw new Error(data.error ?? "Workflow rejected by allowlist");
      await refreshState();
      setFeedback(
        vi
          ? "Workflow ComfyUI đã vượt qua kiểm định Allowlist và lưu thành công!"
          : "ComfyUI workflow passed node allowlist validation and saved!",
      );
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
            ["INSPECTOR", vi ? "1. Biên dịch & Kiểm định Prompt" : "1. Prompt Compiler & Inspector"],
            ["CAPABILITIES", vi ? "2. Ma trận Năng lực 21 Chiều" : "2. 21-Dim Capability Registry"],
            ["GRAMMARS", vi ? "3. 12 Ngữ pháp Prompt Muse" : "3. 12 Muse Prompt Grammars"],
            ["COMFYUI", vi ? "4. Cầu nối ComfyUI GPU Ngoài" : "4. External ComfyUI Adapter"],
            ["JOBS", vi ? `5. Sổ cái Job Tin cậy (${jobs.length})` : `5. Reliability Job Ledger (${jobs.length})`],
          ] as const
        ).map(([tabKey, label]) => (
          <button
            key={tabKey}
            type="button"
            onClick={() => setActiveTab(tabKey)}
            className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
              activeTab === tabKey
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

      {activeTab === "INSPECTOR" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 lg:col-span-5">
            <h2 className="font-serif text-lg">
              {vi ? "Trình biên dịch Gói Keyframe & Video" : "Shot Packet Compiler (Muse-First)"}
            </h2>

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Nhà cung cấp & Mô hình" : "Provider & Model Profile"}</span>
                <select
                  value={selectedProfileId}
                  onChange={(e) => setSelectedProfileId(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-2 text-xs"
                >
                  {profiles
                    .filter((p) => p.isCallable)
                    .map((p) => (
                      <option key={p.profileId} value={p.profileId}>
                        {p.displayName} {p.isDefault ? "(DEFAULT)" : ""}
                      </option>
                    ))}
                </select>
              </label>

              <div className="grid grid-cols-3 gap-2">
                <label className="block space-y-1">
                  <span className="text-muted">Shot ID</span>
                  <input
                    value={shotId}
                    onChange={(e) => setShotId(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-muted">{vi ? "Tỷ lệ" : "Aspect"}</span>
                  <select
                    value={aspectRatio}
                    onChange={(e) => setAspectRatio(e.target.value as "9:16" | "16:9" | "1:1")}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5"
                  >
                    <option value="9:16">9:16 (720x1280)</option>
                    <option value="16:9">16:9 (1280x720)</option>
                    <option value="1:1">1:1 (1024x1024)</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-muted">{vi ? "Thời lượng (s)" : "Duration (s)"}</span>
                  <input
                    type="number"
                    min={2}
                    max={30}
                    value={durationSec}
                    onChange={(e) => setDurationSec(Number(e.target.value))}
                    className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Động cơ Phong cách" : "Style Engine"}</span>
                <select
                  value={styleEngine}
                  onChange={(e) => setStyleEngine(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-1.5"
                >
                  <option value="CINEMATIC_ENGINE">CINEMATIC_ENGINE</option>
                  <option value="HAND_DRAWN_ENGINE">HAND_DRAWN_ENGINE (#F8F6EF)</option>
                  <option value="STICKMAN_ENGINE">STICKMAN_ENGINE (2D Cel)</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Mô tả Cảnh tĩnh (Keyframe)" : "Static Visual Summary (Keyframe)"}</span>
                <textarea
                  rows={3}
                  value={visualSummary}
                  onChange={(e) => setVisualSummary(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-black/40 p-2.5"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Diễn biến Chuyển động theo Giây (I2V Motion)" : "Timed Motion Sequence (I2V)"}</span>
                <textarea
                  rows={3}
                  value={primaryMotion}
                  onChange={(e) => setPrimaryMotion(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-black/40 p-2.5"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-muted">{vi ? "Tài sản Tham chiếu (phân cách dấu phẩy)" : "Reference Asset Keys (comma-separated)"}</span>
                <input
                  value={refKeysText}
                  onChange={(e) => setRefKeysText(e.target.value)}
                  className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5"
                />
              </label>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={requiresLastFrameLock}
                    onChange={(e) => setRequiresLastFrameLock(e.target.checked)}
                  />
                  <span>{vi ? "Yêu cầu khóa Last-Frame" : "Request Last-Frame Lock"}</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={requiresDeterministicSeed}
                    onChange={(e) => setRequiresDeterministicSeed(e.target.checked)}
                  />
                  <span>{vi ? "Yêu cầu khóa Seed" : "Request Seed Lock"}</span>
                </label>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={handleCompileShot}
                className="bg-gold text-background hover:bg-gold-light w-full rounded-xl px-4 py-2.5 text-xs font-bold transition disabled:opacity-50"
              >
                {vi
                  ? "Biên dịch Gói KEYFRAME & VIDEO (19 Mục)"
                  : "Compile Separate KEYFRAME & VIDEO Packets"}
              </button>
            </div>

            <div className="space-y-2 border-t border-white/10 pt-4">
              <p className="text-muted text-xs font-semibold uppercase">
                {vi ? `Danh sách Gói đã biên dịch (${packets.length})` : `Compiled Packets (${packets.length})`}
              </p>
              <div className="max-h-64 space-y-1.5 overflow-y-auto">
                {packets.map(({ packet }) => (
                  <button
                    key={packet.packetId}
                    type="button"
                    onClick={() => {
                      setSelectedPacketId(packet.packetId);
                      setEditPromptText(packet.normalizedPrompt);
                      setEditNegativesText(packet.negativeConstraints.compiledNegativeString);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                      selectedPacketEntry?.packet.packetId === packet.packetId
                        ? "border-gold/50 bg-gold/10"
                        : "border-white/10 bg-black/20 hover:bg-white/[0.04]"
                    }`}
                  >
                    <div>
                      <span className="font-mono font-semibold">{packet.shotId}</span>
                      <span className="text-muted ml-2">
                        [{packet.packetKind} · v{packet.versionNumber}]
                      </span>
                    </div>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${statusBadgeClass(packet.status)}`}>
                      {packet.status}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 lg:col-span-7">
            {selectedPacketEntry ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div>
                    <h3 className="font-serif text-lg">
                      {selectedPacketEntry.packet.shotId} · {selectedPacketEntry.packet.packetKind}{" "}
                      <span className="text-gold text-xs font-mono">
                        v{selectedPacketEntry.packet.versionNumber}
                      </span>
                    </h3>
                    <p className="text-muted text-xs">
                      Provider: <span className="font-mono">{selectedPacketEntry.packet.providerProfileId}</span> ·{" "}
                      {selectedPacketEntry.packet.format.aspectRatio} (
                      {selectedPacketEntry.packet.format.targetWidth}x
                      {selectedPacketEntry.packet.format.targetHeight}) ·{" "}
                      {selectedPacketEntry.packet.estimatedRequirements.promptCharCount}/
                      {selectedPacketEntry.packet.estimatedRequirements.maxPromptCharBudget} chars · Est.{" "}
                      {selectedPacketEntry.packet.estimatedRequirements.estimatedWallTimeSeconds}s
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleApprovePacket}
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200"
                    >
                      {vi ? "Phê duyệt Prompt" : "Approve Packet"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSubmitIdempotentJob(true)}
                      className="border-gold/50 bg-gold/15 text-gold-light rounded-lg border px-3 py-1.5 text-xs font-semibold"
                    >
                      {vi ? "Gửi Job Idempotent" : "Dispatch Idempotent Job"}
                    </button>
                  </div>
                </div>

                {selectedPacketEntry.packet.capabilityWarnings.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs">
                    <p className="font-semibold text-amber-200">
                      {vi
                        ? "Cảnh báo Giới hạn Năng lực & Giải pháp Tương thích Muse-First"
                        : "Capability Warnings & Muse-First Compatible Techniques"}
                    </p>
                    {selectedPacketEntry.packet.capabilityWarnings.map((w) => (
                      <div key={w.code} className="space-y-1 border-t border-amber-500/20 pt-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-amber-100">{w.requestedFeature}</span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${statusBadgeClass(w.epistemicStatus)}`}>
                            {w.epistemicStatus}
                          </span>
                        </div>
                        <p className="text-amber-100/80">{w.explanation}</p>
                        <p className="text-emerald-300">
                          ✓ {vi ? "Kỹ thuật tương thích đã chọn:" : "Compatible technique:"}{" "}
                          <span className="font-mono">{w.selectedCompatibleTechnique}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1">
                    <p className="text-muted text-[11px] font-semibold uppercase">
                      {vi ? "Raw Prompt (Trước Trừ Tĩnh I2V)" : "Raw Model-Agnostic Prompt"}
                    </p>
                    <pre className="max-h-52 overflow-auto rounded-xl border border-white/10 bg-black/50 p-3 font-mono text-[11px] whitespace-pre-wrap text-slate-300">
                      {selectedPacketEntry.packet.rawPrompt}
                    </pre>
                  </div>
                  <div className="space-y-1">
                    <p className="text-gold text-[11px] font-semibold uppercase">
                      {vi
                        ? "Normalized Prompt (Chỉnh sửa trước khi Duyệt)"
                        : "Normalized Provider Prompt (Editable Before Approval)"}
                    </p>
                    <textarea
                      rows={9}
                      value={editPromptText}
                      onChange={(e) => setEditPromptText(e.target.value)}
                      className="border-gold/30 w-full rounded-xl border bg-black/60 p-3 font-mono text-[11px] text-amber-50"
                    />
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="text-muted">
                      {vi ? "Ràng buộc Phủ định (6 Nhóm)" : "Compiled Negative Constraints (6 Categories)"}
                    </span>
                    <input
                      value={editNegativesText}
                      onChange={(e) => setEditNegativesText(e.target.value)}
                      className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 font-mono text-[11px]"
                    />
                  </label>
                  <div className="flex items-end gap-2">
                    <input
                      placeholder={vi ? "Lý do chỉnh sửa..." : "Edit note..."}
                      value={editReason}
                      onChange={(e) => setEditReason(e.target.value)}
                      className="flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleSavePromptEdit}
                      className="rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/15"
                    >
                      {vi ? "Lưu Bản sửa" : "Save Edit"}
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 rounded-xl border border-white/10 bg-black/30 p-3.5 text-xs md:grid-cols-3">
                  <div>
                    <p className="text-muted font-semibold">{vi ? "Tài sản Tham chiếu" : "Reference Strategy"}</p>
                    <p className="font-mono text-[11px] text-sky-300">
                      {selectedPacketEntry.packet.referenceAssets.strategy}
                    </p>
                    <p className="text-muted mt-1 truncate font-mono text-[10px]">
                      {selectedPacketEntry.packet.referenceAssets.attachedKeys.join(", ") || "none"}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted font-semibold">{vi ? "Chế độ Chuyển động & Âm thanh" : "Motion & Dialogue Policy"}</p>
                    <p className="font-mono text-[11px] text-emerald-300">
                      {selectedPacketEntry.packet.motion.mode}
                    </p>
                    <p className="text-muted mt-1 font-mono text-[10px]">
                      {selectedPacketEntry.packet.dialogueOrSilencePolicy.policy}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted font-semibold">
                      {vi
                        ? `Lịch sử Phiên bản (${selectedPacketEntry.versionHistory.length})`
                        : `Version History (${selectedPacketEntry.versionHistory.length})`}
                    </p>
                    {selectedPacketEntry.versionHistory.slice(-3).map((vh) => (
                      <p key={vh.versionNumber} className="text-muted truncate text-[10px]">
                        v{vh.versionNumber} · {vh.editedBy}: {vh.editReason}
                      </p>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <p className="text-muted py-12 text-center text-sm">
                {vi
                  ? "Nhấn Biên dịch ở cột trái để tạo cặp gói KEYFRAME & VIDEO đầu tiên."
                  : "Compile a shot on the left to inspect its 19-section KEYFRAME & VIDEO packets."}
              </p>
            )}
          </div>
        </div>
      )}

      {activeTab === "CAPABILITIES" && (
        <div className="grid gap-4 md:grid-cols-2">
          {profiles.map((p) => (
            <div key={p.profileId} className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-serif text-base">{p.displayName}</h3>
                  <p className="text-muted font-mono text-[11px]">{p.profileId}</p>
                </div>
                <span
                  className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                    p.isDefault
                      ? "border-gold/50 bg-gold/15 text-gold-light"
                      : p.isCallable
                        ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                        : "border-rose-500/30 bg-rose-500/15 text-rose-300"
                  }`}
                >
                  {p.isDefault ? "DEFAULT (MUSE-FIRST)" : p.isCallable ? "CALLABLE" : "DOC / BLOCKED"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {[
                  ["T2I / I2I", `${p.textToImage.status} / ${p.imageToImage.status}`],
                  ["T2V / I2V", `${p.textToVideo.status} / ${p.imageToVideo.status}`],
                  ["First-Frame", `${p.firstFrameSupport.supported ? "YES" : "NO"} (${p.firstFrameSupport.status})`],
                  ["Last-Frame", `${p.lastFrameSupport.supported ? "YES" : "NO"} (${p.lastFrameSupport.status})`],
                  ["Max Ref Images", `${p.multipleReferenceImages.maxCount} (${p.multipleReferenceImages.status})`],
                  ["Max Clip Duration", `${p.maxClipDuration.maxSeconds}s (${p.maxClipDuration.status})`],
                  ["Seeds", `${p.seeds.supported ? "YES" : "NO"} (${p.seeds.status})`],
                  [
                    "Negatives",
                    p.negativePrompts.nativeFieldSupported ? "Native Field" : "Inline Avoid:",
                  ],
                  ["Native Dialogue", `${p.nativeDialogue.supported ? "YES" : "NO"} (${p.nativeDialogue.status})`],
                  ["Hard Cancel", `${p.cancellation.hardServerCancelSupported ? "YES" : "Queue/Abort"}`],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between rounded bg-black/30 px-2.5 py-1">
                    <span className="text-muted">{k}</span>
                    <span className="font-mono">{v}</span>
                  </div>
                ))}
              </div>
              <p className="text-muted text-[11px]">{p.rateAndQuotaLimitations.notes}</p>
            </div>
          ))}
        </div>
      )}

      {activeTab === "GRAMMARS" && (
        <div className="grid gap-4 md:grid-cols-2">
          {grammars.map((g) => (
            <div key={g.grammarId} className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-gold font-mono text-[11px] font-semibold">{g.grammarId}</span>
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
                  {g.provenance.classification} · 0 Verbatim Creator Prompts
                </span>
              </div>
              <h3 className="font-serif text-base">{vi ? g.titleVi : g.titleEn}</h3>
              <pre className="overflow-x-auto rounded-lg border border-white/10 bg-black/40 p-2.5 font-mono text-[11px] whitespace-pre-wrap text-amber-100">
                {g.structuralSyntaxTemplate}
              </pre>
              <ul className="text-muted list-disc space-y-1 pl-4">
                {g.invariantRules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <p className="text-[11px] text-sky-300">muse2api: {g.muse2ApiCompatibilityNote}</p>
            </div>
          ))}
        </div>
      )}

      {activeTab === "COMFYUI" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
            <h2 className="font-serif text-lg">
              {vi
                ? "Kiểm tra Kết nối & Khám phá Tài nguyên GPU ComfyUI Ngoài"
                : "External ComfyUI Service Connection & GPU Resource Discovery"}
            </h2>
            <p className="text-muted">
              {vi
                ? "Tích hợp qua biên HTTP REST độc lập (không trộn mã GPL-3.0 vào Next.js, không tự cài custom node)."
                : "Isolated external HTTP boundary (zero GPL-3.0 code merged in-process; zero automatic custom-node installation)."}
            </p>
            <div className="flex gap-2">
              <input
                value={comfyEndpoint}
                onChange={(e) => setComfyEndpoint(e.target.value)}
                className="flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-2 font-mono"
              />
              <button
                type="button"
                disabled={busy}
                onClick={handleTestComfyConnection}
                className="bg-gold text-background rounded-lg px-4 py-2 font-bold"
              >
                {vi ? "Kiểm tra Kết nối" : "Test Connection"}
              </button>
            </div>
            {comfyDiscovery && (
              <pre className="max-h-56 overflow-auto rounded-xl border border-white/10 bg-black/50 p-3 font-mono text-[11px]">
                {JSON.stringify(comfyDiscovery, null, 2)}
              </pre>
            )}

            <div className="space-y-2 border-t border-white/10 pt-4">
              <p className="font-semibold">
                {vi ? "Nhập Workflow JSON (Kiểm định Allowlist Node)" : "Import Workflow JSON (Node Allowlist Enforced)"}
              </p>
              <input
                value={workflowImportSlug}
                onChange={(e) => setWorkflowImportSlug(e.target.value)}
                placeholder="workflow-slug"
                className="w-full rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 font-mono"
              />
              <textarea
                rows={5}
                value={workflowImportJson}
                onChange={(e) => setWorkflowImportJson(e.target.value)}
                placeholder='{"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sd_xl_base_1.0.safetensors"}}}'
                className="w-full rounded-lg border border-white/15 bg-black/40 p-2.5 font-mono text-[11px]"
              />
              <button
                type="button"
                disabled={busy || !workflowImportJson.trim()}
                onClick={handleImportComfyWorkflow}
                className="rounded-lg border border-white/20 bg-white/10 px-4 py-2 font-semibold disabled:opacity-40"
              >
                {vi ? "Kiểm định Allowlist & Lưu Workflow" : "Validate Allowlist & Import Workflow"}
              </button>
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
            <h2 className="font-serif text-lg">
              {vi
                ? "Khuôn mẫu Workflow Đã Kiểm định & Sổ Giấy phép Trọng số Mô hình"
                : "Validated Workflow Templates & Separate Model License Registry"}
            </h2>
            <div className="space-y-2">
              {comfyTemplates.map((tpl) => (
                <div key={tpl.templateSlug} className="rounded-xl border border-white/10 bg-black/30 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{tpl.name}</span>
                    <span className="text-gold font-mono text-[10px]">{tpl.packetKind}</span>
                  </div>
                  <p className="text-muted mt-1">{tpl.description}</p>
                  <p className="mt-1 font-mono text-[10px] text-emerald-300">
                    Nodes: {tpl.requiredNodes.join(", ")}
                  </p>
                </div>
              ))}
            </div>

            <div className="space-y-2 border-t border-white/10 pt-3">
              <p className="font-semibold">
                {vi ? "Giấy phép Trọng số Mô hình (Tách biệt khỏi GPL-3.0)" : "Model Weights Licenses (Documented Separately)"}
              </p>
              {comfyModelLicenses.map((lic) => (
                <div key={lic.modelFilenamePattern} className="rounded-lg border border-white/10 bg-black/25 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{lic.family}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] ${
                        lic.commercialUseAllowed
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                      }`}
                    >
                      {lic.spdxOrLicenseName}
                    </span>
                  </div>
                  <p className="text-muted mt-0.5 text-[11px]">{lic.notes}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === "JOBS" && (
        <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-xs">
          <h2 className="font-serif text-lg">
            {vi
              ? "Sổ cái Job Sinh tạo (Idempotency · Checkpoint Task ID · Bảo vệ Quota)"
              : "Idempotent & Checkpointed Generation Job Ledger"}
          </h2>
          {jobs.length === 0 ? (
            <p className="text-muted py-8 text-center">
              {vi ? "Chưa có Job nào được gửi." : "No generation jobs submitted yet."}
            </p>
          ) : (
            <div className="space-y-2">
              {jobs.map((job) => (
                <div
                  key={job.jobId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 p-3.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold">{job.shotId}</span>
                      <span className="text-muted font-mono">
                        [{job.packetKind} · regen#{job.regenerationSeq}]
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] ${statusBadgeClass(job.status)}`}>
                        {job.status}
                      </span>
                    </div>
                    <p className="text-muted font-mono text-[10px]">
                      Provider: {job.providerId} · TaskID: {job.providerTaskId ?? "pending"} · Checkpoint:{" "}
                      {job.checkpointStage} · Idempotency: {job.idempotencyKey.slice(0, 14)}...
                    </p>
                    {job.outputArtifactKey && (
                      <p className="font-mono text-[10px] text-emerald-300">
                        Artifact: {job.outputArtifactKey} ({job.artifactValidation?.width}x
                        {job.artifactValidation?.height})
                      </p>
                    )}
                    {job.lastErrorMessage && (
                      <p className="text-[11px] text-amber-300">
                        [{job.lastErrorCategory}] {job.lastErrorMessage}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {job.status !== "COMPLETED" && job.status !== "CANCELLED" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleJobAction(job.jobId, "cancel_job")}
                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-200"
                      >
                        {vi ? "Hủy An toàn" : "Safe Cancel"}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleJobAction(job.jobId, "regenerate_shot")}
                      className="rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-[11px]"
                    >
                      {vi ? "Sinh lại Cảnh (Regen)" : "Regenerate Shot"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
