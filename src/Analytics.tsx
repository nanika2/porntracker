import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis
} from "recharts";
import {
  buildAnalyticsReport,
  type AnalyticsWeightMode,
  type CategoricalSummary,
  type NumericSummary
} from "./analyticsUtils";
import type { Performer, Rating, Scene, Screenshot, Session, Studio } from "./types";

type AnalyticsProps = {
  sessions: Session[];
  ratings: Rating[];
  scenes: Scene[];
  performers: Performer[];
  studios: Studio[];
  screenshots?: Screenshot[];
};

const BodyModel3D = lazy(() => import("./BodyModel3D"));

const chartColors = ["#c4b5fd", "#86c5b5", "#f0b87a", "#ed9ca5", "#7fadd8", "#d69fdd"];
const chartTooltipStyle = {
  backgroundColor: "#191d24",
  border: "1px solid #3a414d",
  borderRadius: 8,
  color: "#edf0f5"
};

function ChartCard({ title, children }: { title: string; children: ReactNode }) {
  return <article className="surface chart-panel"><h3>{title}</h3>{children}</article>;
}

function EmptyChart({ children }: { children: string }) {
  return <p className="helper">{children}</p>;
}

function NumericCard({ summary }: { summary: NumericSummary }) {
  return (
    <article className="surface chart-panel">
      <h3>{summary.title} ({summary.unit})</h3>
      <p className="helper">
        Available: {summary.availableCount} / {summary.totalObservations} · Missing: {summary.missingCount} ({summary.missingPercent}%)
      </p>
      {summary.availableCount > 0 ? (
        <>
          <div className="stat-grid">
            <Metric label="Mean" value={`${summary.mean} ${summary.unit}`} />
            <Metric label="Median" value={`${summary.median} ${summary.unit}`} />
            <Metric label="Min" value={`${summary.min} ${summary.unit}`} />
            <Metric label="Max" value={`${summary.max} ${summary.unit}`} />
          </div>
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={summary.distribution} margin={{ top: 10, right: 10, bottom: 4, left: -18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
              <XAxis dataKey="range" stroke="#969eac" tick={{ fontSize: 9 }} />
              <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Bar dataKey="count" name="Observations" fill={chartColors[1]} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </>
      ) : (
        <EmptyChart>No published values available for the current selection. Missing data is never fabricated.</EmptyChart>
      )}
    </article>
  );
}

function CategoricalCard({ summary }: { summary: CategoricalSummary }) {
  return (
    <article className="surface chart-panel">
      <h3>{summary.title}</h3>
      <p className="helper">
        Available: {summary.availableCount} / {summary.totalObservations} · Missing: {summary.missingCount} ({summary.missingPercent}%)
      </p>
      {summary.buckets.length > 0 ? (
        <>
          <ResponsiveContainer width="100%" height={Math.max(180, Math.min(300, summary.buckets.length * 36))}>
            <BarChart data={summary.buckets.slice(0, 10)} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 16 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
              <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
              <YAxis type="category" dataKey="label" width={110} stroke="#969eac" tick={{ fontSize: 10 }} />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Bar dataKey="count" name="Count" fill={chartColors[0]} radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
          <div className="table-surface">
            <table>
              <thead>
                <tr><th>Category</th><th>Count</th><th>% of available</th></tr>
              </thead>
              <tbody>
                {summary.buckets.map(bucket => (
                  <tr key={bucket.label}>
                    <td>{bucket.label}</td>
                    <td>{bucket.count}</td>
                    <td>{bucket.percentOfAvailable}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <EmptyChart>No published values available yet.</EmptyChart>
      )}
    </article>
  );
}

export default function Analytics({ sessions, ratings, scenes, performers, studios, screenshots = [] }: AnalyticsProps) {
  const [weightMode, setWeightMode] = useState<AnalyticsWeightMode>("appearances");
  const [show3DModel, setShow3DModel] = useState(false);

  const report = useMemo(
    () => buildAnalyticsReport(sessions, ratings, scenes, performers),
    [sessions, ratings, scenes, performers]
  );

  const categoricalSuite = weightMode === "appearances"
    ? report.categorical.appearances
    : report.categorical.unique;
  const numericSuite = weightMode === "appearances"
    ? report.numerical.appearances
    : report.numerical.unique;

  const sessionsByMonth = useMemo(() => {
    const map = new Map<string, number>();
    for (const session of sessions) {
      const month = session.viewedAt?.slice(0, 7) || "Unknown";
      map.set(month, (map.get(month) || 0) + 1);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-12)
      .map(([month, count]) => ({ month, sessions: count }));
  }, [sessions]);

  const topTags = useMemo(() => {
    const tags = new Map<string, number>();
    for (const scene of scenes) {
      for (const tag of (scene.genreTags || "").split(",").map(v => v.trim()).filter(Boolean)) {
        tags.set(tag, (tags.get(tag) || 0) + 1);
      }
    }
    return [...tags.entries()]
      .map(([name, scenesCount]) => ({ name, scenes: scenesCount }))
      .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name))
      .slice(0, 10);
  }, [scenes]);

  const { topCategories, scenesByCastSize } = useMemo(() => {
    const categoryCounts = new Map<string, number>();
    const castSizeCounts = new Map<number, number>();
    for (const scene of scenes) {
      for (const category of new Set(scene.contentCategories || [])) {
        categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
      }
      const credited = new Set(scene.performerIds || []).size;
      castSizeCounts.set(credited, (castSizeCounts.get(credited) || 0) + 1);
    }
    return {
      topCategories: [...categoryCounts.entries()]
        .map(([name, scenesCount]) => ({ name: name.replace(/-/g, " "), scenes: scenesCount }))
        .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name)),
      scenesByCastSize: [...castSizeCounts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([count, scenesCount]) => ({
          castSize: count === 1 ? "1 credited" : `${count} credited`,
          scenes: scenesCount
        }))
    };
  }, [scenes]);

  const topStudios = useMemo(() => {
    const studioNames = new Map(studios.map(st => [st.id, st.name]));
    const studioCounts = new Map<string, number>();
    for (const scene of scenes) {
      const name = studioNames.get(scene.studioId) || "Independent / unassigned";
      studioCounts.set(name, (studioCounts.get(name) || 0) + 1);
    }
    return [...studioCounts.entries()]
      .map(([name, scenesCount]) => ({ name, scenes: scenesCount }))
      .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name))
      .slice(0, 10);
  }, [scenes, studios]);

  const scenesByYear = useMemo(() => {
    const years = new Map<string, number>();
    for (const scene of scenes) {
      const year = (scene.releaseDate || "").slice(0, 4);
      if (/^\d{4}$/.test(year)) years.set(year, (years.get(year) || 0) + 1);
    }
    return [...years.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([year, count]) => ({ year, scenes: count }));
  }, [scenes]);

  const ratingCounts = useMemo(() => {
    const counts = Array.from({ length: 10 }, (_, index) => ({ rating: index + 1, count: 0 }));
    for (const rating of ratings) {
      if (Number.isInteger(rating.overall) && rating.overall >= 1 && rating.overall <= 10) {
        counts[rating.overall - 1].count += 1;
      }
    }
    return counts;
  }, [ratings]);

  const sessionDimensionAverages = useMemo(() => {
    const dims: Array<{ label: string; get: (s: Session) => number | null | undefined }> = [
      { label: "Satisfaction", get: s => s.satisfaction },
      { label: "Performance", get: s => s.performanceRating },
      { label: "Dirty talk", get: s => s.dirtyTalkRating },
      { label: "Moaning", get: s => s.moaningRating },
      { label: "Expressions", get: s => s.expressionRating },
      { label: "Chemistry", get: s => s.chemistryRating },
      { label: "Production", get: s => s.productionRating },
    ];
    return dims
      .map(d => {
        const vals = sessions.map(d.get).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
        return {
          name: d.label,
          average: vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0,
          count: vals.length,
        };
      })
      .filter(row => row.count > 0);
  }, [sessions]);

  const topSessionHighlights = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sessions) {
      for (const h of s.highlights || []) {
        counts.set(h, (counts.get(h) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 10);
  }, [sessions]);

  const bodyPartRatings = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const im of screenshots) {
      if (im.performerId && im.imageSlot && typeof im.starRating === "number") {
        const list = map.get(im.imageSlot) || [];
        list.push(im.starRating);
        map.set(im.imageSlot, list);
      }
    }
    return [...map.entries()].map(([slot, vals]) => ({
      slot: slot.replace(/_/g, " "),
      average: Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10,
      count: vals.length,
    }));
  }, [screenshots]);

  const topPerformersChart = useMemo(
    () => report.performerRows
      .filter(row => row.watchedAppearances > 0 || row.activityAppearances > 0)
      .slice(0, 10),
    [report.performerRows]
  );

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>Session-weighted analytics</h2>
          <p>
            Every viewing session adds +1 watched count to the scene and each credited performer;
            logged activity adds +1 to both.
          </p>
        </div>
        <div className="type-tabs" role="tablist" aria-label="Aggregation weighting mode">
          <button
            type="button"
            className={weightMode === "appearances" ? "type-tab selected" : "type-tab"}
            onClick={() => setWeightMode("appearances")}
          >
            Session appearances ({report.totalPerformerAppearances})
          </button>
          <button
            type="button"
            className={weightMode === "unique" ? "type-tab selected" : "type-tab"}
            onClick={() => setWeightMode("unique")}
          >
            Unique performers ({report.uniqueObservedPerformers})
          </button>
        </div>
      </div>

      <div className="stat-grid">
        <Metric label="Viewing sessions" value={report.totalSessions} />
        <Metric label="Logged activity sessions" value={report.totalActivitySessions} />
        <Metric label="Total performer appearances" value={report.totalPerformerAppearances} />
        <Metric label="Unique performers observed" value={report.uniqueObservedPerformers} />
        <Metric label="Scenes catalogued" value={report.cataloguedScenes} />
        <Metric
          label="Average scene rating"
          value={report.averageSceneRating === null ? "—" : `${report.averageSceneRating.toFixed(1)} / 10`}
        />
      </div>

      <div className="surface table-surface">
        <h3>Scene watch &amp; activity counts</h3>
        {report.sceneRows.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>Scene</th>
                <th>Credited performers</th>
                <th>Watched</th>
                <th>Logged activity</th>
                <th>Avg rating</th>
              </tr>
            </thead>
            <tbody>
              {report.sceneRows.slice(0, 20).map(row => (
                <tr key={row.sceneId}>
                  <td>{row.title}</td>
                  <td>{row.performerNames.join(", ") || "—"}</td>
                  <td>{row.watchedCount}</td>
                  <td>{row.activityCount}</td>
                  <td>{row.averageRating === null ? "—" : `${row.averageRating.toFixed(1)} (${row.ratingCount})`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyChart>Catalogue scenes and log viewing sessions to track per-scene counts.</EmptyChart>
        )}
      </div>

      <div className="surface table-surface">
        <h3>Performer watch &amp; activity counts</h3>
        {report.performerRows.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>Performer</th>
                <th>Type</th>
                <th>Watched appearances</th>
                <th>Logged activity</th>
                <th>Unique scenes</th>
                <th>Missing fields</th>
              </tr>
            </thead>
            <tbody>
              {report.performerRows.slice(0, 20).map(row => (
                <tr key={row.performerId}>
                  <td>{row.name}</td>
                  <td>{row.performerType}</td>
                  <td>{row.watchedAppearances}</td>
                  <td>{row.activityAppearances}</td>
                  <td>{row.uniqueSceneCount}</td>
                  <td>{row.missingFieldCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyChart>Add canonical performers and log sessions to see appearance-weighted counts.</EmptyChart>
        )}
      </div>

      <div className="section-head">
        <div>
          <h2>Aggregate 3D body model</h2>
          <p>Lightweight, on-demand parametric mannequin (not loaded until you open it to save CPU/GPU).</p>
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() => setShow3DModel(prev => !prev)}
        >
          {show3DModel ? "Hide 3D mannequin" : "Load 3D mannequin"}
        </button>
      </div>
      {show3DModel && (
        <Suspense fallback={<div className="surface chart-panel"><p className="helper">Loading lightweight 3D mannequin…</p></div>}>
          <BodyModel3D aggregate={report.bodyModelAggregate} />
        </Suspense>
      )}

      <div className="section-head">
        <div>
          <h2>Numerical measurements ({weightMode === "appearances" ? "appearance-weighted" : "unique performers"})</h2>
          <p>Mean, median, min, max, and distribution over explicitly published numeric values only. Missing data is excluded, never guessed.</p>
        </div>
      </div>
      <div className="analytics-grid">
        {numericSuite.map(summary => <NumericCard key={summary.field} summary={summary} />)}
      </div>

      <div className="section-head">
        <div>
          <h2>Categorical traits ({weightMode === "appearances" ? "appearance-weighted" : "unique performers"})</h2>
          <p>Counts and percentages computed strictly as categories. Labels such as Small, Medium, and Large are never converted into arbitrary numbers.</p>
        </div>
      </div>
      <div className="analytics-grid">
        {categoricalSuite.map(summary => <CategoricalCard key={summary.field} summary={summary} />)}
      </div>

      {(sessionDimensionAverages.length > 0 || topSessionHighlights.length > 0) && (
        <div className="analytics-grid">
          <ChartCard title="Performance & expression averages (1–10)">
            {sessionDimensionAverages.length > 0 ? (
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={sessionDimensionAverages} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 16 }}>
                  <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                  <XAxis type="number" domain={[0, 10]} stroke="#969eac" tick={{ fontSize: 10 }} />
                  <YAxis type="category" dataKey="name" width={95} stroke="#969eac" tick={{ fontSize: 10 }} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="average" name="Avg / 10" fill="#e5a3be" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : <EmptyChart>Rate performance, dirty talk, moaning, or expressions when logging a session.</EmptyChart>}
          </ChartCard>
          <ChartCard title="Most-loved standout highlights">
            {topSessionHighlights.length > 0 ? (
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={topSessionHighlights} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 16 }}>
                  <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                  <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                  <YAxis type="category" dataKey="name" width={120} stroke="#969eac" tick={{ fontSize: 10 }} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="count" name="Sessions" fill="#f1c67d" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : <EmptyChart>Pick highlight chips when logging a watch to reveal what hooks you most.</EmptyChart>}
          </ChartCard>
        </div>
      )}

      {bodyPartRatings.length > 0 && (
        <div className="surface table-surface">
          <h3>Body-part image star ratings</h3>
          <table>
            <thead>
              <tr><th>Body part</th><th>Avg stars (1–5)</th><th>Rated images</th></tr>
            </thead>
            <tbody>
              {bodyPartRatings.map(row => (
                <tr key={row.slot}>
                  <td style={{ textTransform: "capitalize" }}>{row.slot}</td>
                  <td>★ {row.average.toFixed(1)}</td>
                  <td>{row.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-head">
        <div>
          <h2>Activity &amp; catalogue trends</h2>
          <p>Session timeline, ratings, tags, studios, and scene categories.</p>
        </div>
      </div>
      <div className="analytics-grid">
        <ChartCard title="Most-watched performers (sessions vs activity)">
          {topPerformersChart.length > 0 ? (
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={topPerformersChart} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={110} stroke="#969eac" tick={{ fontSize: 9 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="watchedAppearances" name="Watched" fill={chartColors[4]} radius={[0, 4, 4, 0]} />
                <Bar dataKey="activityAppearances" name="Logged activity" fill={chartColors[3]} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <EmptyChart>Log viewing sessions linked to scenes with performers to compare appearances.</EmptyChart>
          )}
        </ChartCard>
        <ChartCard title="Viewing sessions by month">
          {sessionsByMonth.length
            ? <ResponsiveContainer width="100%" height={250}>
              <LineChart data={sessionsByMonth} margin={{ top: 12, right: 16, bottom: 4, left: -18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis dataKey="month" stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Line type="monotone" dataKey="sessions" stroke={chartColors[0]} strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
            : <EmptyChart>Add journal entries to see monthly activity.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Scene ratings distribution">
          {ratings.length
            ? <ResponsiveContainer width="100%" height={250}>
              <BarChart data={ratingCounts} margin={{ top: 12, right: 10, bottom: 4, left: -18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis dataKey="rating" stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="count" name="Ratings" fill={chartColors[0]} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            : <EmptyChart>Rate a scene to see the distribution.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Most common tags">
          {topTags.length
            ? <ResponsiveContainer width="100%" height={280}>
              <BarChart data={topTags} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={90} stroke="#969eac" tick={{ fontSize: 9 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="scenes" name="Scenes" fill={chartColors[1]} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
            : <EmptyChart>Add tags to scenes to see tag trends.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Scenes by content category">
          {topCategories.length
            ? <ResponsiveContainer width="100%" height={280}>
              <BarChart data={topCategories} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={130} stroke="#969eac" tick={{ fontSize: 9 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="scenes" name="Scenes" fill={chartColors[5]} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
            : <EmptyChart>Choose source-supported categories on scenes to see category trends.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Scenes by credited cast size">
          {scenesByCastSize.length
            ? <ResponsiveContainer width="100%" height={250}>
              <BarChart data={scenesByCastSize} margin={{ top: 12, right: 16, bottom: 4, left: -18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis dataKey="castSize" stroke="#969eac" tick={{ fontSize: 9 }} />
                <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="scenes" name="Scenes" fill={chartColors[4]} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            : <EmptyChart>Link credited performers to scenes to compare cast sizes.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Scenes by release year">
          {scenesByYear.length
            ? <ResponsiveContainer width="100%" height={250}>
              <BarChart data={scenesByYear} margin={{ top: 12, right: 16, bottom: 4, left: -18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis dataKey="year" stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="scenes" name="Scenes" fill={chartColors[2]} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
            : <EmptyChart>Add release dates to scenes to see year-by-year trends.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Scenes by studio">
          {topStudios.length
            ? <ResponsiveContainer width="100%" height={280}>
              <BarChart data={topStudios} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
                <CartesianGrid stroke="#303642" strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={110} stroke="#969eac" tick={{ fontSize: 9 }} />
                <Tooltip contentStyle={chartTooltipStyle} />
                <Bar dataKey="scenes" name="Scenes" fill={chartColors[3]} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
            : <EmptyChart>Add scenes to see studio distribution.</EmptyChart>}
        </ChartCard>
        <ChartCard title="Tag share">
          {topTags.length
            ? <ResponsiveContainer width="100%" height={250}>
              <PieChart>
                <Pie data={topTags.slice(0, 6)} dataKey="scenes" nameKey="name" innerRadius={48} outerRadius={86} paddingAngle={2}>
                  {topTags.slice(0, 6).map((tag, index) => <Cell key={tag.name} fill={chartColors[index % chartColors.length]} />)}
                </Pie>
                <Tooltip contentStyle={chartTooltipStyle} />
              </PieChart>
            </ResponsiveContainer>
            : <EmptyChart>Add tags to scenes to see tag share.</EmptyChart>}
        </ChartCard>
      </div>
      <p className="helper">
        All analytics derive directly from your catalogue and viewing sessions. Missing values remain excluded with missing-data percentages reported explicitly.
      </p>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="stat-card">
      <div className="stat-top"><span>{label}</span></div>
      <strong>{value}</strong>
    </div>
  );
}
