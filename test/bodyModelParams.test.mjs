import assert from "node:assert/strict";
import test from "node:test";
import { computeMannequinParams } from "../src/bodyModelParams.ts";

const makeParam = (mean, availableCount, totalObservations) => ({
  field: "x",
  title: "x",
  unit: "cm",
  totalObservations,
  availableCount,
  missingCount: totalObservations - availableCount,
  missingPercent: totalObservations > 0 ? Math.round(((totalObservations - availableCount) / totalObservations) * 1000) / 10 : 0,
  mean,
  median: mean,
  min: mean,
  max: mean,
  distribution: [],
});

test("returns hasAnyMeasurement=false when no real measurements exist", () => {
  const params = computeMannequinParams({
    contributingAppearances: 0,
    uniquePerformers: 0,
    parameters: {
      heightCm: makeParam(null, 0, 0),
      weightKg: makeParam(null, 0, 0),
      bustCm: makeParam(null, 0, 0),
      waistCm: makeParam(null, 0, 0),
      hipsCm: makeParam(null, 0, 0),
    },
  });
  assert.equal(params.hasAnyMeasurement, false);
  assert.ok(params.dimensions.every(d => d.measured === false && d.mean === null));
});

test("marks only available parameters as measured and never fabricates missing values", () => {
  const params = computeMannequinParams({
    contributingAppearances: 4,
    uniquePerformers: 2,
    parameters: {
      heightCm: makeParam(160, 4, 4),
      weightKg: makeParam(null, 0, 4),
      bustCm: makeParam(84, 3, 4),
      waistCm: makeParam(60, 3, 4),
      hipsCm: makeParam(null, 0, 4),
    },
  });
  assert.equal(params.hasAnyMeasurement, true);
  assert.equal(params.contributingAppearances, 4);
  assert.equal(params.uniquePerformers, 2);
  assert.equal(params.totalHeightM, 1.6);
  // Without weight, limbScale stays neutral 1.0
  assert.equal(params.limbScale, 1.0);
  const byKey = new Map(params.dimensions.map(d => [d.key, d]));
  assert.equal(byKey.get("heightCm").measured, true);
  assert.equal(byKey.get("weightKg").measured, false);
  assert.equal(byKey.get("weightKg").mean, null);
  assert.equal(byKey.get("hipsCm").measured, false);
  assert.equal(byKey.get("hipsCm").missingPercent, 100);
});
