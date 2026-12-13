/**
 * 5-Level Deterministic Inheritance, Non-Destructive Hybrid Style Composition,
 * Explicit Conflict Detection/Rejection & 16-Layer Version Diffing (Section 4 & 6).
 *
 * Hierarchy:
 *   1. Genre Template
 *   2. Subgenre Template
 *   3. Style Template (+ Primary Style Preset + Optional Hybrid Secondary Style Preset)
 *   4. Channel Profile (Niche DNA Profile)
 *   5. Project Overrides
 */
import {
  DNA_16_LAYER_KEYS,
  sixteenLayerVideoDnaSchema,
  type DnaLayerKey,
  type NicheChannelDnaProfile,
  type ProjectDnaOverrides,
  type ReusableStylePresetPayload,
  type SixteenLayerVideoDna,
} from "./schema";

export interface InheritanceConflict {
  code:
    | "PROHIBITED_CHARACTERISTIC_VIOLATION"
    | "REQUIRED_RULE_CONTRADICTION"
    | "CAMERA_LOCK_CONFLICT"
    | "CHAIN_LIMIT_CONFLICT"
    | "PROVIDER_CAPABILITY_CONFLICT";
  layer: DnaLayerKey;
  sourceLevel: "genre" | "subgenre" | "style" | "channel_niche" | "project_override";
  message: string;
  blocking: boolean;
}

export class DnaInheritanceConflictError extends Error {
  public readonly conflicts: InheritanceConflict[];
  constructor(conflicts: InheritanceConflict[]) {
    super(
      `Incompatible Video DNA inheritance rules (${conflicts.length}): ${conflicts.map((c) => c.message).join(" | ")}`,
    );
    this.name = "DnaInheritanceConflictError";
    this.conflicts = conflicts;
  }
}

/**
 * Composes two reusable visual style presets into a hybrid overlay WITHOUT mutating
 * either parent preset definition (Section 4).
 */
export function composeHybridStylePresets(
  primary: ReusableStylePresetPayload,
  secondary: ReusableStylePresetPayload,
  blendRatio = 0.5,
): ReusableStylePresetPayload {
  const r = Math.max(0.1, Math.min(0.9, blendRatio));
  const mergedPalette = Array.from(
    new Set([
      ...primary.previewPaletteHexes.slice(0, Math.max(1, Math.round(4 * r))),
      ...secondary.previewPaletteHexes.slice(0, Math.max(1, Math.round(4 * (1 - r)))),
    ]),
  ).slice(0, 6);

  // Detect prohibited collision between the two hybrid parents
  const primaryDescriptor = (primary.visualOverrides.mediumDescriptor ?? primary.visualFamilySlug).toLowerCase();
  const secondaryDescriptor = (secondary.visualOverrides.mediumDescriptor ?? secondary.visualFamilySlug).toLowerCase();

  const mergedMoves = Array.from(
    new Set([
      ...(primary.cameraOverrides.allowedCameraMoves ?? []),
      ...(secondary.cameraOverrides.allowedCameraMoves ?? []),
    ]),
  );

  return {
    visualFamilySlug: primary.visualFamilySlug,
    previewPaletteHexes: mergedPalette.length ? mergedPalette : primary.previewPaletteHexes,
    visualOverrides: {
      ...secondary.visualOverrides,
      ...primary.visualOverrides,
      secondaryHybridFamilySlug: secondary.visualFamilySlug,
      mediumDescriptor: `Hybrid [${Math.round(r * 100)}% ${primaryDescriptor} + ${Math.round((1 - r) * 100)}% ${secondaryDescriptor}]`,
    },
    colorAndLightingOverrides: {
      ...secondary.colorAndLightingOverrides,
      ...primary.colorAndLightingOverrides,
      paletteHexAnchors: mergedPalette,
    },
    cameraOverrides: {
      ...secondary.cameraOverrides,
      ...primary.cameraOverrides,
      ...(mergedMoves.length ? { allowedCameraMoves: mergedMoves } : {}),
      lockedTripodOnly: Boolean(primary.cameraOverrides.lockedTripodOnly && secondary.cameraOverrides.lockedTripodOnly),
    },
    motionOverrides: {
      ...secondary.motionOverrides,
      ...primary.motionOverrides,
    },
    typographyOverrides: {
      ...secondary.typographyOverrides,
      ...primary.typographyOverrides,
    },
    generationOverrides: {
      ...secondary.generationOverrides,
      ...primary.generationOverrides,
    },
    requiredRules: [...primary.requiredRules, ...secondary.requiredRules],
    prohibitedCharacteristics: Array.from(
      new Set(
        [...primary.prohibitedCharacteristics, ...secondary.prohibitedCharacteristics].filter(
          (item) =>
            !primaryDescriptor.includes(item.toLowerCase()) &&
            !secondaryDescriptor.includes(item.toLowerCase()),
        ),
      ),
    ),
  };
}

