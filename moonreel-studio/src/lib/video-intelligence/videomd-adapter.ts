/**
 * VIDEO_MD_ADAPTER — Bidirectional VIDEO.md v1 Importer & Exporter 
 *
 * Parses existing VIDEO.md reports (L0 YAML front-matter card + L1 overview +
 * videomd-timeline block where keys ending in `~` represent inferred claims and
 * keys without `~` represent directly observed/measured claims), and exports
 * MoonReel ReferenceAnalysisRecords (including USER_CONFIRMED edits) to clean
 * spec-conforming VIDEO.md documents.
 */
import type { AnalyzedShot, ReferenceAnalysisRecord } from "./schema";

export interface ParsedVideoMdPackage {
  name: string;
  description: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  aspectRatio: "9:16" | "16:9" | "1:1";
  sha256: string | null;
  madeMix: Record<string, number>;
  confidence: number;
  shots: AnalyzedShot[];
  rawMarkdown: string;
}

const REA_LABEL_TO_VISUAL_FAMILY: Record<string, string> = {
  live_action: "live_action",
  "实拍": "live_action",
  "live action": "live_action",
  ai_video: "photorealistic_ai",
  "ai 生成视频": "photorealistic_ai",
  "ai-generated video": "photorealistic_ai",
  code_render: "motion_graphics",
  "代码/模板渲染": "motion_graphics",
  "code / template render": "motion_graphics",
  anim_2d: "cartoon_2d",
  "2d 动画": "cartoon_2d",
  "2d animation": "cartoon_2d",
  cg_3d: "cartoon_3d",
  "3d 渲染": "cartoon_3d",
  "3d render": "cartoon_3d",
  screen_capture: "screen_recording",
  still_motion: "motion_graphics",
  static_hold: "motion_graphics",
  film_footage: "stock_footage",
};

function parseSimpleYamlFrontMatter(md: string): { meta: Record<string, unknown>; body: string } {
  const normalized = md.replace(/\r\n/g, "\n").trim();
  if (!normalized.startsWith("---\n")) {
    return { meta: {}, body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return { meta: {}, body: normalized };
  }
  const fmText = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();

  const meta: Record<string, unknown> = {};
  let currentMapKey: string | null = null;
  for (const rawLine of fmText.split("\n")) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const indent = rawLine.match(/^\s*/)?.[0].length ?? 0;
    const line = rawLine.trim();
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const valRaw = line.slice(colonIdx + 1).trim();

    if (indent === 0) {
      if (!valRaw) {
        currentMapKey = key;
        meta[key] = {};
      } else {
        currentMapKey = null;
        meta[key] = parseScalar(valRaw);
      }
    } else if (currentMapKey && typeof meta[currentMapKey] === "object" && meta[currentMapKey] !== null) {
      (meta[currentMapKey] as Record<string, unknown>)[key] = parseScalar(valRaw);
    }
  }
  return { meta, body };
}

