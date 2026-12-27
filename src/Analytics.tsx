import type { ReactNode } from "react";
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis
} from "recharts";
import type { Performer, Rating, Scene, Session, Studio } from "./types";

type AnalyticsProps = {
  sessions: Session[];
  ratings: Rating[];
  scenes: Scene[];
  performers: Performer[];
  studios: Studio[];
};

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

export default function Analytics({ sessions, ratings, scenes, performers, studios }: AnalyticsProps) {
  const sessionsByMonth = new Map<string, number>();
  for (const session of sessions) {
    const month = session.viewedAt?.slice(0, 7) || "Unknown";
    sessionsByMonth.set(month, (sessionsByMonth.get(month) || 0) + 1);
  }
  const monthlySessions = [...sessionsByMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([month, count]) => ({ month, sessions: count }));

  const tags = new Map<string, number>();
  for (const scene of scenes) {
    for (const tag of (scene.genreTags || "").split(",").map(value => value.trim()).filter(Boolean)) {
      tags.set(tag, (tags.get(tag) || 0) + 1);
    }
  }
  const topTags = [...tags.entries()]
    .map(([name, scenesCount]) => ({ name, scenes: scenesCount }))
    .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name))
    .slice(0, 10);

  const categoryCounts = new Map<string, number>();
  const castSizeCounts = new Map<number, number>();
  for (const scene of scenes) {
    for (const category of new Set(scene.contentCategories || [])) {
      categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
    }
    const creditedPerformers = new Set(scene.performerIds || []).size;
    castSizeCounts.set(creditedPerformers, (castSizeCounts.get(creditedPerformers) || 0) + 1);
  }
  const topCategories = [...categoryCounts.entries()]
    .map(([name, scenesCount]) => ({ name: name.replace(/-/g, " "), scenes: scenesCount }))
    .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name));
  const scenesByCastSize = [...castSizeCounts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([count, scenesCount]) => ({
      castSize: count === 1 ? "1 credited performer" : `${count} credited performers`,
      scenes: scenesCount
    }));

  const studioNames = new Map(studios.map(studio => [studio.id, studio.name]));
  const studioCounts = new Map<string, number>();
  for (const scene of scenes) {
    const name = studioNames.get(scene.studioId) || "Independent / unassigned";
    studioCounts.set(name, (studioCounts.get(name) || 0) + 1);
  }
  const topStudios = [...studioCounts.entries()]
    .map(([name, scenesCount]) => ({ name, scenes: scenesCount }))
    .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name))
    .slice(0, 10);

  const performerNames = new Map(performers.map(performer => [performer.id, performer.name]));
  const performerCounts = new Map<string, number>();
  for (const scene of scenes) {
    for (const id of new Set(scene.performerIds || [])) {
      const name = performerNames.get(id);
      if (name) performerCounts.set(name, (performerCounts.get(name) || 0) + 1);
    }
  }
  const topPerformers = [...performerCounts.entries()]
    .map(([name, scenesCount]) => ({ name, scenes: scenesCount }))
    .sort((a, b) => b.scenes - a.scenes || a.name.localeCompare(b.name))
    .slice(0, 10);

  const releaseYears = new Map<string, number>();
  for (const scene of scenes) {
    const year = (scene.releaseDate || "").slice(0, 4);
    if (/^\d{4}$/.test(year)) releaseYears.set(year, (releaseYears.get(year) || 0) + 1);
  }
  const scenesByYear = [...releaseYears.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([year, count]) => ({ year, scenes: count }));

  const ratingCounts = Array.from({ length: 10 }, (_, index) => ({ rating: index + 1, count: 0 }));
  for (const rating of ratings) {
    if (Number.isInteger(rating.overall) && rating.overall >= 1 && rating.overall <= 10) {
      ratingCounts[rating.overall - 1].count += 1;
    }
  }
  const averageRating = ratings.length
    ? ratings.reduce((total, rating) => total + rating.overall, 0) / ratings.length
    : null;

  return <section>
    <div className="section-head">
      <div><h2>Personal analytics</h2><p>Patterns across the private records you chose to catalogue.</p></div>
    </div>
    <div className="stat-grid">
      <Metric label="Scenes catalogued" value={scenes.length}/>
      <Metric label="Performers catalogued" value={performers.length}/>
      <Metric label="Viewing sessions" value={sessions.length}/>
      <Metric label="Average scene rating" value={averageRating === null ? "—" : `${averageRating.toFixed(1)} / 10`}/>
    </div>
    <div className="analytics-grid">
      <ChartCard title="Viewing sessions by month">
        {monthlySessions.length
          ? <ResponsiveContainer width="100%" height={250}>
            <LineChart data={monthlySessions} margin={{ top: 12, right: 16, bottom: 4, left: -18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis dataKey="month" stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Line type="monotone" dataKey="sessions" stroke={chartColors[0]} strokeWidth={2} dot={{ r: 3 }}/>
            </LineChart>
          </ResponsiveContainer>
          : <EmptyChart>Add journal entries to see monthly activity.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Scene ratings distribution">
        {ratings.length
          ? <ResponsiveContainer width="100%" height={250}>
            <BarChart data={ratingCounts} margin={{ top: 12, right: 10, bottom: 4, left: -18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis dataKey="rating" stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="count" name="Ratings" fill={chartColors[0]} radius={[4, 4, 0, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Rate a scene to see the distribution.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Most common tags">
        {topTags.length
          ? <ResponsiveContainer width="100%" height={280}>
            <BarChart data={topTags} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis type="category" dataKey="name" width={90} stroke="#969eac" tick={{ fontSize: 9 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="scenes" name="Scenes" fill={chartColors[1]} radius={[0, 4, 4, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Add tags to scenes to see tag trends.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Scenes by content category">
        {topCategories.length
          ? <ResponsiveContainer width="100%" height={280}>
            <BarChart data={topCategories} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis type="category" dataKey="name" width={130} stroke="#969eac" tick={{ fontSize: 9 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="scenes" name="Scenes" fill={chartColors[5]} radius={[0, 4, 4, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Choose source-supported categories on scenes to see category trends.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Scenes by credited cast size">
        {scenesByCastSize.length
          ? <ResponsiveContainer width="100%" height={250}>
            <BarChart data={scenesByCastSize} margin={{ top: 12, right: 16, bottom: 4, left: -18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis dataKey="castSize" stroke="#969eac" tick={{ fontSize: 9 }}/>
              <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="scenes" name="Scenes" fill={chartColors[4]} radius={[4, 4, 0, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Link credited performers to scenes to compare cast sizes.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Scenes by release year">
        {scenesByYear.length
          ? <ResponsiveContainer width="100%" height={250}>
            <BarChart data={scenesByYear} margin={{ top: 12, right: 16, bottom: 4, left: -18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis dataKey="year" stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="scenes" name="Scenes" fill={chartColors[2]} radius={[4, 4, 0, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Add release dates to scenes to see year-by-year trends.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Scenes by studio">
        {topStudios.length
          ? <ResponsiveContainer width="100%" height={280}>
            <BarChart data={topStudios} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis type="category" dataKey="name" width={110} stroke="#969eac" tick={{ fontSize: 9 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="scenes" name="Scenes" fill={chartColors[3]} radius={[0, 4, 4, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Add scenes to see studio distribution.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Most-linked performers">
        {topPerformers.length
          ? <ResponsiveContainer width="100%" height={280}>
            <BarChart data={topPerformers} layout="vertical" margin={{ top: 4, right: 18, bottom: 4, left: 18 }}>
              <CartesianGrid stroke="#303642" strokeDasharray="3 3"/>
              <XAxis type="number" allowDecimals={false} stroke="#969eac" tick={{ fontSize: 10 }}/>
              <YAxis type="category" dataKey="name" width={110} stroke="#969eac" tick={{ fontSize: 9 }}/>
              <Tooltip contentStyle={chartTooltipStyle}/>
              <Bar dataKey="scenes" name="Linked scenes" fill={chartColors[4]} radius={[0, 4, 4, 0]}/>
            </BarChart>
          </ResponsiveContainer>
          : <EmptyChart>Link performers to scenes to see catalogue connections.</EmptyChart>}
      </ChartCard>
      <ChartCard title="Tag share">
        {topTags.length
          ? <ResponsiveContainer width="100%" height={250}>
            <PieChart>
              <Pie data={topTags.slice(0, 6)} dataKey="scenes" nameKey="name" innerRadius={48} outerRadius={86} paddingAngle={2}>
                {topTags.slice(0, 6).map((tag, index) => <Cell key={tag.name} fill={chartColors[index % chartColors.length]}/>)}
              </Pie>
              <Tooltip contentStyle={chartTooltipStyle}/>
            </PieChart>
          </ResponsiveContainer>
          : <EmptyChart>Add tags to scenes to see tag share.</EmptyChart>}
      </ChartCard>
    </div>
    <p className="helper">Cast size counts linked performer records only; it does not infer scene activity. Charts use catalogue and journal fields only. No image analysis or body measurements are used.</p>
  </section>;
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="stat-card">
    <div className="stat-top"><span>{label}</span></div>
    <strong>{value}</strong>
  </div>;
}
