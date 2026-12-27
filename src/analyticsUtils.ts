import type { Performer, Rating, Scene, Session } from "./types";

export type AnalyticsWeightMode = "appearances" | "unique";

export type CategoricalBucket = {
  label: string;
  count: number;
  percentOfAvailable: number;
};

export type CategoricalSummary = {
  field: string;
  title: string;
  totalObservations: number;
  availableCount: number;
  missingCount: number;
  missingPercent: number;
  buckets: CategoricalBucket[];
};

export type HistogramBin = {
  range: string;
  count: number;
};

export type NumericSummary = {
  field: string;
  title: string;
  unit: string;
  totalObservations: number;
  availableCount: number;
  missingCount: number;
  missingPercent: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  distribution: HistogramBin[];
};

export type ScenePerformanceRow = {
  sceneId: string;
  title: string;
  studioId: string;
  performerNames: string[];
  watchedCount: number;
  activityCount: number;
  averageRating: number | null;
  ratingCount: number;
};

export type PerformerPerformanceRow = {
  performerId: string;
  name: string;
  performerType: string;
  watchedAppearances: number;
  activityAppearances: number;
  uniqueSceneCount: number;
  missingFieldCount: number;
};

export type BodyModelAggregate = {
  contributingAppearances: number;
  uniquePerformers: number;
  parameters: {
    heightCm: NumericSummary;
    weightKg: NumericSummary;
    bustCm: NumericSummary;
    waistCm: NumericSummary;
    hipsCm: NumericSummary;
  };
};

