import assert from "node:assert/strict";
import test from "node:test";
import { buildAnalyticsReport } from "../src/analyticsUtils.ts";

const performers = [
  {
    id: "p-lulu",
    name: "Lulu Chu",
    aliases: "Lulu",
    profileUrl: "",
    notes: "",
    createdAt: "2026-01-01T00:00:00Z",
    performerType: "female",
    heightCm: 155,
    weightKg: 45,
    bustCm: 81,
    waistCm: 58,
    hipsCm: 84,
    cupSize: "A",
    breastType: "natural",
    breastSizeCategory: "Small",
    hairColor: "black",
    eyeColor: "brown",
    nationality: "American",
    ethnicity: "Asian",
    missingFields: [],
  },
  {
    id: "p-b",
    name: "Performer B",
    aliases: "",
    profileUrl: "",
    notes: "",
    createdAt: "2026-01-02T00:00:00Z",
    performerType: "female",
    heightCm: 170,
    weightKg: null,
    bustCm: null,
    waistCm: null,
    hipsCm: null,
    cupSize: "C",
    breastType: "enhanced",
    breastSizeCategory: "Medium",
    hairColor: "blonde",
    eyeColor: null,
    nationality: "Canadian",
    ethnicity: null,
    missingFields: ["weight", "body_measurements", "eye_color", "ethnicity"],
  },
  {
    id: "p-male",
    name: "Male Co-Star",
    aliases: "",
    profileUrl: "",
    notes: "",
    createdAt: "2026-01-03T00:00:00Z",
    performerType: "male",
    ethnicity: "Caucasian",
    penisLengthCm: 19,
    missingFields: [],
  },
];

const scenes = [
  {
    id: "s-dp",
    title: "DP Scene",
    sourceUrl: "",
    releaseDate: "2026-02-01",
    durationSeconds: 1800,
    studioId: "",
    performerIds: ["p-lulu", "p-male"],
    contentCategories: ["double-penetration"],
    genreTags: "dp, studio",
    notes: "",
    createdAt: "2026-02-01T00:00:00Z",
  },
  {
    id: "s-b",
    title: "Scene B",
    sourceUrl: "",
    releaseDate: "2026-02-02",
    durationSeconds: 1200,
    studioId: "",
    performerIds: ["p-b"],
    contentCategories: ["solo"],
    genreTags: "solo",
    notes: "",
    createdAt: "2026-02-02T00:00:00Z",
  },
];

const sessions = [
  { id: "se-1", sceneId: "s-dp", viewedAt: "2026-03-01T10:00:00Z", durationMinutes: 20, masturbated: true, ejaculated: true, satisfaction: 9, intentionality: 8, notes: "" },
  { id: "se-2", sceneId: "s-dp", viewedAt: "2026-03-02T10:00:00Z", durationMinutes: 15, masturbated: false, ejaculated: false, satisfaction: 7, intentionality: 6, notes: "" },
  { id: "se-3", sceneId: "s-dp", viewedAt: "2026-03-03T10:00:00Z", durationMinutes: 18, masturbated: false, ejaculated: false, satisfaction: 8, intentionality: 7, notes: "" },
  { id: "se-4", sceneId: "s-b", viewedAt: "2026-03-04T10:00:00Z", durationMinutes: 10, masturbated: true, ejaculated: false, satisfaction: 8, intentionality: 7, notes: "" },
];