function mergeTwoDnaLayers(parent: SixteenLayerVideoDna, child: SixteenLayerVideoDna): SixteenLayerVideoDna {
  const next = structuredClone(parent);
  for (const key of DNA_16_LAYER_KEYS) {
    const pLayer = next[key];
    const cLayer = child[key];
    // Child parameters deterministically refine parent parameters; required rules & prohibitions accumulate
    const mergedRulesMap = new Map<string, (typeof pLayer.requiredRules)[number]>();
    for (const r of pLayer.requiredRules) mergedRulesMap.set(r.ruleId, r);
    for (const r of cLayer.requiredRules) mergedRulesMap.set(r.ruleId, r);

    const mergedPrefMap = new Map<string, (typeof pLayer.preferredRules)[number]>();
    for (const r of pLayer.preferredRules) mergedPrefMap.set(r.ruleId, r);
    for (const r of cLayer.preferredRules) mergedPrefMap.set(r.ruleId, r);

    (next[key] as unknown) = {
      requiredRules: Array.from(mergedRulesMap.values()),
      preferredRules: Array.from(mergedPrefMap.values()),
      allowedVariations: Array.from(new Set([...pLayer.allowedVariations, ...cLayer.allowedVariations])),
      prohibitedCharacteristics: Array.from(
        new Set([...pLayer.prohibitedCharacteristics, ...cLayer.prohibitedCharacteristics]),
      ),
      supportingEvidence: [...cLayer.supportingEvidence, ...pLayer.supportingEvidence].slice(0, 12),
      confidence: Number(((pLayer.confidence + cLayer.confidence) / 2).toFixed(3)),
      userOverrides: [...pLayer.userOverrides, ...cLayer.userOverrides],
      providerLimitations: [...pLayer.providerLimitations, ...cLayer.providerLimitations],
      params: {
        ...pLayer.params,
        ...cLayer.params,
      },
    };
  }
  return sixteenLayerVideoDnaSchema.parse(next);
}

export function applyStylePresetOverlay(
  base: SixteenLayerVideoDna,
  preset: ReusableStylePresetPayload,
): SixteenLayerVideoDna {
  const next = structuredClone(base);
  next.visual.params = { ...next.visual.params, ...preset.visualOverrides };
  next.colorAndLighting.params = { ...next.colorAndLighting.params, ...preset.colorAndLightingOverrides };
  next.camera.params = { ...next.camera.params, ...preset.cameraOverrides };
  next.motion.params = { ...next.motion.params, ...preset.motionOverrides };
  next.typography.params = { ...next.typography.params, ...preset.typographyOverrides };
  next.generation.params = { ...next.generation.params, ...preset.generationOverrides };

  next.visual.requiredRules = [
    ...next.visual.requiredRules.filter((r) => !preset.requiredRules.some((pr) => pr.ruleId === r.ruleId)),
    ...preset.requiredRules,
  ];
  next.visual.prohibitedCharacteristics = Array.from(
    new Set([...next.visual.prohibitedCharacteristics, ...preset.prohibitedCharacteristics]),
  );
  return sixteenLayerVideoDnaSchema.parse(next);
}

/**
 * Resolves the full 5-level inheritance chain deterministically:
 *   Genre template -> Subgenre template -> Style template (+ Style Preset / Hybrid) -> Channel Niche -> Project Overrides
 *
 * Detects explicit conflicts across levels and throws `DnaInheritanceConflictError` when
 * `strictRejectConflicts` is true (default for production pinning).
 */
