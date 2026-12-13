/**
 * AUDITED DECLARATIVE & OS-ISOLATED CODE PRODUCTION ENGINE
 *
 * 
 *   "Node.js vm alone is not a sufficient security boundary for untrusted generated code.
 *    Use an appropriately isolated execution environment or disable custom-code execution
 *    until safe isolation is available."
 *
 * Security Architecture:
 *   1. ZERO `node:vm`: `node:vm` has been completely removed from this module.
 *   2. HARD-DISABLED BY DEFAULT: Arbitrary `customRenderExpressionJs` execution is DISABLED by
 *      default (`MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION !== "true"`), throwing
 *      `CustomCodeExecutionDisabledError` (audited in `director_code_renders`).
 *      Standard code-rendered shots (`svg_procedural`, `html_canvas_2d`, `motion_graphics_kinetic`,
 *      `remotion_composition`) execute through the pure zero-eval declarative vector renderer
 *      `renderDeclarativeSvgAt()` with `escapeXml()`.
 *   3. OS KERNEL NAMESPACE (`bwrap --unshare-all`) + NODE 22 PERMISSION MODEL ISOLATION:
 *      Even when an owner explicitly opts in (`MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION === "true"`),
 *      custom expressions NEVER run on the host OS or inside `node:vm` alone — we verify and
 *      require Linux Bubblewrap (`bwrap --unshare-all --die-with-parent`, isolating network,
 *      PID, IPC, UTS, and mount namespaces with read-only system libs, zero access to host
 *      workspace or `STORAGE_DIR`, and ephemeral `--tmpfs /tmp`) combined with Node.js 22 native
 *      permission lockdown (`--permission --disable-proto=delete --disallow-code-generation-from-strings
 *      --no-addons --max-old-space-size=128`, where `fs.read`, `fs.write`, `child_process`, and
 *      `worker_threads` are kernel/runtime denied). If `bwrap` + Node `--permission` verification
 *      is unavailable on the host, custom code execution remains disabled automatically!
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { db } from "@/db";
import { directorCodeRenders } from "@/db/schema-director";
import { resolveKey } from "@/lib/storage";
import { codeSceneProductionSpecSchema, type CodeSceneProductionSpec } from "./schema";

const execFileAsync = promisify(execFile);

export class UntrustedReferenceCodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UntrustedReferenceCodeError";
  }
}

export class CodeSandboxSecurityViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CodeSandboxSecurityViolationError";
  }
}

export class CustomCodeExecutionDisabledError extends CodeSandboxSecurityViolationError {
  constructor(message: string) {
    super(message);
    this.name = "CustomCodeExecutionDisabledError";
  }
}

const FORBIDDEN_CODE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "process_global", regex: /\bprocess\b/ },
  { label: "require_call", regex: /\brequire\s*\(/ },
  { label: "dynamic_import", regex: /\bimport\s*\(/ },
  { label: "child_process", regex: /\bchild_process\b/ },
  { label: "filesystem_module", regex: /\b(node:fs|fs\/promises|readFileSync|writeFileSync)\b/ },
  { label: "network_access", regex: /\b(fetch|XMLHttpRequest|WebSocket|node:http|node:https|node:net|node:dns)\b/ },
  { label: "dynamic_eval", regex: /\b(eval|Function)\s*\(/ },
  { label: "global_escape", regex: /\b(globalThis|constructor\s*\[|constructor\s*\.\s*constructor|__proto__|prototype)\b/ },
];

export function evaluateCodeProductionRouting(input: {
  narrationOrAction: string;
  styleEngine: string;
  stickmanEngineGroup?: string | null;
  stickmanStyleId?: string | null;
}): {
  shouldUseCodeEngine: boolean;
  recommendedTechnology: CodeSceneProductionSpec["technology"];
  reason: string;
} {
  if (input.styleEngine === "CODE_PRODUCTION_ENGINE") {
    return {
      shouldUseCodeEngine: true,
      recommendedTechnology: "motion_graphics_kinetic",
      reason: "Explicit CODE_PRODUCTION_ENGINE selected for deterministic motion graphics.",
    };
  }
  if (input.stickmanEngineGroup === "CODE_ENGINE_B") {
    const tech: CodeSceneProductionSpec["technology"] =
      input.stickmanStyleId === "B9" || input.stickmanStyleId === "B3"
        ? "svg_procedural"
        : "html_canvas_2d";
    return {
      shouldUseCodeEngine: true,
      recommendedTechnology: tech,
      reason: `Stickman ${input.stickmanStyleId ?? "B-series"} belongs to deterministic Code Engine B.`,
    };
  }

  const text = input.narrationOrAction.toLowerCase();
  if (/\b(biểu đồ|số liệu|tăng trưởng %|thống kê|chart|graph|metric|percentage|data visualization|kpi)\b/i.test(text)) {
    return {
      shouldUseCodeEngine: true,
      recommendedTechnology: "motion_graphics_kinetic",
      reason: "Quantitative data/chart beat detected — deterministic declarative rendering guarantees exact numbers & typography.",
    };
  }
  if (/\b(sơ đồ|quy trình|mũi tên|giao diện|diagram|flowchart|architecture|ui animation|remotion)\b/i.test(text)) {
    return {
      shouldUseCodeEngine: true,
      recommendedTechnology: "remotion_composition",
      reason: "Structured diagram / UI / Remotion composition beat benefits from pure declarative frame rendering.",
    };
  }

  return {
    shouldUseCodeEngine: false,
    recommendedTechnology: "svg_procedural",
    reason: "Organic scene suited to AI model provider generation.",
  };
}

export function validateCodeSnippetSecurity(code: string): void {
  if (code.length > 16_000) {
    throw new CodeSandboxSecurityViolationError("Custom render expression exceeds 16KB safety limit.");
  }
  for (const pat of FORBIDDEN_CODE_PATTERNS) {
    if (pat.regex.test(code)) {
      throw new CodeSandboxSecurityViolationError(
        `Sandbox security policy blocked forbidden capability '${pat.label}' in custom code.`,
      );
    }
  }
}

let cachedBwrapProbe: { available: boolean; bwrapBin: string; detail: string } | null = null;

export function inspectOsSandboxIsolationCapability(): {
  customCodePolicyEnabled: boolean;
  osNamespaceIsolationAvailable: boolean;
  isolationDriver: "bwrap+node22-permission" | "DISABLED";
  nodeVmUsed: false;
  detail: string;
} {
  const policyEnabled = process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION === "true";
  if (!cachedBwrapProbe) {
    const bwrapBin = "/usr/bin/bwrap";
    if (!fs.existsSync(bwrapBin)) {
      cachedBwrapProbe = {
        available: false,
        bwrapBin,
        detail: "Bubblewrap (/usr/bin/bwrap) not installed on host.",
      };
    } else {
      try {
        const nodeDir = path.dirname(path.dirname(process.execPath));
        const roBinds: string[] = ["--ro-bind", "/usr", "/usr"];
        for (const sysDir of ["/lib", "/lib64", "/bin"]) {
          if (fs.existsSync(/*turbopackIgnore: true*/ sysDir)) roBinds.push("--ro-bind", sysDir, sysDir);
        }
        if (!process.execPath.startsWith("/usr/")) {
          roBinds.push("--ro-bind", nodeDir, nodeDir);
        }
        const out = execFileSync(
          bwrapBin,
          [
            "--unshare-all",
            "--die-with-parent",
            ...roBinds,
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--tmpfs",
            "/tmp",
            "--chdir",
            "/tmp",
            process.execPath,
            "--permission",
            "--disable-proto=delete",
            "--no-addons",
            "-e",
            'process.stdout.write(String(!process.permission.has("fs.read") && !process.permission.has("child")))',
          ],
          { encoding: "utf8", timeout: 3000, env: { NODE_ENV: "production" } as NodeJS.ProcessEnv },
        );
        cachedBwrapProbe = {
          available: out.trim() === "true",
          bwrapBin,
          detail:
            out.trim() === "true"
              ? "Verified Linux bwrap (--unshare-all, zero network, zero workspace mounts) + Node 22 --permission --disable-proto=delete."
              : `Unexpected sandbox self-test response: ${out}`,
        };
      } catch (err) {
        cachedBwrapProbe = {
          available: false,
          bwrapBin,
          detail: `bwrap namespace self-test unavailable: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }

  return {
    customCodePolicyEnabled: policyEnabled,
    osNamespaceIsolationAvailable: cachedBwrapProbe.available,
    isolationDriver: policyEnabled && cachedBwrapProbe.available ? "bwrap+node22-permission" : "DISABLED",
    nodeVmUsed: false,
    detail: !policyEnabled
      ? "Custom JS execution is HARD-DISABLED by default (MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION=false); declarative vector renderer active."
      : cachedBwrapProbe.detail,
  };
}

/**
 * Evaluates an owner-opted-in pure arrow expression `(t, dur, w, h) => svgString` inside an isolated
 * Linux Bubblewrap (`bwrap --unshare-all`) container + Node 22 `--permission --disable-proto=delete`
 * process (ZERO `node:vm`, ZERO network namespace, ZERO host workspace/storage mounts, ZERO fs/child permissions!).
 */
async function evaluateCustomExpressionInBwrapNamespace(input: {
  expressionJs: string;
  sampleTimesSec: number[];
  durationSec: number;
  width: number;
  height: number;
  timeoutMs?: number;
}): Promise<string[]> {
  if (process.env.MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION !== "true") {
    throw new CustomCodeExecutionDisabledError(
      "Custom JS code execution is disabled by default (MOONREEL_ALLOW_CUSTOM_CODE_EXECUTION=false). Use declarativePayload or enable audited bwrap isolation.",
    );
  }

  // Static token firewall runs BEFORE spawning the isolated namespace container
  validateCodeSnippetSecurity(input.expressionJs);

  const cap = inspectOsSandboxIsolationCapability();
  if (!cap.osNamespaceIsolationAvailable) {
    throw new CustomCodeExecutionDisabledError(
      `Refusing to fall back to unsafe Node.js vm: OS namespace isolation is unavailable (${cap.detail}).`,
    );
  }

  // Verify pure arrow-function syntax `(t, ...) => ...`
  const trimmed = input.expressionJs.trim();
  if (!/^\([^)]*\)\s*=>/.test(trimmed)) {
    throw new CodeSandboxSecurityViolationError(
      "Custom expression must be a pure arrow function `(t, duration, width, height) => svgMarkup`.",
    );
  }

  const hostScriptDir = await mkdtemp(path.join(os.tmpdir(), "moonreel-bwrap-runner-"));
  const hostRunnerPath = path.join(hostScriptDir, "runner.cjs");
  const timeoutMs = input.timeoutMs ?? 2500;

  // Write self-contained runner file mounted read-only at /sandbox/runner.cjs inside bwrap
  // Notice: ZERO `node:vm`! Runs inside bwrap --unshare-all + Node 22 `--permission --disable-proto=delete`
  // where kernel namespaces AND V8 Permission Model deny fs.read, fs.write, child_process, worker_threads, and network!
  const runnerSource = `"use strict";
const expr = (${trimmed});
if (typeof expr !== "function") {
  throw new Error("Expression did not evaluate to a function");
}
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  try {
    const req = JSON.parse(raw);
    const frames = req.sampleTimesSec.map((t) => {
      const out = expr(Number(t), Number(req.durationSec), Number(req.width), Number(req.height));
      return String(out ?? "").slice(0, 32000);
    });
    process.stdout.write(JSON.stringify({ ok: true, frames }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }));
    process.exitCode = 1;
  }
});
`;
  fs.writeFileSync(hostRunnerPath, runnerSource, "utf8");

  const nodeDir = path.dirname(path.dirname(process.execPath));
  const bwrapArgs: string[] = [
    "--unshare-all", // Unshares network, PID, IPC, UTS, cgroup, and mount namespaces!
    "--die-with-parent",
    "--ro-bind",
    "/usr",
    "/usr",
  ];
  for (const sysDir of ["/lib", "/lib64", "/bin"]) {
    if (fs.existsSync(/*turbopackIgnore: true*/ sysDir)) bwrapArgs.push("--ro-bind", sysDir, sysDir);
  }
  if (!process.execPath.startsWith("/usr/")) {
    bwrapArgs.push("--ro-bind", nodeDir, nodeDir);
  }
  bwrapArgs.push(
    "--ro-bind",
    hostRunnerPath,
    "/sandbox/runner.cjs",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--chdir",
    "/tmp",
    process.execPath,
    "--permission",
    "--allow-fs-read=/sandbox/runner.cjs",
    "--disable-proto=delete",
    "--disallow-code-generation-from-strings",
    "--no-addons",
    "--max-old-space-size=128",
    "/sandbox/runner.cjs",
  );

  try {
    const result = await new Promise<{ ok: boolean; frames?: string[]; error?: string }>((resolve, reject) => {
      const child = spawn("/usr/bin/bwrap", bwrapArgs, {
        cwd: os.tmpdir(),
        env: { NODE_ENV: "production" } as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(
          new CodeSandboxSecurityViolationError(
            `Isolated bwrap namespace execution exceeded ${timeoutMs}ms CPU wall timeout.`,
          ),
        );
      }, timeoutMs);

      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
        if (stdout.length > 2_000_000) {
          clearTimeout(timer);
          child.kill("SIGKILL");
          reject(new CodeSandboxSecurityViolationError("Sandbox stdout exceeded 2MB cap."));
        }
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8").slice(0, 4000);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", () => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(stdout) as { ok: boolean; frames?: string[]; error?: string });
        } catch {
          reject(
            new CodeSandboxSecurityViolationError(
              `Isolated bwrap sandbox terminated: ${stderr.slice(0, 240) || "access denied"}`,
            ),
          );
        }
      });

      child.stdin.write(
        JSON.stringify({
          sampleTimesSec: input.sampleTimesSec,
          durationSec: input.durationSec,
          width: input.width,
          height: input.height,
        }),
      );
      child.stdin.end();
    });

    if (!result.ok || !result.frames) {
      throw new CodeSandboxSecurityViolationError(result.error ?? "Isolated sandbox evaluation failed");
    }
    return result.frames;
  } finally {
    await rm(hostScriptDir, { recursive: true, force: true }).catch(() => {});
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeSvgFragment(fragment: string): string {
  if (/<\s*(script|foreignObject|iframe|object|embed)\b|on[a-z]+\s*=|javascript:/i.test(fragment)) {
    throw new CodeSandboxSecurityViolationError(
      "Blocked active script/event handler markup inside SVG output.",
    );
  }
  return fragment;
}

/**
 * Pure deterministic function `renderDeclarativeSvgAt(spec, tSec)` — zero `eval`, zero `vm`,
 * zero side effects, so outside-scope frames remain 100% pixel-identical across partial edits!
 */
export function renderDeclarativeSvgAt(spec: CodeSceneProductionSpec, tSec: number): string {
  const { width: w, height: h, durationSec } = spec;
  const p = spec.declarativePayload;
  const progress = Math.max(0, Math.min(1, durationSec > 0 ? tSec / durationSec : 1));
  const easeOut = 1 - Math.pow(1 - progress, 3);

  const headSize = Math.round(Math.min(w, h) * 0.048);
  const titleY = Math.round(h * 0.14);
  const safeHeadline = escapeXml(p.headline.slice(0, 56));
  const safeSub = escapeXml(p.subheadline.slice(0, 90));

  const gridLines: string[] = [];
  if (!p.crtScanlines) {
    for (let gx = 64; gx < w; gx += 64) {
      gridLines.push(
        `<line x1="${gx}" y1="0" x2="${gx}" y2="${Math.round(h * 0.85)}" stroke="${p.primaryInkHex}" stroke-opacity="0.045" stroke-width="1"/>`,
      );
    }
    for (let gy = 64; gy < Math.round(h * 0.85); gy += 64) {
      gridLines.push(
        `<line x1="0" y1="${gy}" x2="${w}" y2="${gy}" stroke="${p.primaryInkHex}" stroke-opacity="0.045" stroke-width="1"/>`,
      );
    }
  } else {
    for (let sy = 0; sy < h; sy += 6) {
      gridLines.push(`<line x1="0" y1="${sy}" x2="${w}" y2="${sy}" stroke="#FFFFFF" stroke-opacity="0.06" stroke-width="2"/>`);
    }
  }

  const dataElements: string[] = [];
  if (p.dataSeries.length > 0) {
    const maxVal = Math.max(1, ...p.dataSeries.map((d) => Math.abs(d.value)));
    const chartLeft = Math.round(w * 0.14);
    const chartWidth = Math.round(w * 0.72);
    const chartBottom = Math.round(h * 0.72);
    const maxBarH = Math.round(h * 0.34);
    const barW = Math.max(24, Math.floor(chartWidth / (p.dataSeries.length * 1.6)));

    p.dataSeries.forEach((item, idx) => {
      const x = chartLeft + idx * Math.floor(chartWidth / p.dataSeries.length) + 12;
      const barH = Math.round((Math.abs(item.value) / maxVal) * maxBarH * easeOut);
      const y = chartBottom - barH;
      dataElements.push(
        `<rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="8" fill="${idx === p.dataSeries.length - 1 ? p.accentHex : p.primaryInkHex}" fill-opacity="0.88"/>`,
        `<text x="${x + Math.round(barW / 2)}" y="${chartBottom + 32}" text-anchor="middle" font-family="sans-serif" font-size="20" fill="${p.primaryInkHex}">${escapeXml(item.label.slice(0, 12))}</text>`,
        `<text x="${x + Math.round(barW / 2)}" y="${Math.max(titleY + 80, y - 12)}" text-anchor="middle" font-family="sans-serif" font-weight="bold" font-size="22" fill="${p.accentHex}">${Math.round(item.value * easeOut)}</text>`,
      );
    });
  } else if (p.diagramNodes.length > 0) {
    const visibleCount = p.singlePenProgressiveDraw
      ? Math.max(1, Math.ceil(progress * p.diagramNodes.length))
      : p.diagramNodes.length;
    const startY = Math.round(h * 0.32);
    const stepY = Math.min(130, Math.floor((h * 0.44) / Math.max(1, p.diagramNodes.length)));

    p.diagramNodes.slice(0, visibleCount).forEach((nodeLabel, idx) => {
      const ny = startY + idx * stepY;
      const boxW = Math.round(w * 0.62);
      const nx = Math.round((w - boxW) / 2);
      dataElements.push(
        `<rect x="${nx}" y="${ny}" width="${boxW}" height="74" rx="14" fill="none" stroke="${idx === visibleCount - 1 ? p.accentHex : p.primaryInkHex}" stroke-width="4"/>`,
        `<text x="${Math.round(w / 2)}" y="${ny + 45}" text-anchor="middle" font-family="sans-serif" font-size="24" font-weight="600" fill="${p.primaryInkHex}">${escapeXml(nodeLabel.slice(0, 38))}</text>`,
      );
      if (idx > 0) {
        dataElements.push(
          `<line x1="${Math.round(w / 2)}" y1="${ny - stepY + 74}" x2="${Math.round(w / 2)}" y2="${ny - 6}" stroke="${p.accentHex}" stroke-width="4"/>`,
        );
      }
    });
  }

  let actorMarkup = "";
  if (p.stickmanPose !== "none") {
    const cx = Math.round(w * 0.22);
    const cy = Math.round(h * 0.62);
    const armAngle = Math.sin(progress * Math.PI * 2) * 18;
    actorMarkup = `
      <g stroke="${p.primaryInkHex}" stroke-width="6" stroke-linecap="round" fill="none">
        <circle cx="${cx}" cy="${cy - 120}" r="34" fill="${p.backgroundHex}"/>
        <path d="M ${cx - 8} ${cy - 154} Q ${cx - 2} ${cy - 172} ${cx + 6} ${cy - 156}" stroke-width="4"/>
        <circle cx="${cx - 9}" cy="${cy - 124}" r="3.5" fill="${p.primaryInkHex}"/>
        <circle cx="${cx + 9}" cy="${cy - 124}" r="3.5" fill="${p.primaryInkHex}"/>
        <line x1="${cx}" y1="${cy - 86}" x2="${cx}" y2="${cy + 24}"/>
        <line x1="${cx}" y1="${cy - 54}" x2="${cx - 46}" y2="${cy - 8}"/>
        <line x1="${cx}" y1="${cy - 54}" x2="${cx + 58}" y2="${Math.round(cy - 52 - armAngle)}" stroke="${p.accentHex}"/>
        <line x1="${cx}" y1="${cy + 24}" x2="${cx - 34}" y2="${cy + 98}"/>
        <line x1="${cx}" y1="${cy + 24}" x2="${cx + 34}" y2="${cy + 98}"/>
      </g>
    `;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="${p.backgroundHex}"/>
    ${gridLines.join("\n")}
    <text x="${Math.round(w * 0.08)}" y="${titleY}" font-family="sans-serif" font-size="${headSize}" font-weight="800" fill="${p.primaryInkHex}">${safeHeadline}</text>
    <line x1="${Math.round(w * 0.08)}" y1="${titleY + 18}" x2="${Math.round(w * (0.08 + 0.55 * easeOut))}" y2="${titleY + 18}" stroke="${p.accentHex}" stroke-width="6" stroke-linecap="round"/>
    <text x="${Math.round(w * 0.08)}" y="${titleY + 58}" font-family="sans-serif" font-size="${Math.round(headSize * 0.52)}" fill="${p.primaryInkHex}" fill-opacity="0.82">${safeSub}</text>
    ${dataElements.join("\n")}
    ${actorMarkup}
  </svg>`;
}

