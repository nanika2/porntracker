import type { BodyModelAggregate } from "./analyticsUtils";

/**
 * Neutral architectural mannequin proportions (in meters) used ONLY as visual
 * scaffolding for unmeasured dimensions. Every dimension clearly reports
 * whether it came from real appearance-weighted data or is a neutral placeholder.
 */
const NEUTRAL_HEIGHT_CM = 165;
const NEUTRAL_BUST_CM = 88;
const NEUTRAL_WAIST_CM = 68;
const NEUTRAL_HIPS_CM = 94;

export type ParametricDimensionStatus = {
  key: "heightCm" | "weightKg" | "bustCm" | "waistCm" | "hipsCm";
  label: string;
  unit: string;
  mean: number | null;
  availableCount: number;
  totalObservations: number;
  missingPercent: number;
  measured: boolean;
};

export type MannequinGeometryParams = {
  hasAnyMeasurement: boolean;
  contributingAppearances: number;
  uniquePerformers: number;
  totalHeightM: number;
  /** Torso radius at each normalized vertical band (from bottom of pelvis to neck base). */
  hipRadiusM: number;
  waistRadiusM: number;
  bustRadiusM: number;
  shoulderRadiusM: number;
  /** Subtle limb fullness scalar derived ONLY if weight & height are both measured. */
  limbScale: number;
  dimensions: ParametricDimensionStatus[];
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Approximate elliptical torso cross-section radius from circumference (cm -> m).
 * Uses a mild width/depth aspect factor (1.22) so the neutral mannequin reads as
 * a balanced 3D silhouette rather than a rigid cylinder.
 */
function circumferenceToRadiusM(circumferenceCm: number, aspectFactor = 1.22): number {
  const circumferenceM = circumferenceCm / 100;
  // Ramanujan-inspired quick radius scaling for a smooth neutral lathe profile
  return clamp((circumferenceM / (2 * Math.PI)) * (1 / Math.sqrt(aspectFactor)), 0.06, 0.35);
}

/**
 * Convert appearance-weighted aggregate measurements into standardized parametric
 * mannequin parameters. Never fabricates missing numeric values in status output.
 */
export function computeMannequinParams(aggregate: BodyModelAggregate): MannequinGeometryParams {
  const { heightCm, weightKg, bustCm, waistCm, hipsCm } = aggregate.parameters;

  const dimensions: ParametricDimensionStatus[] = [
    {
      key: "heightCm",
      label: "Height",
      unit: "cm",
      mean: heightCm.mean,
      availableCount: heightCm.availableCount,
      totalObservations: heightCm.totalObservations,
      missingPercent: heightCm.missingPercent,
      measured: heightCm.availableCount > 0 && heightCm.mean !== null,
    },
    {
      key: "weightKg",
      label: "Weight",
      unit: "kg",
      mean: weightKg.mean,
      availableCount: weightKg.availableCount,
      totalObservations: weightKg.totalObservations,
      missingPercent: weightKg.missingPercent,
      measured: weightKg.availableCount > 0 && weightKg.mean !== null,
    },
    {
      key: "bustCm",
      label: "Bust",
      unit: "cm",
      mean: bustCm.mean,
      availableCount: bustCm.availableCount,
      totalObservations: bustCm.totalObservations,
      missingPercent: bustCm.missingPercent,
      measured: bustCm.availableCount > 0 && bustCm.mean !== null,
    },
    {
      key: "waistCm",
      label: "Waist",
      unit: "cm",
      mean: waistCm.mean,
      availableCount: waistCm.availableCount,
      totalObservations: waistCm.totalObservations,
      missingPercent: waistCm.missingPercent,
      measured: waistCm.availableCount > 0 && waistCm.mean !== null,
    },
    {
      key: "hipsCm",
      label: "Hips",
      unit: "cm",
      mean: hipsCm.mean,
      availableCount: hipsCm.availableCount,
      totalObservations: hipsCm.totalObservations,
      missingPercent: hipsCm.missingPercent,
      measured: hipsCm.availableCount > 0 && hipsCm.mean !== null,
    },
  ];

  const hasAnyMeasurement = dimensions.some(d => d.measured);

  const effectiveHeightCm = heightCm.mean !== null ? clamp(heightCm.mean, 120, 215) : NEUTRAL_HEIGHT_CM;
  const effectiveBustCm = bustCm.mean !== null ? clamp(bustCm.mean, 60, 140) : NEUTRAL_BUST_CM;
  const effectiveWaistCm = waistCm.mean !== null ? clamp(waistCm.mean, 45, 130) : NEUTRAL_WAIST_CM;
  const effectiveHipsCm = hipsCm.mean !== null ? clamp(hipsCm.mean, 65, 150) : NEUTRAL_HIPS_CM;

  const bustRadiusM = circumferenceToRadiusM(effectiveBustCm);
  const waistRadiusM = circumferenceToRadiusM(effectiveWaistCm);
  const hipRadiusM = circumferenceToRadiusM(effectiveHipsCm);
  const shoulderRadiusM = clamp(Math.max(bustRadiusM * 1.12, 0.14), 0.12, 0.28);

  // Subtle limb fullness adjustment only when both weight and height are genuinely measured.
  let limbScale = 1.0;
  if (weightKg.mean !== null && heightCm.mean !== null && heightCm.mean > 0) {
    const heightM = heightCm.mean / 100;
    const bmi = weightKg.mean / (heightM * heightM);
    limbScale = clamp(Math.sqrt(bmi / 21.5), 0.8, 1.35);
  }

  return {
    hasAnyMeasurement,
    contributingAppearances: aggregate.contributingAppearances,
    uniquePerformers: aggregate.uniquePerformers,
    totalHeightM: effectiveHeightCm / 100,
    hipRadiusM,
    waistRadiusM,
    bustRadiusM,
    shoulderRadiusM,
    limbScale,
    dimensions,
  };
}