export function resolveInheritedVideoDna(input: {
  genreDna?: SixteenLayerVideoDna | null;
  subgenreDna?: SixteenLayerVideoDna | null;
  styleTemplateDna: SixteenLayerVideoDna;
  primaryStylePreset?: ReusableStylePresetPayload | null;
  secondaryHybridStylePreset?: ReusableStylePresetPayload | null;
  hybridBlendRatio?: number;
  channelNicheProfile?: NicheChannelDnaProfile | null;
  projectOverrides?: ProjectDnaOverrides | null;
  strictRejectConflicts?: boolean;
}): {
  resolved: SixteenLayerVideoDna;
  conflicts: InheritanceConflict[];
  lineageLevelsApplied: string[];
} {
  const conflicts: InheritanceConflict[] = [];
  const lineageLevelsApplied: string[] = [];

  let acc: SixteenLayerVideoDna | null = null;

  if (input.genreDna) {
    acc = structuredClone(input.genreDna);
    lineageLevelsApplied.push("genre_template");
  }
  if (input.subgenreDna) {
    acc = acc ? mergeTwoDnaLayers(acc, input.subgenreDna) : structuredClone(input.subgenreDna);
    lineageLevelsApplied.push("subgenre_template");
  }

  // Check Genre/Subgenre vs Style Template contradictions before merging
  if (acc) {
    if (
      acc.camera.params.lockedTripodOnly &&
      !input.styleTemplateDna.camera.params.lockedTripodOnly &&
      input.styleTemplateDna.camera.params.allowedCameraMoves.some((m) => m !== "static")
    ) {
      conflicts.push({
        code: "CAMERA_LOCK_CONFLICT",
        layer: "camera",
        sourceLevel: "style",
        message: `Parent genre/subgenre locks tripod camera (static only), while style template enables [${input.styleTemplateDna.camera.params.allowedCameraMoves.join(", ")}].`,
        blocking: false,
      });
    }
    acc = mergeTwoDnaLayers(acc, input.styleTemplateDna);
  } else {
    acc = structuredClone(input.styleTemplateDna);
  }
  lineageLevelsApplied.push("style_template");

  // Apply Reusable Visual Style Preset (or non-destructive Hybrid of two presets!)
  if (input.primaryStylePreset) {
    const effectivePreset = input.secondaryHybridStylePreset
      ? composeHybridStylePresets(
          input.primaryStylePreset,
          input.secondaryHybridStylePreset,
          input.hybridBlendRatio ?? 0.5,
        )
      : input.primaryStylePreset;
    acc = applyStylePresetOverlay(acc, effectivePreset);
    lineageLevelsApplied.push(
      input.secondaryHybridStylePreset ? "hybrid_style_presets" : "primary_style_preset",
    );
  }

  // Level 4: Channel Profile (Niche)
  if (input.channelNicheProfile) {
    const ch = input.channelNicheProfile;
    lineageLevelsApplied.push("channel_niche_profile");

    acc.visual.params.aspectRatio = ch.defaultAspectRatio;
    acc.voice.params.defaultLanguage = ch.defaultLanguage;
    acc.generation.params.defaultProviderId = ch.defaultProviderId;
    acc.generation.params.workflowMode = ch.defaultProductionWorkflow;

    // Motion restrictions from Channel Profile
    if (ch.customMotionRestrictions.lockedTripodOnly) {
      acc.camera.params.lockedTripodOnly = true;
      acc.camera.params.allowedCameraMoves = ["static"];
    } else if (ch.customMotionRestrictions.bannedCameraMoves.length > 0) {
      const remaining = acc.camera.params.allowedCameraMoves.filter(
        (m) => !ch.customMotionRestrictions.bannedCameraMoves.includes(m),
      );
      if (remaining.length === 0) {
        conflicts.push({
          code: "CAMERA_LOCK_CONFLICT",
          layer: "camera",
          sourceLevel: "channel_niche",
          message: `Channel bannedCameraMoves [${ch.customMotionRestrictions.bannedCameraMoves.join(", ")}] eliminates all allowed camera moves of the template.`,
          blocking: true,
        });
      } else {
        acc.camera.params.allowedCameraMoves = remaining;
      }
    }

    if (
      ch.customMotionRestrictions.maxOpticalFlow !== null &&
      ch.customMotionRestrictions.maxOpticalFlow < acc.motion.params.targetOpticalFlowRange[0]
    ) {
      conflicts.push({
        code: "REQUIRED_RULE_CONTRADICTION",
        layer: "motion",
        sourceLevel: "channel_niche",
        message: `Channel maxOpticalFlow (${ch.customMotionRestrictions.maxOpticalFlow}) is lower than template minimum optical flow (${acc.motion.params.targetOpticalFlowRange[0]}).`,
        blocking: true,
      });
    }

    acc.editing.params.maxChainedContinuationShots = Math.min(
      acc.editing.params.maxChainedContinuationShots,
      ch.customMotionRestrictions.maxChainedScenes,
    );

    // Quality thresholds from Channel Profile
    acc.quality.params.minDnaAlignmentScore = Math.max(
      acc.quality.params.minDnaAlignmentScore,
      ch.defaultQualityThresholds.minDnaAlignmentScore,
    );
    acc.sound.params.targetIntegratedLufs = ch.defaultQualityThresholds.targetIntegratedLufs;
    acc.sound.params.maxTruePeakDbtp = ch.defaultQualityThresholds.maxTruePeakDbtp;
    acc.typography.params.minContrastRatio = Math.max(
      acc.typography.params.minContrastRatio,
      ch.defaultQualityThresholds.minHookContrastRatio,
    );
    acc.quality.params.requireAntiCloneOriginality =
      acc.quality.params.requireAntiCloneOriginality ||
      ch.defaultQualityThresholds.requireAntiCloneOriginality;
  }

  // Level 5: Project Overrides
  if (input.projectOverrides) {
    const po = input.projectOverrides;
    lineageLevelsApplied.push("project_overrides");

    // Check required rule locks (e.g., locked fixedCanvasHex #F8F6EF vs conflicting override)
    const fixedHexLock = acc.visual.requiredRules.find(
      (r) => r.parameter === "visual.fixedCanvasHex" && r.operator === "eq",
    );
    if (
      fixedHexLock &&
      po.fixedCanvasHexOverride !== undefined &&
      po.fixedCanvasHexOverride !== fixedHexLock.value
    ) {
      conflicts.push({
        code: "REQUIRED_RULE_CONTRADICTION",
        layer: "visual",
        sourceLevel: "project_override",
        message: `Project fixedCanvasHexOverride (${String(po.fixedCanvasHexOverride)}) violates required rule '${fixedHexLock.ruleId}' locking ${String(fixedHexLock.value)}.`,
        blocking: true,
      });
    } else if (po.fixedCanvasHexOverride !== undefined) {
      acc.visual.params.fixedCanvasHex = po.fixedCanvasHexOverride;
    }

    if (po.lockedTripodOverride === false && acc.camera.params.lockedTripodOnly) {
      conflicts.push({
        code: "CAMERA_LOCK_CONFLICT",
        layer: "camera",
        sourceLevel: "project_override",
        message: "Project attempted to disable lockedTripodOnly against template/channel tripod lock.",
        blocking: true,
      });
    } else if (po.lockedTripodOverride === true) {
      acc.camera.params.lockedTripodOnly = true;
      acc.camera.params.allowedCameraMoves = ["static"];
    }

    if (po.aspectRatioOverride) {
      acc.visual.params.aspectRatio = po.aspectRatioOverride;
    }
    if (po.providerIdOverride) {
      acc.generation.params.defaultProviderId = po.providerIdOverride;
    }
    if (po.workflowModeOverride) {
      acc.generation.params.workflowMode = po.workflowModeOverride;
    }
    if (po.captionPolicyOverride) {
      acc.typography.params.captionPolicy = po.captionPolicyOverride;
    }
    if (po.targetDurationSecOverride) {
      acc.timeline.params.targetTotalDurationSecRange = [
        Math.max(4, Number((po.targetDurationSecOverride * 0.85).toFixed(1))),
        Number((po.targetDurationSecOverride * 1.15).toFixed(1)),
      ];
    }
    if (po.customProhibitedCharacteristics.length > 0) {
      acc.content.prohibitedCharacteristics = Array.from(
        new Set([...acc.content.prohibitedCharacteristics, ...po.customProhibitedCharacteristics]),
      );
    }

    // Provider vs Workflow contradiction check
    if (
      acc.generation.params.defaultProviderId === "muse2api" &&
      acc.generation.params.workflowMode === "comfyui_flf2v"
    ) {
      conflicts.push({
        code: "PROVIDER_CAPABILITY_CONFLICT",
        layer: "generation",
        sourceLevel: "project_override",
        message: "Workflow 'comfyui_flf2v' requires external ComfyUI last-frame lock and is incompatible with 'muse2api'.",
        blocking: true,
      });
    }
  }

  const blockingConflicts = conflicts.filter((c) => c.blocking);
  if ((input.strictRejectConflicts ?? true) && blockingConflicts.length > 0) {
    throw new DnaInheritanceConflictError(blockingConflicts);
  }

  return {
    resolved: sixteenLayerVideoDnaSchema.parse(acc),
    conflicts,
    lineageLevelsApplied,
  };
}