export type AnalyticsReport = {
  totalSessions: number;
  totalActivitySessions: number;
  totalPerformerAppearances: number;
  uniqueObservedPerformers: number;
  cataloguedPerformers: number;
  cataloguedScenes: number;
  averageSceneRating: number | null;
  sceneRows: ScenePerformanceRow[];
  performerRows: PerformerPerformanceRow[];
  categorical: {
    appearances: CategoricalSummary[];
    unique: CategoricalSummary[];
  };
  numerical: {
    appearances: NumericSummary[];
    unique: NumericSummary[];
  };
  bodyModelAggregate: BodyModelAggregate;
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function computeMedian(sorted: number[]): number | null {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildHistogram(values: number[], bins = 6): HistogramBin[] {
  if (!values.length) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) {
    return [{ range: `${round1(min)}`, count: values.length }];
  }
  const bucketCount = Math.min(bins, Math.max(2, new Set(values).size));
  const width = (max - min) / bucketCount;
  const counts = Array.from({ length: bucketCount }, () => 0);
  for (const v of values) {
    const rawIdx = Math.floor((v - min) / width);
    const idx = Math.min(bucketCount - 1, Math.max(0, rawIdx));
    counts[idx] += 1;
  }
  return counts.map((count, i) => {
    const low = round1(min + i * width);
    const high = round1(min + (i + 1) * width);
    return { range: `${low}–${high}`, count };
  });
}

function summarizeCategorical(
  field: string,
  title: string,
  observations: Performer[],
  getter: (p: Performer) => string | null | undefined
): CategoricalSummary {
  const total = observations.length;
  const counts = new Map<string, number>();
  let available = 0;

  for (const p of observations) {
    const raw = getter(p);
    const cleaned = typeof raw === "string" ? raw.trim() : "";
    if (!cleaned) continue;
    available += 1;
    counts.set(cleaned, (counts.get(cleaned) || 0) + 1);
  }

  const missing = total - available;
  const buckets: CategoricalBucket[] = [...counts.entries()]
    .map(([label, count]) => ({
      label,
      count,
      percentOfAvailable: available > 0 ? round1((count / available) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    field,
    title,
    totalObservations: total,
    availableCount: available,
    missingCount: missing,
    missingPercent: total > 0 ? round1((missing / total) * 100) : 0,
    buckets,
  };
}

function summarizeNumeric(
  field: string,
  title: string,
  unit: string,
  observations: Performer[],
  getter: (p: Performer) => number | null | undefined
): NumericSummary {
  const total = observations.length;
  const values: number[] = [];

  for (const p of observations) {
    const v = getter(p);
    if (typeof v === "number" && Number.isFinite(v)) {
      values.push(v);
    }
  }

  const available = values.length;
  const missing = total - available;
  const sorted = [...values].sort((a, b) => a - b);
  const mean = available > 0
    ? round1(values.reduce((acc, n) => acc + n, 0) / available)
    : null;
  const medianVal = computeMedian(sorted);

  return {
    field,
    title,
    unit,
    totalObservations: total,
    availableCount: available,
    missingCount: missing,
    missingPercent: total > 0 ? round1((missing / total) * 100) : 0,
    mean,
    median: medianVal === null ? null : round1(medianVal),
    min: sorted.length ? round1(sorted[0]) : null,
    max: sorted.length ? round1(sorted[sorted.length - 1]) : null,
    distribution: buildHistogram(sorted),
  };
}

function buildCategoricalSuite(observations: Performer[]): CategoricalSummary[] {
  const nonMale = observations.filter(p => p.performerType !== "male");
  return [
    summarizeCategorical("cupSize", "Cup size", nonMale, p => p.cupSize),
    summarizeCategorical("breastType", "Breast type", nonMale, p => p.breastType),
    summarizeCategorical("breastSizeCategory", "Breast size category", nonMale, p => p.breastSizeCategory),
    summarizeCategorical("hairColor", "Hair colour", nonMale, p => p.hairColor),
    summarizeCategorical("eyeColor", "Eye colour", nonMale, p => p.eyeColor),
    summarizeCategorical("nationality", "Nationality", observations, p => p.nationality),
    summarizeCategorical("ethnicity", "Ethnicity", observations, p => p.ethnicity),
  ];
}

function buildNumericSuite(observations: Performer[]): NumericSummary[] {
  const nonMale = observations.filter(p => p.performerType !== "male");
  const maleObservations = observations.filter(p => p.performerType === "male");
  return [
    summarizeNumeric("heightCm", "Height", "cm", nonMale, p => p.heightCm),
    summarizeNumeric("weightKg", "Weight", "kg", nonMale, p => p.weightKg),
    summarizeNumeric("bustCm", "Bust", "cm", nonMale, p => p.bustCm),
    summarizeNumeric("waistCm", "Waist", "cm", nonMale, p => p.waistCm),
    summarizeNumeric("hipsCm", "Hips", "cm", nonMale, p => p.hipsCm),
    summarizeNumeric("penisLengthCm", "Published length (male profiles)", "cm", maleObservations, p => p.penisLengthCm),
  ];
}

/**
 * Pure, reactive analytics aggregation strictly scoped to viewing sessions:
 * - Each viewing session linked to a scene contributes +1 watch count to the scene
 *   and +1 appearance to every unique canonical performer credited on that scene.
 * - Each session with masturbated=true contributes +1 activity count to both the
 *   scene and every unique canonical performer credited on that scene.
 * - Appearance-weighted stats and unique-performer stats are computed separately.
 * - Categorical labels are never converted into numbers.
 * - Missing values are never fabricated or imputed.
 */
export function buildAnalyticsReport(
  sessions: Session[],
  ratings: Rating[],
  scenes: Scene[],
  performers: Performer[]
): AnalyticsReport {
  const sceneById = new Map(scenes.map(s => [s.id, s]));
  const performerById = new Map(performers.map(p => [p.id, p]));

  const sceneWatched = new Map<string, number>();
  const sceneActivity = new Map<string, number>();
  const perfWatched = new Map<string, number>();
  const perfActivity = new Map<string, number>();
  const appearanceObservations: Performer[] = [];
  const observedPerformerIds = new Set<string>();

  let totalActivitySessions = 0;

  for (const session of sessions) {
    if (session.masturbated) totalActivitySessions += 1;
    if (!session.sceneId) continue;
    const scene = sceneById.get(session.sceneId);
    if (!scene) continue;

    sceneWatched.set(scene.id, (sceneWatched.get(scene.id) || 0) + 1);
    if (session.masturbated) {
      sceneActivity.set(scene.id, (sceneActivity.get(scene.id) || 0) + 1);
    }

    const uniqueCreditedIds = new Set(scene.performerIds || []);
    for (const pid of uniqueCreditedIds) {
      const perf = performerById.get(pid);
      if (!perf) continue;
      observedPerformerIds.add(perf.id);
      appearanceObservations.push(perf);
      perfWatched.set(perf.id, (perfWatched.get(perf.id) || 0) + 1);
      if (session.masturbated) {
        perfActivity.set(perf.id, (perfActivity.get(perf.id) || 0) + 1);
      }
    }
  }

  const uniqueObservedList = [...observedPerformerIds]
    .map(id => performerById.get(id))
    .filter((p): p is Performer => Boolean(p));

  // Ratings summary per scene
  const ratingsByScene = new Map<string, number[]>();
  for (const r of ratings) {
    if (typeof r.overall !== "number" || !Number.isFinite(r.overall)) continue;
    const list = ratingsByScene.get(r.sceneId) || [];
    list.push(r.overall);
    ratingsByScene.set(r.sceneId, list);
  }

  const sceneRows: ScenePerformanceRow[] = scenes
    .map(scene => {
      const rList = ratingsByScene.get(scene.id) || [];
      const avg = rList.length ? round1(rList.reduce((a, b) => a + b, 0) / rList.length) : null;
      return {
        sceneId: scene.id,
        title: scene.title,
        studioId: scene.studioId,
        performerNames: [...new Set(scene.performerIds || [])]
          .map(pid => performerById.get(pid)?.name)
          .filter((n): n is string => Boolean(n)),
        watchedCount: sceneWatched.get(scene.id) || 0,
        activityCount: sceneActivity.get(scene.id) || 0,
        averageRating: avg,
        ratingCount: rList.length,
      };
    })
    .sort((a, b) => b.watchedCount - a.watchedCount || b.activityCount - a.activityCount || a.title.localeCompare(b.title));

  // Linked scenes per performer
  const scenesPerPerformer = new Map<string, number>();
  for (const scene of scenes) {
    for (const pid of new Set(scene.performerIds || [])) {
      if (performerById.has(pid)) {
        scenesPerPerformer.set(pid, (scenesPerPerformer.get(pid) || 0) + 1);
      }
    }
  }

  const performerRows: PerformerPerformanceRow[] = performers
    .map(perf => ({
      performerId: perf.id,
      name: perf.name,
      performerType: perf.performerType || "unknown",
      watchedAppearances: perfWatched.get(perf.id) || 0,
      activityAppearances: perfActivity.get(perf.id) || 0,
      uniqueSceneCount: scenesPerPerformer.get(perf.id) || 0,
      missingFieldCount: (perf.missingFields || []).length,
    }))
    .sort(
      (a, b) =>
        b.watchedAppearances - a.watchedAppearances
        || b.activityAppearances - a.activityAppearances
        || b.uniqueSceneCount - a.uniqueSceneCount
        || a.name.localeCompare(b.name)
    );

  const validRatings = ratings.filter(r => typeof r.overall === "number" && Number.isFinite(r.overall));
  const averageSceneRating = validRatings.length
    ? round1(validRatings.reduce((acc, r) => acc + r.overall, 0) / validRatings.length)
    : null;

  // Body model aggregate strictly uses appearance-weighted female/unknown observations (never male penis_length).
  const bodyModelObservations = appearanceObservations.filter(p => p.performerType !== "male");
  const bodyModelUniqueIds = new Set(bodyModelObservations.map(p => p.id));

  return {
    totalSessions: sessions.length,
    totalActivitySessions,
    totalPerformerAppearances: appearanceObservations.length,
    uniqueObservedPerformers: uniqueObservedList.length,
    cataloguedPerformers: performers.length,
    cataloguedScenes: scenes.length,
    averageSceneRating,
    sceneRows,
    performerRows,
    categorical: {
      appearances: buildCategoricalSuite(appearanceObservations),
      unique: buildCategoricalSuite(uniqueObservedList),
    },
    numerical: {
      appearances: buildNumericSuite(appearanceObservations),
      unique: buildNumericSuite(uniqueObservedList),
    },
    bodyModelAggregate: {
      contributingAppearances: bodyModelObservations.length,
      uniquePerformers: bodyModelUniqueIds.size,
      parameters: {
        heightCm: summarizeNumeric("heightCm", "Height", "cm", bodyModelObservations, p => p.heightCm),
        weightKg: summarizeNumeric("weightKg", "Weight", "kg", bodyModelObservations, p => p.weightKg),
        bustCm: summarizeNumeric("bustCm", "Bust", "cm", bodyModelObservations, p => p.bustCm),
        waistCm: summarizeNumeric("waistCm", "Waist", "cm", bodyModelObservations, p => p.waistCm),
        hipsCm: summarizeNumeric("hipsCm", "Hips", "cm", bodyModelObservations, p => p.hipsCm),
      },
    },
  };
}
