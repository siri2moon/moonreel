/**
 * Multiple-Reference Comparative Learning Engine (Section 7)
 *
 * When 2+ analyzed reference videos are supplied:
 *  - Evaluates each independent analysis record
 *  - Identifies invariant/common characteristics (>= 70% agreement or low CV)
 *  - Identifies variable characteristics (creative degrees of freedom)
 *  - Detects statistical & categorical outliers (MAD / IQR z-score)
 *  - Proposes shared genre rules while preserving substyle clusters
 *  - Never overwrites an approved template automatically
 */
import { randomUUID } from "node:crypto";
import { TAXONOMY_AXES, type MultiReferenceStudyRecord, type ReferenceAnalysisRecord } from "./schema";

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function buildMultiReferenceComparativeStudy(
  records: ReferenceAnalysisRecord[],
  studyTitle?: string,
): MultiReferenceStudyRecord {
  const ready = records.filter((r) => r.status === "ready" && r.classification && r.recipe);
  if (ready.length < 2) {
    throw new Error("At least 2 completed reference analyses are required for comparative learning.");
  }

  const n = ready.length;
  const commonCharacteristics: MultiReferenceStudyRecord["commonCharacteristics"] = [];
  const variableCharacteristics: MultiReferenceStudyRecord["variableCharacteristics"] = [];
  const dominantAxes: Record<string, string[]> = {};

  // 1. Compare all 13 taxonomy axes across the cohort
  for (const axis of TAXONOMY_AXES) {
    const counts = new Map<string, { labelEn: string; count: number }>();
    for (const rec of ready) {
      const seenInRec = new Set<string>();
      for (const lbl of rec.classification!.axes[axis].labels) {
        if (lbl.slug === "unknown" || seenInRec.has(lbl.slug)) continue;
        seenInRec.add(lbl.slug);
        const prev = counts.get(lbl.slug);
        counts.set(lbl.slug, { labelEn: lbl.labelEn, count: (prev?.count ?? 0) + 1 });
      }
    }
    const ranked = Array.from(counts.entries()).sort((a, b) => b[1].count - a[1].count);
    const shared = ranked.filter(([, v]) => v.count / n >= 0.66);
    if (shared.length > 0) {
      dominantAxes[axis] = shared.map(([slug]) => slug);
      for (const [, info] of shared) {
        commonCharacteristics.push({
          dimension: axis,
          sharedRule: `${info.labelEn} (${info.count}/${n} references)`,
          agreementRatio: Number((info.count / n).toFixed(3)),
          epistemicStatus: "INFERRED",
        });
      }
    } else if (ranked.length > 0) {
      variableCharacteristics.push({
        dimension: axis,
        observedRange: ranked.map(([, v]) => `${v.labelEn} (${v.count}/${n})`).join(", "),
        recommendation: `Keep ${axis} configurable per episode or substyle rather than locking globally.`,
      });
    }
  }

  // 2. Compare quantitative rhythm & audio metrics + detect outliers via Median Absolute Deviation (MAD)
  const medianShotArr = ready.map((r) => r.recipe!.shotDurationDistribution.medianSec);
  const cpmArr = ready.map((r) => r.recipe!.shotDurationDistribution.cutsPerMinute);
  const voiceArr = ready.map((r) => r.recipe!.narrationAndSoundDesign.voiceCoverageRatio);

  const medShotCohort = median(medianShotArr);
  const cpmCohort = median(cpmArr);
  const voiceCohort = median(voiceArr);

  const madShot = Math.max(0.35, median(medianShotArr.map((x) => Math.abs(x - medShotCohort))));
  const madCpm = Math.max(3.0, median(cpmArr.map((x) => Math.abs(x - cpmCohort))));

  const outliers: MultiReferenceStudyRecord["outliers"] = [];
  for (let i = 0; i < ready.length; i++) {
    const rec = ready[i];
    const sMed = medianShotArr[i];
    const cpm = cpmArr[i];
    const fam = rec.classification!.visualProductionFamilies[0]?.slug ?? "unknown";

    if (Math.abs(sMed - medShotCohort) > 2.6 * madShot && n >= 3) {
      outliers.push({
        referenceId: rec.id,
        referenceTitle: rec.title,
        metric: "medianShotSeconds",
        observedValue: `${sMed.toFixed(2)}s`,
        cohortMedianValue: `${medShotCohort.toFixed(2)}s`,
        reason: `Median shot duration deviates by ${(Math.abs(sMed - medShotCohort) / madShot).toFixed(1)}x MAD from cohort pacing.`,
      });
    }
    if (Math.abs(cpm - cpmCohort) > 2.6 * madCpm && n >= 3) {
      outliers.push({
        referenceId: rec.id,
        referenceTitle: rec.title,
        metric: "cutsPerMinute",
        observedValue: `${cpm.toFixed(1)} cuts/min`,
        cohortMedianValue: `${cpmCohort.toFixed(1)} cuts/min`,
        reason: `Cutting frequency is a statistical outlier relative to the cohort.`,
      });
    }

    // Visual family minority outlier when n >= 3 and everybody else agrees
    if (n >= 3) {
      const sameFamCount = ready.filter(
        (other) => (other.classification!.visualProductionFamilies[0]?.slug ?? "unknown") === fam,
      ).length;
      if (sameFamCount === 1) {
        const majorityFam = ready.find((other) => other.id !== rec.id)?.classification!.visualProductionFamilies[0]?.labelEn ?? "cohort";
        const majorityCount = ready.filter(
          (other) =>
            other.classification!.visualProductionFamilies[0]?.labelEn === majorityFam,
        ).length;
        if (majorityCount >= n - 1) {
          outliers.push({
            referenceId: rec.id,
            referenceTitle: rec.title,
            metric: "visualProductionFamily",
            observedValue: fam,
            cohortMedianValue: majorityFam,
            reason: `Single reference uses ${fam} while ${majorityCount}/${n} references use ${majorityFam}.`,
          });
        }
      }
    }
  }

  const minMedShot = Math.min(...medianShotArr);
  const maxMedShot = Math.max(...medianShotArr);
  if (maxMedShot - minMedShot <= Math.max(1.5, medShotCohort * 0.45)) {
    commonCharacteristics.push({
      dimension: "shotDurationCadence",
      sharedRule: `Tight median shot duration around ${medShotCohort.toFixed(2)}s (${minMedShot.toFixed(2)}s–${maxMedShot.toFixed(2)}s)`,
      agreementRatio: 0.9,
      epistemicStatus: "MEASURED",
    });
  } else {
    variableCharacteristics.push({
      dimension: "shotDurationCadence",
      observedRange: `${minMedShot.toFixed(2)}s to ${maxMedShot.toFixed(2)}s median shot length`,
      recommendation: "Allow flexible pacing dial per episode intensity.",
    });
  }

  // 3. Preserve substyle clusters by primary visualProductionFamily + aspectRatio + colorTemperature
  const substyleGroups = new Map<string, ReferenceAnalysisRecord[]>();
  for (const rec of ready) {
    const fam = rec.classification!.visualProductionFamilies[0]?.slug ?? "unknown";
    const ar = rec.mediaInfo?.aspectRatio ?? "9:16";
    const temp = rec.recipe!.colorAndLightingPatterns.colorTemperature;
    const key = `${fam}__${ar}__${temp}`;
    const arr = substyleGroups.get(key) ?? [];
    arr.push(rec);
    substyleGroups.set(key, arr);
  }

  const preservedSubstyles: MultiReferenceStudyRecord["preservedSubstyles"] = Array.from(substyleGroups.entries()).map(
    ([key, group]) => {
      const [fam, ar, temp] = key.split("__");
      const famLabelEn = group[0].classification!.visualProductionFamilies[0]?.labelEn ?? fam;
      const famLabelVi = group[0].classification!.visualProductionFamilies[0]?.labelVi ?? fam;
      const groupMedShot = median(group.map((g) => g.recipe!.shotDurationDistribution.medianSec));
      return {
        substyleSlug: key.replace(/__/g, "-"),
        labelEn: `${famLabelEn} · ${ar} (${temp})`,
        labelVi: `${famLabelVi} · ${ar} (${temp})`,
        memberReferenceIds: group.map((g) => g.id),
        distinguishingTraits: [
          `Framing ${ar}, color temperature ${temp}`,
          `Substyle median shot duration: ${groupMedShot.toFixed(2)}s`,
          `Muse feasibility median: ${Math.round(median(group.map((g) => g.recipe!.museFeasibility.score0to100)))}/100`,
        ],
      };
    },
  );

  const sortedShotMeds = [...medianShotArr].sort((a, b) => a - b);
  const sortedCpms = [...cpmArr].sort((a, b) => a - b);

  return {
    id: randomUUID(),
    title: studyTitle?.trim() || `Comparative Study (${n} references)`,
    referenceIds: ready.map((r) => r.id),
    commonCharacteristics,
    variableCharacteristics,
    outliers,
    proposedSharedGenreRules: {
      dominantAxes,
      targetShotDurationWindowSec: [
        Number(Math.max(0.4, sortedShotMeds[0] * 0.85).toFixed(2)),
        Number((sortedShotMeds[sortedShotMeds.length - 1] * 1.15).toFixed(2)),
      ],
      targetCutsPerMinuteRange: [
        Number(sortedCpms[0].toFixed(1)),
        Number(sortedCpms[sortedCpms.length - 1].toFixed(1)),
      ],
      sharedInvariants: [
        ...commonCharacteristics.slice(0, 6).map((c) => `${c.dimension}: ${c.sharedRule}`),
        `Target voiceover density ~${Math.round(voiceCohort * 100)}% and master loudness -14 LUFS.`,
      ],
      flexibleSlots: [
        ...variableCharacteristics.slice(0, 5).map((v) => `${v.dimension} (${v.observedRange})`),
        "Original characters, storyline, script dialogue, and soundtrack.",
      ],
    },
    preservedSubstyles,
    createdAt: new Date().toISOString(),
  };
}