test("counts watched and activity appearances per viewing session on both scenes and performers", () => {
  const report = buildAnalyticsReport(sessions, [], scenes, performers);
  assert.equal(report.totalSessions, 4);
  assert.equal(report.totalActivitySessions, 2);
  // 3 sessions * 2 performers (DP) + 1 session * 1 performer (B) = 7 appearances
  assert.equal(report.totalPerformerAppearances, 7);
  assert.equal(report.uniqueObservedPerformers, 3);

  const dpScene = report.sceneRows.find(r => r.sceneId === "s-dp");
  assert.equal(dpScene.watchedCount, 3);
  assert.equal(dpScene.activityCount, 1);

  const luluRow = report.performerRows.find(r => r.performerId === "p-lulu");
  assert.equal(luluRow.watchedAppearances, 3);
  assert.equal(luluRow.activityAppearances, 1);

  const maleRow = report.performerRows.find(r => r.performerId === "p-male");
  assert.equal(maleRow.watchedAppearances, 3);
  assert.equal(maleRow.activityAppearances, 1);

  const bRow = report.performerRows.find(r => r.performerId === "p-b");
  assert.equal(bRow.watchedAppearances, 1);
  assert.equal(bRow.activityAppearances, 1);
});

test("keeps appearance-weighted and unique-performer categorical & numeric stats separate", () => {
  const report = buildAnalyticsReport(sessions, [], scenes, performers);
  const appHeight = report.numerical.appearances.find(n => n.field === "heightCm");
  const uniqHeight = report.numerical.unique.find(n => n.field === "heightCm");
  // Appearance heights: 155, 155, 155, 170 (mean = 158.8, median = 155)
  assert.equal(appHeight.availableCount, 4);
  assert.equal(appHeight.mean, 158.8);
  assert.equal(appHeight.median, 155);
  assert.equal(appHeight.min, 155);
  assert.equal(appHeight.max, 170);
  // Unique heights: 155, 170 (mean = 162.5)
  assert.equal(uniqHeight.availableCount, 2);
  assert.equal(uniqHeight.mean, 162.5);

  // Categorical breast size category keeps Small=3 appearances vs Medium=1 appearance
  const appBreastCat = report.categorical.appearances.find(c => c.field === "breastSizeCategory");
  assert.deepEqual(
    appBreastCat.buckets.map(b => [b.label, b.count]),
    [["Small", 3], ["Medium", 1]]
  );
  const uniqBreastCat = report.categorical.unique.find(c => c.field === "breastSizeCategory");
  assert.deepEqual(
    uniqBreastCat.buckets.map(b => [b.label, b.count]),
    [["Medium", 1], ["Small", 1]]
  );

  // Male length is computed strictly over male observations
  const maleLen = report.numerical.appearances.find(n => n.field === "penisLengthCm");
  assert.equal(maleLen.availableCount, 3);
  assert.equal(maleLen.mean, 19);

  // Body model aggregate excludes male observations and reports coverage accurately
  assert.equal(report.bodyModelAggregate.contributingAppearances, 4);
  assert.equal(report.bodyModelAggregate.uniquePerformers, 2);
  assert.equal(report.bodyModelAggregate.parameters.weightKg.availableCount, 3);
  assert.equal(report.bodyModelAggregate.parameters.weightKg.missingCount, 1);
  assert.equal(report.bodyModelAggregate.parameters.weightKg.missingPercent, 25);
});

test("deleting a session immediately updates scene and performer analytics", () => {
  const afterDelete = buildAnalyticsReport(sessions.filter(s => s.id !== "se-1"), [], scenes, performers);
  const dpScene = afterDelete.sceneRows.find(r => r.sceneId === "s-dp");
  assert.equal(dpScene.watchedCount, 2);
  assert.equal(dpScene.activityCount, 0);
  const luluRow = afterDelete.performerRows.find(r => r.performerId === "p-lulu");
  assert.equal(luluRow.watchedAppearances, 2);
  assert.equal(luluRow.activityAppearances, 0);
});

test("handles empty datasets cleanly without NaN or fabricated measurements", () => {
  const empty = buildAnalyticsReport([], [], [], []);
  assert.equal(empty.totalSessions, 0);
  assert.equal(empty.totalPerformerAppearances, 0);
  assert.equal(empty.averageSceneRating, null);
  assert.equal(empty.bodyModelAggregate.parameters.heightCm.mean, null);
  assert.equal(empty.bodyModelAggregate.parameters.heightCm.missingPercent, 0);
});