export function exportRemotionCompositionTsx(spec: CodeSceneProductionSpec): string {
  const totalFrames = Math.max(1, Math.round(spec.durationSec * spec.fps));
  return `import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export const REMOTION_SPEC = ${JSON.stringify(
    {
      fps: spec.fps,
      durationInFrames: totalFrames,
      width: spec.width,
      height: spec.height,
      headline: spec.declarativePayload.headline,
    },
    null,
    2,
  )} as const;

export const MoonReelDeterministicShot: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const progress = interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <AbsoluteFill style={{ backgroundColor: "${spec.declarativePayload.backgroundHex}", padding: 64 }}>
      <h1 style={{ color: "${spec.declarativePayload.primaryInkHex}", opacity: progress }}>
        ${JSON.stringify(spec.declarativePayload.headline)}
      </h1>
      <p style={{ color: "${spec.declarativePayload.accentHex}" }}>
        ${JSON.stringify(spec.declarativePayload.subheadline)}
      </p>
    </AbsoluteFill>
  );
};
`;
}

export async function executeSandboxedCodeShotRender(input: {
  sessionId: string | null;
  shotId: string;
  spec: CodeSceneProductionSpec;
  encodeMp4?: boolean;
}): Promise<{
  previewPngKey: string;
  videoMp4Key: string | null;
  remotionTsxPreview: string | null;
  executionTimeMs: number;
}> {
  const started = performance.now();
  const parsedSpec = codeSceneProductionSpecSchema.parse(input.spec);

  // HARD SECURITY GATE 1: Never execute code extracted from reference-video metadata!
  if (parsedSpec.provenance === "untrusted_reference_metadata") {
    const elapsed = Number((performance.now() - started).toFixed(2));
    try {
      await db.insert(directorCodeRenders).values({
        sessionId: input.sessionId,
        shotId: input.shotId,
        technology: parsedSpec.technology,
        provenance: parsedSpec.provenance,
        sandboxPassed: false,
        executionTimeMs: elapsed,
        memoryLimitMb: 128,
        artifactStorageKey: null,
        securityAuditNote:
          "BLOCKED: Refused execution of untrusted code extracted from reference-video metadata.",
      });
    } catch {
      // Audit best effort
    }
    throw new UntrustedReferenceCodeError(
      `Security policy violation: code extracted from reference-video metadata (${input.shotId}) is untrusted and can NEVER be executed.`,
    );
  }

  const renderFps = 8;
  const frameCount = input.encodeMp4 ? Math.max(4, Math.min(64, Math.round(parsedSpec.durationSec * renderFps))) : 1;
  const sampleTimes = Array.from({ length: frameCount }, (_, i) =>
    frameCount === 1 ? parsedSpec.durationSec * 0.5 : (i / (frameCount - 1)) * parsedSpec.durationSec,
  );

  let svgFrames: string[];
  if (parsedSpec.customRenderExpressionJs) {
    try {
      const customBodies = await evaluateCustomExpressionInBwrapNamespace({
        expressionJs: parsedSpec.customRenderExpressionJs,
        sampleTimesSec: sampleTimes,
        durationSec: parsedSpec.durationSec,
        width: parsedSpec.width,
        height: parsedSpec.height,
      });
      svgFrames = customBodies.map((rawBody) => {
        const body = sanitizeSvgFragment(rawBody);
        return body.trim().startsWith("<svg")
          ? body
          : `<svg xmlns="http://www.w3.org/2000/svg" width="${parsedSpec.width}" height="${parsedSpec.height}" viewBox="0 0 ${parsedSpec.width} ${parsedSpec.height}">
              <rect width="100%" height="100%" fill="${parsedSpec.declarativePayload.backgroundHex}"/>
              ${body}
            </svg>`;
      });
    } catch (err) {
      const elapsed = Number((performance.now() - started).toFixed(2));
      try {
        await db.insert(directorCodeRenders).values({
          sessionId: input.sessionId,
          shotId: input.shotId,
          technology: parsedSpec.technology,
          provenance: parsedSpec.provenance,
          sandboxPassed: false,
          executionTimeMs: elapsed,
          memoryLimitMb: 128,
          artifactStorageKey: null,
          securityAuditNote: `BLOCKED: ${err instanceof Error ? err.message : String(err)}`,
        });
      } catch {
        // Audit best effort
      }
      throw err;
    }
  } else {
    svgFrames = sampleTimes.map((t) => renderDeclarativeSvgAt(parsedSpec, t));
  }

  const safeSession = input.sessionId ?? "standalone";
  const previewPngKey = `director/sessions/${safeSession}/code-shots/${input.shotId}-preview.png`;
  const previewAbs = resolveKey(previewPngKey);
  await mkdir(path.dirname(previewAbs), { recursive: true });

  const midFrameIdx = Math.floor(svgFrames.length / 2);
  await sharp(Buffer.from(svgFrames[midFrameIdx]!)).png().toFile(previewAbs);

  let videoMp4Key: string | null = null;
  if (input.encodeMp4) {
    const workTmp = await mkdtemp(path.join(os.tmpdir(), "moonreel-code-mp4-"));
    try {
      for (let i = 0; i < svgFrames.length; i++) {
        const fPath = path.join(workTmp, `frame_${String(i).padStart(4, "0")}.png`);
        await sharp(Buffer.from(svgFrames[i]!)).png().toFile(fPath);
      }
      videoMp4Key = `director/sessions/${safeSession}/code-shots/${input.shotId}.mp4`;
      const mp4Abs = resolveKey(videoMp4Key);
      await mkdir(path.dirname(mp4Abs), { recursive: true });

      await execFileAsync("ffmpeg", [
        "-y",
        "-framerate",
        String(renderFps),
        "-i",
        path.join(workTmp, "frame_%04d.png"),
        "-f",
        "lavfi",
        "-i",
        `anullsrc=channel_layout=stereo:sample_rate=44100:d=${parsedSpec.durationSec.toFixed(2)}`,
        "-t",
        parsedSpec.durationSec.toFixed(2),
        "-r",
        String(parsedSpec.fps),
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        mp4Abs,
      ]);
    } finally {
      await rm(workTmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  const elapsed = Number((performance.now() - started).toFixed(2));
  try {
    await db.insert(directorCodeRenders).values({
      sessionId: input.sessionId,
      shotId: input.shotId,
      technology: parsedSpec.technology,
      provenance: parsedSpec.provenance,
      sandboxPassed: true,
      executionTimeMs: elapsed,
      memoryLimitMb: 128,
      artifactStorageKey: videoMp4Key ?? previewPngKey,
      securityAuditNote: parsedSpec.customRenderExpressionJs
        ? "Executed inside isolated Linux bwrap (--unshare-all) + Node 22 --permission --disable-proto=delete (zero node:vm)."
        : "Rendered via pure zero-eval declarative SVG/Satori pipeline.",
    });
  } catch {
    // Offline fallback OK
  }

  return {
    previewPngKey,
    videoMp4Key,
    remotionTsxPreview:
      parsedSpec.technology === "remotion_composition" ? exportRemotionCompositionTsx(parsedSpec) : null,
    executionTimeMs: elapsed,
  };
}