export interface DnaLayerDiffEntry {
  layer: DnaLayerKey;
  changedParamKeys: string[];
  addedRequiredRules: string[];
  removedRequiredRules: string[];
  addedProhibitions: string[];
  confidenceDelta: number;
}

/**
 * Computes a deterministic 16-layer structural diff for Version History &
 * Merge Candidate Comparison in the Video DNA Library UI (Section 6 & 8).
 */
export function compareDnaVersions(
  baseDna: SixteenLayerVideoDna,
  candidateDna: SixteenLayerVideoDna,
): {
  identical: boolean;
  changedLayerCount: number;
  layerDiffs: DnaLayerDiffEntry[];
} {
  const layerDiffs: DnaLayerDiffEntry[] = [];
  for (const key of DNA_16_LAYER_KEYS) {
    const a = baseDna[key];
    const b = candidateDna[key];

    const aParams = a.params as Record<string, unknown>;
    const bParams = b.params as Record<string, unknown>;
    const allParamKeys = Array.from(new Set([...Object.keys(aParams), ...Object.keys(bParams)]));
    const changedParamKeys = allParamKeys.filter(
      (pk) => JSON.stringify(aParams[pk]) !== JSON.stringify(bParams[pk]),
    );

    const aRuleIds = new Set(a.requiredRules.map((r) => `${r.ruleId}:${JSON.stringify(r.value)}`));
    const bRuleIds = new Set(b.requiredRules.map((r) => `${r.ruleId}:${JSON.stringify(r.value)}`));
    const addedRequiredRules = b.requiredRules
      .filter((r) => !aRuleIds.has(`${r.ruleId}:${JSON.stringify(r.value)}`))
      .map((r) => r.statement);
    const removedRequiredRules = a.requiredRules
      .filter((r) => !bRuleIds.has(`${r.ruleId}:${JSON.stringify(r.value)}`))
      .map((r) => r.statement);

    const aProh = new Set(a.prohibitedCharacteristics);
    const addedProhibitions = b.prohibitedCharacteristics.filter((p) => !aProh.has(p));
    const confidenceDelta = Number((b.confidence - a.confidence).toFixed(3));

    if (
      changedParamKeys.length > 0 ||
      addedRequiredRules.length > 0 ||
      removedRequiredRules.length > 0 ||
      addedProhibitions.length > 0 ||
      Math.abs(confidenceDelta) >= 0.01
    ) {
      layerDiffs.push({
        layer: key,
        changedParamKeys,
        addedRequiredRules,
        removedRequiredRules,
        addedProhibitions,
        confidenceDelta,
      });
    }
  }

  return {
    identical: layerDiffs.length === 0,
    changedLayerCount: layerDiffs.length,
    layerDiffs,
  };
}