function parseScalar(raw: string): unknown {
  const unquoted = raw.replace(/^['"]|['"]$/g, "");
  if (unquoted === "true") return true;
  if (unquoted === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(unquoted)) return Number(unquoted);
  return unquoted;
}

/**
 * Parses an existing VIDEO.md report (either standalone VIDEO.md with inline
 * `videomd-timeline` block or combined VIDEO.md + timeline.md text).
 */
export function parseVideoMdReport(markdownInput: string, fallbackTitle = "Imported VIDEO.md"): ParsedVideoMdPackage {
  const { meta, body } = parseSimpleYamlFrontMatter(markdownInput);
  const sourceObj = (typeof meta.source === "object" && meta.source !== null ? meta.source : {}) as Record<
    string,
    unknown
  >;
  const madeMixObj = (typeof meta.made_mix === "object" && meta.made_mix !== null ? meta.made_mix : {}) as Record<
    string,
    unknown
  >;

  const name = String(meta.name || fallbackTitle);
  const description = String(meta.description || "");
  const sizeStr = String(sourceObj.size || "1080x1920");
  const [wStr, hStr] = sizeStr.toLowerCase().split("x");
  const width = Number(wStr) || 1080;
  const height = Number(hStr) || 1920;
  const fps = Number(sourceObj.fps) || 24;
  const aspectRatio: "9:16" | "16:9" | "1:1" = height > width ? "9:16" : width > height ? "16:9" : "1:1";
  const sha256 = typeof sourceObj.sha256 === "string" && sourceObj.sha256.length >= 16 ? sourceObj.sha256 : null;

  const madeMix: Record<string, number> = {};
  for (const [k, v] of Object.entries(madeMixObj)) {
    const num = Number(v);
    if (!Number.isNaN(num)) madeMix[k] = num;
  }

  // Parse ```videomd-timeline ... ``` lines if present
  const timelineBlockMatch = markdownInput.match(/```videomd-timeline\s+([\s\S]*?)```/);
  const shots: AnalyzedShot[] = [];

  if (timelineBlockMatch) {
    const lines = timelineBlockMatch[1]
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("#"));
    for (const line of lines) {
      const parts = line.split("|").map((p) => p.trim());
      const headMatch = parts[0]?.match(/^#(\d+)\s+(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)/);
      if (!headMatch) continue;
      const idx = Number(headMatch[1]);
      const startSec = Number(headMatch[2]);
      const endSec = Math.max(startSec + 0.1, Number(headMatch[3]));
      const kv: Record<string, string> = {};
      for (const seg of parts.slice(1)) {
        const sp = seg.indexOf(" ");
        if (sp > 0) {
          kv[seg.slice(0, sp).trim()] = seg.slice(sp + 1).trim();
        }
      }
      const madeStr = (kv["made~"] || "ai_video 65%").toLowerCase();
      const pctMatch = madeStr.match(/(\d+(?:\.\d+)?)%/);
      const conf = pctMatch ? Math.min(0.9, Math.max(0.2, Number(pctMatch[1]) / 100)) : 0.65;
      let reaLabel = "ai_video";
      let visualFam = "photorealistic_ai";
      for (const [needle, fam] of Object.entries(REA_LABEL_TO_VISUAL_FAMILY)) {
        if (madeStr.includes(needle)) {
          visualFam = fam;
          reaLabel = needle.includes(" ") ? "ai_video" : needle;
          break;
        }
      }
      if (madeStr.includes("stickman")) visualFam = "stickman";
      if (madeStr.includes("hand-drawn") || madeStr.includes("hand_drawn") || madeStr.includes("crayon")) {
        visualFam = "hand_drawn";
      }

      const overlayTxt = kv.overlay || kv.seen || "";
      shots.push({
        index: idx,
        id: `shot_${String(idx).padStart(3, "0")}`,
        startSec,
        endSec,
        durationSec: Number((endSec - startSec).toFixed(3)),
        transitionIn: kv.transition ? kv.transition.split(" ")[0] : "cut",
        cameraMove: kv.camera && kv.camera !== "—" ? kv.camera : "static",
        reaBaseLabel: reaLabel,
        reaBaseConfidence: conf,
        reaDeterministicProbs: { [reaLabel]: conf },
        visualFamilyProbs: { [visualFam]: conf },
        topVisualFamily: visualFam,
        topVisualFamilyConfidence: conf,
        epistemicStatus: kv.flag?.includes("user") ? "USER_CONFIRMED" : "INFERRED",
        uncertaintyReasons: ["Imported from VIDEO.md text report without raw pixel re-decoding."],
        contactSheetKey: null,
        firstFrameKey: null,
        lastFrameKey: null,
        adaptiveKeyframes: [],
        motion: {
          opticalFlowMean: kv.camera && kv.camera !== "static" ? 0.6 : 0.15,
          opticalFlowPeak: 1.1,
          steppedCadenceRatio: visualFam === "cartoon_2d" ? 0.35 : 0.05,
          kenBurnsScore: madeStr.includes("still_motion") ? 0.75 : 0,
          dupRatio: madeStr.includes("static_hold") ? 0.9 : 0.08,
          zoomPerSec: 0,
          panPxPerSec: 0,
        },
        visualSemantics: {
          warmPaperRatio: visualFam === "hand_drawn" ? 0.62 : 0.02,
          whiteGroundRatio: ["stickman", "whiteboard", "hand_drawn"].includes(visualFam) ? 0.7 : 0.05,
          darkGroundRatio: 0.15,
          thinStrokeRatio: ["stickman", "hand_drawn", "whiteboard"].includes(visualFam) ? 0.45 : 0.04,
          edgeDensity: 0.08,
          flatFillRatio: ["motion_graphics", "stickman", "hand_drawn", "cartoon_2d"].includes(visualFam) ? 0.68 : 0.28,
          highFreqGrainSigma: visualFam === "live_action" ? 4.4 : 1.5,
          saturationMean: visualFam === "stickman" ? 0.04 : 0.34,
          saturationStd: 0.12,
          luminanceMean: 0.52,
          luminanceContrast: 0.65,
          colorTemperature: "neutral",
          dominantHexPalette: visualFam === "hand_drawn" ? ["#F8F6EF", "#E63946", "#1D3557"] : ["#1E2430", "#E8D5B5"],
          accentColorCount: visualFam === "hand_drawn" ? 3 : 1,
        },
        ocrItems: overlayTxt
          ? [
              {
                text: overlayTxt.slice(0, 80),
                confidence: 0.75,
                bboxNorm: [0.1, 0.8, 0.8, 0.1],
                normalizedHeightPx1080: 54,
                contrastRatio: 7.5,
                zone: "bottom_subtitle_band",
                shotIndex: idx,
                timeSec: Number(((startSec + endSec) / 2).toFixed(3)),
              },
            ]
          : [],
      });
    }
  }

  const declaredShots = Number(meta.shots) || shots.length || 1;
  const durationSec =
    Number(sourceObj.duration) ||
    (shots.length > 0 ? shots[shots.length - 1].endSec : declaredShots * 4);

  if (shots.length === 0) {
    // Synthesize timeline placeholders from L0 front-matter card when timeline.md wasn't pasted
    const topMix = Object.entries(madeMix).sort((a, b) => b[1] - a[1])[0];
    const reaLbl = topMix?.[0] ?? "ai_video";
    const fam = REA_LABEL_TO_VISUAL_FAMILY[reaLbl] ?? "photorealistic_ai";
    const perShot = Number((durationSec / Math.max(1, declaredShots)).toFixed(3));
    for (let i = 1; i <= declaredShots; i++) {
      const s0 = Number(((i - 1) * perShot).toFixed(3));
      const s1 = Number((i * perShot).toFixed(3));
      shots.push({
        index: i,
        id: `shot_${String(i).padStart(3, "0")}`,
        startSec: s0,
        endSec: s1,
        durationSec: Math.max(0.2, Number((s1 - s0).toFixed(3))),
        transitionIn: "cut",
        cameraMove: "static",
        reaBaseLabel: reaLbl,
        reaBaseConfidence: Number(meta.confidence) || 0.6,
        reaDeterministicProbs: { [reaLbl]: Number(meta.confidence) || 0.6 },
        visualFamilyProbs: { [fam]: Number(meta.confidence) || 0.6 },
        topVisualFamily: fam,
        topVisualFamilyConfidence: Number(meta.confidence) || 0.6,
        epistemicStatus: "INFERRED",
        uncertaintyReasons: ["Constructed from VIDEO.md L0 front-matter summary card (timeline block omitted)."],
        contactSheetKey: null,
        firstFrameKey: null,
        lastFrameKey: null,
        adaptiveKeyframes: [],
        motion: {
          opticalFlowMean: 0.2,
          opticalFlowPeak: 0.5,
          steppedCadenceRatio: 0.1,
          kenBurnsScore: 0,
          dupRatio: 0.1,
          zoomPerSec: 0,
          panPxPerSec: 0,
        },
        visualSemantics: {
          warmPaperRatio: 0.05,
          whiteGroundRatio: 0.1,
          darkGroundRatio: 0.2,
          thinStrokeRatio: 0.05,
          edgeDensity: 0.06,
          flatFillRatio: 0.35,
          highFreqGrainSigma: 2.2,
          saturationMean: 0.3,
          saturationStd: 0.1,
          luminanceMean: 0.5,
          luminanceContrast: 0.5,
          colorTemperature: "neutral",
          dominantHexPalette: ["#202430", "#D6B783"],
          accentColorCount: 1,
        },
        ocrItems: [],
      });
    }
  }

  return {
    name,
    description: description || body.split("\n")[0] || fallbackTitle,
    durationSec,
    width,
    height,
    fps,
    aspectRatio,
    sha256,
    madeMix,
    confidence: Number(meta.confidence) || 0.65,
    shots,
    rawMarkdown: markdownInput,
  };
}

/**
 * Exports a MoonReel ReferenceAnalysisRecord into a standalone, self-contained
 * VIDEO.md report conforming to the videomd v1 format (with front-matter L0 card,
 * L1 overview, 13-axis genre intelligence, epistemic markers, videomd-timeline,
 * and reusable provider-neutral production recipe).
 */
export function exportVideoMdReport(record: ReferenceAnalysisRecord): string {
  const slug = record.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "moonreel-reference";

  const totalDur =
    record.mediaInfo?.durationSec ||
    record.shots.reduce((a, s) => a + s.durationSec, 0) ||
    1;

  const mixCounts: Record<string, number> = {};
  for (const s of record.shots) {
    mixCounts[s.topVisualFamily] = (mixCounts[s.topVisualFamily] ?? 0) + s.durationSec / totalDur;
  }

  const readers = ["tools"];
  if (record.classification?.lastEditedByUserAt) readers.push("human");

  const mixYaml = Object.entries(mixCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `  ${k}: ${v.toFixed(3)}`)
    .join("\n");

  const avgConf =
    record.shots.length > 0
      ? record.shots.reduce((a, s) => a + s.topVisualFamilyConfidence, 0) / record.shots.length
      : 0.5;

  const timelineLines = record.shots.map((s) => {
    const id = String(s.index).padStart(2, "0");
    const ocrSummary = s.ocrItems.map((o) => o.text).join(" ").slice(0, 48);
    const segs = [
      `#${id} ${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}`,
      `camera ${s.cameraMove}`,
      ...(s.transitionIn !== "cut" ? [`transition ${s.transitionIn}`] : []),
      ...(ocrSummary ? [`overlay ${ocrSummary.replace(/\|/g, "/")}`] : []),
      `made~ ${s.topVisualFamily} ${Math.round(s.topVisualFamilyConfidence * 100)}% (rea:${s.reaBaseLabel})`,
      `flag ${s.epistemicStatus}`,
    ];
    return segs.join(" | ");
  });

  const axesLines: string[] = [];
  if (record.classification) {
    for (const [axKey, axVal] of Object.entries(record.classification.axes)) {
      const joined = axVal.labels
        .map((l) => `${l.labelEn} [${l.epistemicStatus}${l.confidence !== null ? ` ${Math.round(l.confidence * 100)}%` : ""}]`)
        .join(", ");
      axesLines.push(`- **${axKey}**: ${joined}`);
    }
  }

  const recipeLines: string[] = [];
  if (record.recipe) {
    recipeLines.push(`- **Summary**: ${record.recipe.providerNeutralSummary}`);
    recipeLines.push(`- **Must Remain Consistent**: ${record.recipe.mustRemainConsistent.join(" · ")}`);
    recipeLines.push(`- **May Vary Freely**: ${record.recipe.mayVaryFreely.join(" · ")}`);
    recipeLines.push(
      `- **Muse Feasibility**: ${record.recipe.museFeasibility.score0to100}/100 (${record.recipe.museFeasibility.verdict})`,
    );
  }

  return [
    "---",
    "videomd: 1",
    `name: ${slug}`,
    `description: "${record.title.replace(/"/g, "'")} — MoonReel Video Intelligence Studio breakdown"`,
    "source:",
    `  file: "${(record.mediaInfo?.filename ?? record.title).replace(/"/g, "'")}"`,
    `  sha256: ${record.sha256}`,
    `  duration: ${totalDur.toFixed(3)}`,
    `  size: ${record.mediaInfo?.width ?? 1080}x${record.mediaInfo?.height ?? 1920}`,
    `  fps: ${record.mediaInfo?.fps ?? 24}`,
    `  aspect: "${record.mediaInfo?.aspectRatio ?? "9:16"}"`,
    `shots: ${record.shots.length}`,
    "lang: en",
    "made_mix:",
    mixYaml || "  unknown: 1.000",
    `confidence: ${avgConf.toFixed(3)}`,
    `readers: [${readers.join(", ")}]`,
    "generator:",
    "  name: moonreel-video-intelligence-rea-adapter",
    '  version: "2.0.0"',
    "---",
    "",
    `# ${record.title}`,
    "",
    `**Epistemic Policy**: Keys ending in \`~\` are probabilistic tool inferences (\`INFERRED\`); keys without \`~\` are directly \`OBSERVED\` or \`MEASURED\`, or explicitly \`USER_CONFIRMED\`. Original model, prompt, or authoring software certainty is never claimed without embedded container provenance.`,
    "",
    "## 13-Axis Genre & Visual Intelligence",
    "",
    ...(axesLines.length ? axesLines : ["- Classification pending"]),
    "",
    "## Shot Timeline (`videomd-timeline`)",
    "",
    "```videomd-timeline",
    ...timelineLines,
    "```",
    "",
    "## Reusable Provider-Neutral Production Recipe",
    "",
    ...(recipeLines.length ? recipeLines : ["- Recipe pending"]),
    "",
  ].join("\n");
}
