import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, BarChart3, BookOpen, Camera, Clapperboard, Film, LogOut, Pencil, Plus, Search,
  ShieldCheck, Star, Trash2, Users, X, Download, Menu, LockKeyhole, Upload
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { User } from "@supabase/supabase-js";
import { isSupabaseConfigured, requireSupabase, supabase } from "./supabase";
import {
  createItem, createSceneWithImportedMetadata, deleteScreenshot, exportUserData, getScreenshotImage,
  listPerformers, listRatings, listScenes, listScreenshots, listSessions, listStudios,
  importUserData, MAX_SCREENSHOT_BYTES, removePerformerAndRefs, removeSceneAndRefs,
  removeItem, removeStudioAndRefs, updateItem, updatePerformerManual, uploadScreenshot,
  upsertPerformerByAlias
} from "./services";
import PerformerEditor from "./PerformerEditor";
import { normalizeAliases, parsePerformerMetadataText } from "./performerUtils";
import type {
  Performer, PerformerDraft, Studio, Scene, Session, Rating, Screenshot, ImportedSceneMetadata, ImageRating
} from "./types";
import { SCENE_CONTENT_CATEGORIES } from "./types";

type Tab = "overview" | "scenes" | "performers" | "studios" | "journal" | "screenshots" | "analytics";
const blankScene = { title: "", sourceUrl: "", releaseDate: "", durationSeconds: "", studioId: "", director: "", performerIds: [] as string[], contentCategories: [] as string[], genreTags: "", notes: "" };
const blankPerformer = { name: "", aliases: "", profileUrl: "", notes: "" };
const blankStudio = { name: "", website: "" };
const Analytics = lazy(() => import("./Analytics"));

function siteSearchUrl(domain: string, query: string) {
  return `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} ${query.trim()}`)}`;
}

function pastedLines(value: string) {
  return value.slice(0, 50000)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .split(/\r?\n/)
    .map(line => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function pastedField(lines: string[], labels: string): string {
  const pattern = new RegExp(`^(?:${labels})\\s*[:\\-–]\\s*(.+)$`, "i");
  const alternatives = labels.split("|").map(label => label.toLowerCase());
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(pattern);
    if (match?.[1]) return match[1].trim();
    if (alternatives.includes(lines[index].replace(/[:：]$/, "").toLowerCase())) {
      return lines[index + 1] || "";
    }
  }
  return "";
}

function pastedDate(value: string): string {
  const iso = value.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
  if (iso) {
    const date = new Date(`${iso}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : "";
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? "" : new Date(parsed).toISOString().slice(0, 10);
}

function pastedDuration(value: string): number | null {
  const clock = value.match(/(?:^|\D)(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\D|$)/);
  let seconds = 0;
  if (clock) {
    seconds = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  } else {
    const hours = Number(value.match(/(\d+(?:\.\d+)?)\s*h(?:ours?)?/i)?.[1] || 0);
    const minutes = Number(value.match(/(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?/i)?.[1] || 0);
    const secs = Number(value.match(/(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?/i)?.[1] || 0);
    seconds = hours * 3600 + minutes * 60 + secs;
  }
  return seconds > 0 && seconds <= 86400 ? Math.round(seconds) : null;
}

function pastedUrl(lines: string[]): string {
  for (const match of lines.join(" ").matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const candidate = match[0].replace(/[),.;]+$/, "");
    try {
      const url = new URL(candidate);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
    } catch {
      continue;
    }
  }
  return "";
}

function pastedCategories(value: string): string[] {
  const allowedCategories = new Set<string>(SCENE_CONTENT_CATEGORIES);
  const normalized = value.split(/[,;|]/)
    .map(category => category.trim().toLowerCase().replace(/[\s_]+/g, "-"))
    .filter(Boolean);
  return [...new Set(normalized.filter(category => allowedCategories.has(category)))];
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [tab, setTab] = useState<Tab>("analytics");
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [performers, setPerformers] = useState<Performer[]>([]);
  const [studios, setStudios] = useState<Studio[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [ratings, setRatings] = useState<Rating[]>([]);
  const [screenshots, setScreenshots] = useState<Screenshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [queryText, setQueryText] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [editingPerformer, setEditingPerformer] = useState<Performer | null>(null);
  const [showPerformerModal, setShowPerformerModal] = useState(false);
  const [editingScene, setEditingScene] = useState<Scene | null>(null);
  const [editingSession, setEditingSession] = useState<Session | null>(null);
  const refreshIdRef = useRef(0);
  const [mobileNav, setMobileNav] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authNotice, setAuthNotice] = useState("");

  useEffect(() => {
    if (!supabase) {
      setAuthReady(true);
      return;
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextUser = session?.user ?? null;
      setUser(nextUser);
      if (!nextUser) {
        refreshIdRef.current += 1;
        setScenes([]);
        setPerformers([]);
        setStudios([]);
        setSessions([]);
        setRatings([]);
        setScreenshots([]);
      }
      setAuthReady(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  async function refresh() {
    if (!user) return;
    const reqId = refreshIdRef.current + 1;
    refreshIdRef.current = reqId;
    setLoading(true); setError("");
    try {
      const [s, p, st, se, r, im] = await Promise.all([
        listScenes(), listPerformers(), listStudios(), listSessions(), listRatings(), listScreenshots()
      ]);
      if (refreshIdRef.current !== reqId) return;
      setScenes(s); setPerformers(p); setStudios(st); setSessions(se); setRatings(r); setScreenshots(im);
    } catch (e) { if (refreshIdRef.current === reqId) setError(message(e)); }
    finally { if (refreshIdRef.current === reqId) setLoading(false); }
  }
  useEffect(() => { if (user) void refresh(); }, [user]);

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try { await fn(); await refresh(); setShowAdd(false); setEditingScene(null); setEditingSession(null); }
    catch (e) { setError(message(e)); }
  }
  async function submitAuth(e: React.FormEvent) {
    e.preventDefault(); setError("");
    try {
      const client = requireSupabase();
      if (authMode === "register") {
        const { data, error: authError } = await client.auth.signUp({ email: email.trim(), password });
        if (authError) throw authError;
        if (!data.session) setAuthNotice("Account created. Check your email to confirm it before signing in.");
      } else {
        const { error: authError } = await client.auth.signInWithPassword({ email: email.trim(), password });
        if (authError) throw authError;
      }
    } catch (e) { setError(message(e)); }
  }
  async function signOutUser() {
    setError("");
    try {
      const { error: authError } = await requireSupabase().auth.signOut();
      if (authError) throw authError;
    } catch (e) { setError(message(e)); }
  }
  async function importExportFile(file: File | null) {
    if (!file) return;
    try {
      const confirmed = window.confirm(
        "This export may contain private journal data and screenshot images. Continuing uploads its records and any included JPEGs to your Supabase project. Continue?"
      );
      if (!confirmed) return;
      setError("");
      const exported = JSON.parse(await file.text()) as unknown;
      const counts = await importUserData(exported);
      await refresh();
      const imported = Object.values(counts).reduce((total, item) => total + item.imported, 0);
      const skipped = Object.values(counts).reduce((total, item) => total + item.skipped, 0);
      window.alert(`Import finished: ${imported} records imported; ${skipped} existing records skipped.`);
    } catch (e) {
      setError(message(e));
    }
  }
  async function downloadExport() {
    setError("");
    try {
      const data = await exportUserData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob); const a = document.createElement("a");
      a.href = url; a.download = "afterlog-export.json"; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (e) {
      setError(message(e));
    }
  }

  const filteredScenes = useMemo(() => scenes.filter(s => {
    const q = queryText.toLowerCase();
    const performerNames = s.performerIds.map(id => performers.find(p => p.id === id)?.name || "").join(" ");
    return `${s.title} ${s.genreTags} ${performerNames}`.toLowerCase().includes(q);
  }), [scenes, performers, queryText]);

  if (!authReady) return <div className="center-screen"><div className="loader" />Loading Afterlog</div>;
  if (!user) return <AuthScreen email={email} setEmail={setEmail} password={password} setPassword={setPassword}
    mode={authMode} setMode={mode => { setAuthMode(mode); setAuthNotice(""); }} submit={submitAuth}
    error={error || (!isSupabaseConfigured ? "Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to connect this app to Supabase." : "")}
    notice={authNotice} />;

  const nav: { id: Tab; label: string; icon: LucideIcon }[] = [
    { id: "overview", label: "Overview", icon: BarChart3 }, { id: "scenes", label: "Scenes", icon: Film },
    { id: "performers", label: "Performers", icon: Users }, { id: "studios", label: "Studios", icon: Clapperboard },
    { id: "journal", label: "Journal", icon: Activity }, { id: "screenshots", label: "Images", icon: Camera },
    { id: "analytics", label: "Analytics", icon: Star }
  ];

  return <div className="app-shell">
    <aside className={`sidebar ${mobileNav ? "open" : ""}`}>
      <div className="brand"><span className="brand-mark">A</span><span>AFTERLOG</span></div>
      <div className="workspace-label">PRIVATE WORKSPACE</div>
      <nav>{nav.map(n => <button key={n.id} className={tab === n.id ? "nav-item active" : "nav-item"} onClick={() => { setTab(n.id); setMobileNav(false); }}>
        <n.icon size={17} /><span>{n.label}</span>
      </button>)}</nav>
      <div className="sidebar-bottom"><div className="privacy-note"><ShieldCheck size={16}/><span>Your records are scoped to your account.</span></div>
        <button className="nav-item" onClick={downloadExport}><Download size={17}/>Export data</button>
        <button className="nav-item" onClick={() => document.getElementById("afterlog-import-file")?.click()}><Upload size={17}/>Import Firebase export</button>
        <input id="afterlog-import-file" type="file" accept="application/json,.json" hidden
          onChange={event => {
            void importExportFile(event.target.files?.[0] || null);
            event.currentTarget.value = "";
          }} />
        <button className="nav-item" onClick={() => void signOutUser()}><LogOut size={17}/>Sign out</button>
        <div className="user-chip"><div className="avatar">{(user.email || "U")[0].toUpperCase()}</div><span>{user.email}</span></div>
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><button className="mobile-menu icon-btn" onClick={() => setMobileNav(!mobileNav)}><Menu/></button>
        <div><div className="eyebrow">PERSONAL ARCHIVE</div><h1>{nav.find(n => n.id === tab)?.label}</h1></div>
        <div className="top-actions"><span className="secure-pill"><LockKeyhole size={13}/> PRIVATE</span><button className="primary" onClick={() => { if (tab === "performers") { setEditingPerformer(null); setShowPerformerModal(true); } else { setShowAdd(true); } }}><Plus size={16}/> Add new</button></div>
      </header>
      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={16}/></button></div>}
      {loading && <div className="loading-line" />}
      {tab === "overview" && <Overview scenes={scenes} performers={performers} sessions={sessions} ratings={ratings} screenshots={screenshots} setTab={setTab}/>}
      {tab === "scenes" && <section><div className="section-head"><div><h2>Scene library</h2><p>Catalogue scenes and connect performers.</p></div><div className="searchbox"><Search size={16}/><input value={queryText} onChange={e => setQueryText(e.target.value)} placeholder="Search titles, tags, performers"/></div></div>
        <div className="scene-grid">{filteredScenes.map(s => <SceneCard key={s.id} scene={s} performers={performers} studios={studios} ratings={ratings} sessions={sessions} screenshots={screenshots}
          onEdit={() => setEditingScene(s)}
          onDelete={() => { if (window.confirm(`Delete scene "${s.title}"? Linked ratings will be removed and linked sessions/screenshots will be unlinked.`)) void act(() => removeSceneAndRefs(s.id)); }}
          onRate={(v, notes) => act(() => createItem("ratings", { sceneId: s.id, overall: v, performance: null, production: null, notes }))}/>)}
        {!filteredScenes.length && <Empty title="No scenes yet" body="Add a scene to start building your catalogue."/>}</div></section>}
      {tab === "performers" && (
        <section>
          <div className="section-head">
            <div><h2>Performers</h2><p>Canonical profiles with aliases, measurements, source provenance, and manual corrections.</p></div>
            <button className="secondary" onClick={() => { setEditingPerformer(null); setShowPerformerModal(true); }}><Plus size={15}/> Add / Scrape performer</button>
          </div>
          <div className="entity-grid">
            {performers.map(p => {
              const linkedScenes = scenes.filter(s => s.performerIds.includes(p.id));
              const linkedSceneIds = new Set(linkedScenes.map(s => s.id));
              const perfSessions = sessions.filter(se => linkedSceneIds.has(se.sceneId));
              const perfFaps = perfSessions.filter(se => se.masturbated).length;
              const statsSummary = p.performerType === "male"
                ? [p.ethnicity, p.penisLengthCm ? `${p.penisLengthCm} cm` : null].filter(Boolean).join(" · ")
                : [
                  p.heightCm ? `${p.heightCm} cm` : null,
                  p.weightKg ? `${p.weightKg} kg` : null,
                  p.cupSize ? `Cup ${p.cupSize}${p.breastType ? ` (${p.breastType})` : ""}` : null,
                  p.hairColor || null,
                  p.nationality || null,
                ].filter(Boolean).join(" · ");
              const sfwThumb = p.performerType !== "male"
                ? screenshots.find(im => im.performerId === p.id && im.imageSlot === "full_body" && (im.imageRating || "sfw") === "sfw")
                : undefined;
              return (
                <article className="entity-card" key={p.id}>
                  <div className="entity-icon" style={sfwThumb ? { padding: 0, overflow: "hidden" } : undefined}>
                    {sfwThumb ? <PrivateThumb screenshot={sfwThumb} alt={p.name} /> : <Users />}
                  </div>
                  <div className="entity-content">
                    <h3>{p.name}</h3>
                    <p>{p.aliases || "No aliases recorded"}</p>
                    {statsSummary && <p>{statsSummary}</p>}
                    <small>
                      {linkedScenes.length} scene(s) · {perfSessions.length} watched · {perfFaps} logged activity
                      {p.scrapeStatus ? ` · ${p.scrapeStatus}` : ""}
                    </small>
                    {p.profileUrl && (
                      <a href={p.profileUrl} target="_blank" rel="noreferrer">Public profile ↗</a>
                    )}
                  </div>
                  <div className="check-row">
                    <button
                      className="icon-btn"
                      title="Edit performer"
                      onClick={() => { setEditingPerformer(p); setShowPerformerModal(true); }}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      className="icon-btn danger-icon"
                      title="Delete performer"
                      onClick={() => { if (window.confirm(`Delete performer "${p.name}" and unlink from scenes?`)) void act(() => removePerformerAndRefs(p.id)); }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </article>
              );
            })}
            {!performers.length && (
              <Empty title="No performers" body="Add or scrape performer records to start building canonical profiles." />
            )}
          </div>
        </section>
      )}
      {tab === "studios" && (
        <section>
          <div className="section-head">
            <div><h2>Studios</h2><p>Production labels and sources.</p></div>
          </div>
          <div className="entity-grid">
            {studios.map(s => (
              <article className="entity-card" key={s.id}>
                <div className="entity-icon"><Clapperboard /></div>
                <div className="entity-content">
                  <h3>{s.name}</h3>
                  <p>{s.website || "No website recorded"}</p>
                  <small>{scenes.filter(x => x.studioId === s.id).length} scenes</small>
                </div>
                <button
                  className="icon-btn danger-icon"
                  title="Delete studio"
                  onClick={() => { if (window.confirm(`Delete studio "${s.name}" and clear it from linked scenes?`)) void act(() => removeStudioAndRefs(s.id)); }}
                >
                  <Trash2 size={16} />
                </button>
              </article>
            ))}
            {!studios.length && (
              <Empty title="No studios" body="Add a studio from the Add new menu." />
            )}
          </div>
        </section>
      )}
      {tab === "journal" && <Journal sessions={sessions} scenes={scenes}
        onEdit={(sessionItem: Session) => setEditingSession(sessionItem)}
        onDelete={(id: string) => { if (window.confirm("Delete this journal entry?")) void act(() => removeItem("sessions", id)); }}/>}
      {tab === "screenshots" && <ScreenshotInbox screenshots={screenshots} scenes={scenes} performers={performers} studios={studios}
        onUpload={async (file: File, sceneId: string) => { await uploadScreenshot(file, sceneId); await refresh(); }}
        onUpdateMeta={async (id: string, data: Record<string, unknown>) => { await act(() => updateItem("screenshots", id, data)); }}
        onDelete={(item: Screenshot) => void act(() => deleteScreenshot(item))}/>}
      {tab === "analytics" && <Suspense fallback={<div className="surface">Loading analytics…</div>}>
        <Analytics sessions={sessions} ratings={ratings} scenes={scenes} performers={performers} studios={studios} screenshots={screenshots}/>
      </Suspense>}
    </main>
    {showPerformerModal && (
      <PerformerEditor
        existingPerformers={performers}
        editingPerformer={editingPerformer}
        screenshots={screenshots}
        onMediaChange={refresh}
        onClose={() => { setShowPerformerModal(false); setEditingPerformer(null); }}
        onSaveNew={async (draft: PerformerDraft) => {
          await upsertPerformerByAlias(draft);
          await refresh();
        }}
        onSaveEdit={async (id: string, draft: PerformerDraft, existing: Performer) => {
          await updatePerformerManual(id, draft, existing);
          await refresh();
        }}
      />
    )}
    {editingScene && (
      <EditSceneModal
        scene={editingScene}
        performers={performers}
        studios={studios}
        screenshots={screenshots}
        onMediaChange={refresh}
        onClose={() => setEditingScene(null)}
        onSave={async (data) => { await act(() => updateItem("scenes", editingScene.id, data)); }}
      />
    )}
    {editingSession && (
      <EditSessionModal
        session={editingSession}
        scenes={scenes}
        onClose={() => setEditingSession(null)}
        onSave={async (data) => { await act(() => updateItem("sessions", editingSession.id, data)); }}
      />
    )}
    {showAdd && <AddModal onClose={() => setShowAdd(false)} tab={tab} scenes={scenes} performers={performers} studios={studios}
      onScene={(data: typeof blankScene, metadata: ImportedSceneMetadata | null) => act(() => createSceneWithImportedMetadata({
        ...data,
        durationSeconds: data.durationSeconds ? Number(data.durationSeconds) : null
      }, metadata))}
      onPerformer={(data: typeof blankPerformer) => act(() => upsertPerformerByAlias({
        ...parsePerformerMetadataText(`Name: ${data.name}\nAliases: ${data.aliases}\nProfile URL: ${data.profileUrl}`, "unknown"),
        name: data.name.trim(),
        aliases: normalizeAliases(data.aliases, data.name),
        profileUrl: data.profileUrl.trim(),
        notes: data.notes,
      }))}
      onStudio={(data: typeof blankStudio) => act(() => createItem("studios", data))}
      onSession={(data: SessionForm) => act(() => createItem("sessions", {
        ...data,
        durationMinutes: data.durationMinutes ? Number(data.durationMinutes) : null,
        satisfaction: data.satisfaction ? Number(data.satisfaction) : null,
        intentionality: data.intentionality ? Number(data.intentionality) : null,
        viewedAt: data.viewedAt ? new Date(data.viewedAt).toISOString() : new Date().toISOString()
      }))}/>}
  </div>;
}

function message(e: unknown) {
  if (e && typeof e === "object" && "message" in e) return String((e as {message: unknown}).message);
  return "Something went wrong. Check your connection and Supabase configuration.";
}

function AuthScreen({
  email, setEmail, password, setPassword, mode, setMode, submit, error, notice
}: {
  email: string;
  setEmail: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  mode: "login" | "register";
  setMode: (value: "login" | "register") => void;
  submit: (event: React.FormEvent<HTMLFormElement>) => void;
  error: string;
  notice: string;
}) {
  return <div className="auth-screen"><div className="auth-card"><div className="brand centered"><span className="brand-mark">A</span><span>AFTERLOG</span></div><p className="eyebrow centered-text">PRIVATE PERSONAL ARCHIVE</p><h1>{mode === "login" ? "Welcome back." : "Create your workspace."}</h1><p className="muted">A private place to catalogue media and reflect on your habits.</p>
    <form onSubmit={submit}><label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email"/></label><label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoComplete={mode === "login" ? "current-password" : "new-password"}/></label>{error && <p className="error-text">{error}</p>}{notice && <p className="helper">{notice}</p>}<button className="primary full">{mode === "login" ? "Sign in" : "Create account"}</button></form>
    <p className="auth-switch">{mode === "login" ? "New here?" : "Already registered?"} <button onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "Create an account" : "Sign in"}</button></p><div className="auth-foot"><ShieldCheck size={15}/> Account-scoped database rules</div></div></div>;
}

function Overview({
  scenes, performers, sessions, ratings, screenshots, setTab
}: {
  scenes: Scene[];
  performers: Performer[];
  sessions: Session[];
  ratings: Rating[];
  screenshots: Screenshot[];
  setTab: (tab: Tab) => void;
}) {
  const count = sessions.length;
  const mast = sessions.filter(s => s.masturbated).length;
  const ratedSessions = sessions.filter(s => s.satisfaction !== null && s.satisfaction !== undefined);
  const avg = ratedSessions.length
    ? ratedSessions.reduce((a, s) => a + (s.satisfaction || 0), 0) / ratedSessions.length
    : null;
  const recent = sessions.slice(0, 5);
  return <section><div className="welcome-row"><div><h2>Your archive, at a glance.</h2><p>Track what you choose to record. No streaks, scores or pressure.</p></div><div className="welcome-mark"><BookOpen size={30}/></div></div>
    <div className="stat-grid"><Stat icon={Film} label="Scenes catalogued" value={scenes.length}/><Stat icon={Users} label="Performers" value={performers.length}/><Stat icon={Activity} label="Sessions logged" value={count}/><Stat icon={Camera} label="Screenshots" value={screenshots.length}/></div>
    <div className="content-grid"><div className="surface"><div className="surface-head"><h3>Recent sessions</h3><button className="text-button" onClick={() => setTab("journal")}>View journal ↗</button></div>{recent.length ? recent.map(s => <div className="recent-row" key={s.id}><div className="recent-icon"><Activity size={17}/></div><div className="recent-main"><b>{s.sceneId ? scenes.find(x => x.id === s.sceneId)?.title || "Deleted scene" : "Unlinked session"}</b><small>{new Date(s.viewedAt).toLocaleString()}</small></div><span className="subtle-tag">{s.masturbated ? "Masturbation logged" : "Viewing logged"}</span></div>) : <Empty title="Nothing logged yet" body="Your first journal entry will appear here."/>}</div>
      <div className="surface"><div className="surface-head"><h3>Personal snapshot</h3><Star size={17}/></div><div className="snapshot"><span>Sessions marked masturbation</span><strong>{mast}</strong></div><div className="snapshot"><span>Average satisfaction</span><strong>{avg !== null ? avg.toFixed(1) + "/10" : "—"}</strong></div><div className="snapshot"><span>Ratings submitted</span><strong>{ratings.length}</strong></div><p className="helper">These are descriptive records, not targets to optimise.</p></div></div>
  </section>;
}
function Stat({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: number | string }) { return <article className="stat-card"><div className="stat-top"><span>{label}</span><Icon size={18}/></div><strong>{value}</strong></article>; }
function Empty({ title, body }: { title: string; body: string }) { return <div className="empty-state"><div className="empty-symbol"><BookOpen size={22}/></div><b>{title}</b><p>{body}</p></div>; }

function PrivateThumb({ screenshot, alt }: { screenshot: Screenshot; alt: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    void getScreenshotImage(screenshot)
      .then(blob => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [screenshot.id, screenshot.storagePath]);
  if (!src) return <Camera size={18} />;
  return <img src={src} alt={alt} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />;
}

function SceneCard({
  scene,
  performers,
  studios,
  ratings,
  sessions,
  screenshots,
  onEdit,
  onDelete,
  onRate
}: {
  scene: Scene;
  performers: Performer[];
  studios: Studio[];
  ratings: Rating[];
  sessions: Session[];
  screenshots: Screenshot[];
  onEdit: () => void;
  onDelete: () => void;
  onRate: (value: number, notes: string) => void;
}) {
  const names = scene.performerIds.map(id => performers.find(p => p.id === id)?.name).filter(Boolean);
  const sceneRatings = ratings.filter(r => r.sceneId === scene.id);
  const sceneSessions = sessions.filter(se => se.sceneId === scene.id);
  const sceneFaps = sceneSessions.filter(se => se.masturbated).length;
  const sfwThumb = screenshots.find(im => im.sceneId === scene.id && (im.imageRating || "sfw") === "sfw");
  const avg = sceneRatings.length ? sceneRatings.reduce((n, r) => n + r.overall, 0) / sceneRatings.length : null;
  const cleanTags = (scene.genreTags || "").split(",").map(t => t.trim()).filter(Boolean);
  const [rating, setRating] = useState("7"); const [notes, setNotes] = useState("");
  return <article className="scene-card"><div className="scene-card-top"><div className="scene-poster" style={sfwThumb ? { padding: 0, overflow: "hidden" } : undefined}>{sfwThumb ? <PrivateThumb screenshot={sfwThumb} alt={scene.title} /> : <Film size={25}/>}</div><div className="check-row"><button className="icon-btn" onClick={onEdit} title="Edit scene"><Pencil size={15}/></button><button className="icon-btn danger-icon" onClick={onDelete} title="Delete scene"><Trash2 size={16}/></button></div></div><div className="scene-body"><div className="scene-meta">{studios.find(x => x.id === scene.studioId)?.name || "Independent"}{scene.director ? ` · Dir. ${scene.director}` : ""}{scene.releaseDate ? ` · ${scene.releaseDate}` : ""}</div><h3>{scene.title}</h3><p className="performer-list">{names.join(" · ") || "No performers linked"}</p>{(scene.contentCategories?.length || cleanTags.length > 0) && <div className="tag-row">{(scene.contentCategories || []).map((category, idx) => <span className="tag" key={`cat-${category}-${idx}`}>{category}</span>)}{cleanTags.map((t, idx) => <span className="tag" key={`tag-${t}-${idx}`}>{t}</span>)}</div>}
    <div className="scene-footer"><span>{sceneSessions.length} watched · {sceneFaps} logged · {avg === null ? "Not rated" : `★ ${avg.toFixed(1)}`}</span>{scene.sourceUrl && <a href={scene.sourceUrl} target="_blank" rel="noreferrer">Source ↗</a>}</div>
    <details className="rate-details"><summary>Add personal rating</summary><form onSubmit={e => { e.preventDefault(); onRate(Number(rating), notes); }}><select value={rating} onChange={e => setRating(e.target.value)}>{Array.from({length: 21}, (_, i) => i * .5).map(v => <option key={v} value={v}>{v.toFixed(1)} / 10</option>)}</select><input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes"/><button className="small-primary">Save rating</button></form></details>
  </div></article>;
}

function Journal({
  sessions,
  scenes,
  onEdit,
  onDelete
}: {
  sessions: Session[];
  scenes: Scene[];
  onEdit: (session: Session) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <section>
      <div className="section-head">
        <div><h2>Viewing journal</h2><p>Each logged session counts toward appearance-weighted scene &amp; performer analytics.</p></div>
      </div>
      <div className="surface table-surface">
        <table>
          <thead>
            <tr>
              <th>Date</th><th>Scene</th><th>Duration</th><th>Masturbated</th>
              <th>Ejaculated</th><th>Satisfaction</th><th>Intentionality</th><th>Notes</th><th></th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((s: Session) => (
              <tr key={s.id}>
                <td>{new Date(s.viewedAt).toLocaleString()}</td>
                <td>{scenes.find((x: Scene) => x.id === s.sceneId)?.title || "—"}</td>
                <td>{s.durationMinutes ?? "—"} min</td>
                <td>{s.masturbated ? "Yes" : "No"}</td>
                <td>{s.ejaculated ? "Yes" : "No"}</td>
                <td>{s.satisfaction ?? "—"}</td>
                <td>{s.intentionality ?? "—"}</td>
                <td>{s.notes || "—"}</td>
                <td>
                  <div className="check-row">
                    <button className="icon-btn" title="Edit session" onClick={() => onEdit(s)}>
                      <Pencil size={14} />
                    </button>
                    <button className="icon-btn danger-icon" title="Delete session" onClick={() => onDelete(s.id)}>
                      <Trash2 size={15} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!sessions.length && (
          <Empty title="No journal entries" body="Use Add new to record a session if you want to." />
        )}
      </div>
    </section>
  );
}

function ScreenshotInbox({
  screenshots,
  scenes,
  performers,
  studios,
  onUpload,
  onUpdateMeta,
  onDelete
}: {
  screenshots: Screenshot[];
  scenes: Scene[];
  performers: Performer[];
  studios: Studio[];
  onUpload: (file: File, sceneId: string) => Promise<void>;
  onUpdateMeta: (id: string, data: Record<string, unknown>) => Promise<void>;
  onDelete: (item: Screenshot) => void;
}) {
  const [groupTab, setGroupTab] = useState<"scenes" | "performers">("scenes");
  const [showNsfw, setShowNsfw] = useState(false);
  const [studioFilter, setStudioFilter] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [file, setFile] = useState<File | null>(null); const [sceneId, setSceneId] = useState(""); const [busy, setBusy] = useState(false); const [localError, setLocalError] = useState("");
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [imageErrors, setImageErrors] = useState<Record<string, string>>({});
  const [loadingImage, setLoadingImage] = useState("");
  const objectUrls = useRef(new Map<string, string>());
  useEffect(() => () => {
    for (const url of objectUrls.current.values()) URL.revokeObjectURL(url);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setLocalError("Choose a JPG, PNG or WebP image."); return; }
    if (file.size > 12 * 1024 * 1024) { setLocalError("Image must be smaller than 12 MB."); return; }
    setBusy(true); setLocalError("");
    try { await onUpload(file, sceneId); setFile(null); (e.target as HTMLFormElement).reset(); }
    catch (err) { setLocalError(message(err)); }
    finally { setBusy(false); }
  }
  async function toggleImage(item: Screenshot) {
    const currentUrl = objectUrls.current.get(item.id);
    if (currentUrl) {
      URL.revokeObjectURL(currentUrl);
      objectUrls.current.delete(item.id);
      setImageUrls(current => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      return;
    }
    setLoadingImage(item.id);
    setImageErrors(current => ({ ...current, [item.id]: "" }));
    try {
      const url = URL.createObjectURL(await getScreenshotImage(item));
      objectUrls.current.set(item.id, url);
      setImageUrls(current => ({ ...current, [item.id]: url }));
    } catch (error) {
      setImageErrors(current => ({ ...current, [item.id]: message(error) }));
    } finally {
      setLoadingImage("");
    }
  }

  const sceneImages = screenshots.filter(im => !im.performerId).filter(im => {
    const sc = scenes.find(s => s.id === im.sceneId);
    if (studioFilter && sc?.studioId !== studioFilter) return false;
    if (tagFilter.trim() && !(sc?.genreTags || "").toLowerCase().includes(tagFilter.trim().toLowerCase())) return false;
    return true;
  });

  const performerImages = screenshots.filter(im => Boolean(im.performerId)).filter(im => {
    if (!showNsfw && (im.imageRating || "sfw") === "nude") return false;
    return true;
  });

  const displayed = groupTab === "scenes" ? sceneImages : performerImages;

  return <section><div className="section-head"><div><h2>Images</h2><p>Private scene screenshots and performer body-part galleries.</p></div>
    <div className="type-tabs">
      <button type="button" className={groupTab === "scenes" ? "type-tab selected" : "type-tab"} onClick={() => setGroupTab("scenes")}>Scenes &amp; Studios ({sceneImages.length})</button>
      <button type="button" className={groupTab === "performers" ? "type-tab selected" : "type-tab"} onClick={() => setGroupTab("performers")}>Performers ({performerImages.length})</button>
    </div>
  </div>
    {groupTab === "scenes" ? (
      <div className="surface upload-panel">
        <form onSubmit={submit} className="upload-form"><label className="file-drop"><Camera size={23}/><b>{file ? file.name : "Choose a scene image"}</b><span>JPG, PNG or WebP · up to 12 MiB</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => setFile(e.target.files?.[0] || null)}/></label><label>Link to scene<select value={sceneId} onChange={e => setSceneId(e.target.value)}><option value="">Unlinked</option>{scenes.map((s: Scene) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label><button className="primary" disabled={!file || busy}>{busy ? "Saving…" : "Save image"}</button></form>
        <div className="two-col" style={{ marginTop: 10 }}>
          <label>Filter by studio<select value={studioFilter} onChange={e => setStudioFilter(e.target.value)}><option value="">All studios</option>{studios.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}</select></label>
          <label>Filter by tag<input value={tagFilter} onChange={e => setTagFilter(e.target.value)} placeholder="e.g. dp, studio" /></label>
        </div>
        {localError && <p className="error-text">{localError}</p>}
      </div>
    ) : (
      <div className="surface upload-panel">
        <div className="check-row">
          <label><input type="checkbox" checked={showNsfw} onChange={e => setShowNsfw(e.target.checked)} /> Show NSFW / Nude body parts</label>
        </div>
        <p className="helper">Upload or paste performer images inside Edit Performer. Rate each body part (1–5 ★) below to feed into Analytics.</p>
      </div>
    )}
    <div className="screenshot-grid">{displayed.map((im: Screenshot) => {
      const sc = scenes.find(s => s.id === im.sceneId);
      const perf = performers.find(p => p.id === im.performerId);
      return <article className="screenshot-card" key={im.id}>
        <div className="screenshot-preview">{imageUrls[im.id]
          ? <img src={imageUrls[im.id]} alt="Private image"/>
          : <div className="screenshot-placeholder"><Camera size={24}/><span>Private image not loaded</span></div>}</div>
        <div className="screenshot-info">
          <div className="scene-meta">
            {groupTab === "scenes"
              ? `${sc?.title || "Unlinked"}${sc?.studioId ? ` · ${studios.find(st => st.id === sc.studioId)?.name || ""}` : ""}`
              : `${perf?.name || "Performer"} · ${(im.imageSlot || "full_body").replace(/_/g, " ")} · ${(im.imageRating || "sfw").toUpperCase()}`}
          </div>
          {groupTab === "scenes" ? (
            <div className="check-row" style={{ margin: "6px 0" }}>
              <label><input type="checkbox" checked={Boolean(im.cummed)} onChange={e => void onUpdateMeta(im.id, { cummed: e.target.checked })} /> Cummed</label>
            </div>
          ) : (
            <div className="check-row" style={{ margin: "6px 0" }}>
              {[1, 2, 3, 4, 5].map(star => (
                <button
                  key={star}
                  type="button"
                  className={im.starRating && im.starRating >= star ? "type-tab selected" : "type-tab"}
                  onClick={() => void onUpdateMeta(im.id, { starRating: im.starRating === star ? null : star })}
                >
                  ★{star}
                </button>
              ))}
            </div>
          )}
          <small>{im.imageSizeBytes ? `${(im.imageSizeBytes / 1024).toFixed(0)} KiB` : "Image"}</small>
          {im.storageBackend === "supabase" && <button className="text-button" disabled={loadingImage === im.id} onClick={() => void toggleImage(im)}>
            {loadingImage === im.id ? "Loading…" : imageUrls[im.id] ? "Hide image" : "Load image"}
          </button>}
          {imageErrors[im.id] && <p className="error-text">{imageErrors[im.id]}</p>}
          {im.storageBackend === "supabase" && <button className="text-button danger-text" onClick={() => {
            if (!window.confirm("Delete this private image?")) return;
            const url = objectUrls.current.get(im.id);
            if (url) URL.revokeObjectURL(url);
            objectUrls.current.delete(im.id);
            onDelete(im);
          }}>Delete image</button>}
        </div>
      </article>;
    })}{!displayed.length && <Empty title="No images" body={groupTab === "scenes" ? "Upload a scene image above." : "No performer images match the current filter."} />}</div>
  </section>;
}

type SessionForm = {
  sceneId: string;
  viewedAt: string;
  durationMinutes: string;
  masturbated: boolean;
  ejaculated: boolean;
  satisfaction: string;
  intentionality: string;
  notes: string;
};

function toLocalDateTimeInput(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function EditSceneModal({
  scene, performers, studios, screenshots, onMediaChange, onClose, onSave
}: {
  scene: Scene;
  performers: Performer[];
  studios: Studio[];
  screenshots: Screenshot[];
  onMediaChange: () => Promise<void>;
  onClose: () => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
}) {
  const [form, setForm] = useState({
    title: scene.title,
    sourceUrl: scene.sourceUrl || "",
    releaseDate: scene.releaseDate || "",
    durationSeconds: scene.durationSeconds !== null ? String(scene.durationSeconds) : "",
    studioId: scene.studioId || "",
    director: scene.director || "",
    performerIds: [...(scene.performerIds || [])],
    contentCategories: [...(scene.contentCategories || [])],
    genreTags: scene.genreTags || "",
    notes: scene.notes || "",
  });
  const [imageRating, setImageRating] = useState<ImageRating>("sfw");
  const [mediaError, setMediaError] = useState("");
  const [busy, setBusy] = useState(false);
  const sceneImage = screenshots.find(im => im.sceneId === scene.id);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) return;
    setBusy(true);
    try {
      await onSave({
        ...form,
        title: form.title.trim(),
        durationSeconds: form.durationSeconds ? Number(form.durationSeconds) : null,
      });
    } finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div className="modal">
    <div className="modal-head"><div><div className="eyebrow">EDIT SCENE</div><h2>{scene.title}</h2></div><button className="icon-btn" onClick={onClose}><X/></button></div>
    <form onSubmit={e => void submit(e)} className="modal-form">
      <label>Scene title<input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} required/></label>
      <label>Source URL<input type="url" value={form.sourceUrl} onChange={e => setForm({ ...form, sourceUrl: e.target.value })}/></label>
      <div className="two-col"><label>Studio<select value={form.studioId} onChange={e => setForm({ ...form, studioId: e.target.value })}><option value="">Independent / none</option>{studios.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label><label>Director<input value={form.director} onChange={e => setForm({ ...form, director: e.target.value })} placeholder="Director name"/></label></div>
      <label>Release date<input type="date" value={form.releaseDate} onChange={e => setForm({ ...form, releaseDate: e.target.value })}/></label>
      <label>Performers<select multiple size={5} value={form.performerIds} onChange={e => setForm({ ...form, performerIds: Array.from(e.target.selectedOptions).map(o => o.value) })}>{performers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Scene categories<select multiple size={5} value={form.contentCategories} onChange={e => setForm({ ...form, contentCategories: Array.from(e.target.selectedOptions).map(o => o.value) })}>{SCENE_CONTENT_CATEGORIES.map(c => <option key={c} value={c}>{c.replace(/-/g, " ")}</option>)}</select></label>
      <div className="two-col"><label>Duration (seconds)<input type="number" min="1" value={form.durationSeconds} onChange={e => setForm({ ...form, durationSeconds: e.target.value })}/></label><label>Tags<input value={form.genreTags} onChange={e => setForm({ ...form, genreTags: e.target.value })}/></label></div>
      <label>Notes<textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}/></label>
      <details className="rate-details">
        <summary>Scene image (max 1 · {sceneImage ? `${(sceneImage.imageRating || "sfw").toUpperCase()} uploaded` : "none"})</summary>
        <div className="check-row" style={{ marginTop: 8 }}>
          <label>
            Visibility:
            <select value={imageRating} onChange={e => setImageRating(e.target.value as ImageRating)}>
              <option value="sfw">SFW</option>
              <option value="nude">Nude</option>
            </select>
          </label>
          <label className="secondary" style={{ cursor: "pointer", padding: "4px 8px", borderRadius: 6 }}>
            {sceneImage ? "Replace image" : "Upload image"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={e => {
                const file = e.target.files?.[0];
                e.currentTarget.value = "";
                if (!file) return;
                void (async () => {
                  setBusy(true);
                  setMediaError("");
                  try {
                    if (sceneImage) await deleteScreenshot(sceneImage);
                    await uploadScreenshot(file, scene.id, { imageRating });
                    await onMediaChange();
                  } catch (err) {
                    setMediaError(message(err));
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            />
          </label>
          {sceneImage && (
            <button type="button" className="text-button danger-text" onClick={() => {
              void (async () => {
                setBusy(true);
                try { await deleteScreenshot(sceneImage); await onMediaChange(); }
                finally { setBusy(false); }
              })();
            }}>Remove</button>
          )}
        </div>
        {mediaError && <p className="error-text">{mediaError}</p>}
        <div
          tabIndex={0}
          onPaste={e => {
            const imgItem = Array.from(e.clipboardData.items).find(item => item.type.startsWith("image/"));
            const file = imgItem?.getAsFile();
            if (!file) return;
            e.preventDefault();
            void (async () => {
              setBusy(true);
              setMediaError("");
              try {
                if (sceneImage) await deleteScreenshot(sceneImage);
                await uploadScreenshot(file, scene.id, { imageRating });
                await onMediaChange();
              } catch (err) {
                setMediaError(message(err));
              } finally {
                setBusy(false);
              }
            })();
          }}
          style={{
            marginTop: 8,
            padding: "10px 12px",
            border: "1px dashed #3a414d",
            borderRadius: 8,
            fontSize: 12,
            color: "#969eac",
            cursor: "pointer",
          }}
        >
          Click here and press <strong>Cmd+V / Ctrl+V</strong> to paste a copied image ({imageRating.toUpperCase()}).
        </div>
      </details>
      <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button></div>
    </form>
  </div></div>;
}

function EditSessionModal({
  session, scenes, onClose, onSave
}: {
  session: Session;
  scenes: Scene[];
  onClose: () => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
}) {
  const [form, setForm] = useState<SessionForm>({
    sceneId: session.sceneId || "",
    viewedAt: toLocalDateTimeInput(session.viewedAt),
    durationMinutes: session.durationMinutes !== null ? String(session.durationMinutes) : "",
    masturbated: session.masturbated,
    ejaculated: session.ejaculated,
    satisfaction: session.satisfaction !== null ? String(session.satisfaction) : "",
    intentionality: session.intentionality !== null ? String(session.intentionality) : "",
    notes: session.notes || "",
  });
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave({
        ...form,
        viewedAt: form.viewedAt ? new Date(form.viewedAt).toISOString() : session.viewedAt,
        durationMinutes: form.durationMinutes ? Number(form.durationMinutes) : null,
        satisfaction: form.satisfaction ? Number(form.satisfaction) : null,
        intentionality: form.intentionality ? Number(form.intentionality) : null,
      });
    } finally { setBusy(false); }
  }
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div className="modal">
    <div className="modal-head"><div><div className="eyebrow">EDIT JOURNAL ENTRY</div><h2>Update viewing session</h2></div><button className="icon-btn" onClick={onClose}><X/></button></div>
    <form onSubmit={e => void submit(e)} className="modal-form">
      <label>Scene<select value={form.sceneId} onChange={e => setForm({ ...form, sceneId: e.target.value })}><option value="">Unlinked session</option>{scenes.map(s => <option value={s.id} key={s.id}>{s.title}</option>)}</select></label>
      <div className="two-col"><label>Viewed at<input type="datetime-local" value={form.viewedAt} onChange={e => setForm({ ...form, viewedAt: e.target.value })}/></label><label>Duration (minutes)<input type="number" min="0" value={form.durationMinutes} onChange={e => setForm({ ...form, durationMinutes: e.target.value })}/></label></div>
      <div className="two-col"><label>Satisfaction (1–10)<input type="number" min="1" max="10" value={form.satisfaction} onChange={e => setForm({ ...form, satisfaction: e.target.value })}/></label><label>Intentionality (1–10)<input type="number" min="1" max="10" value={form.intentionality} onChange={e => setForm({ ...form, intentionality: e.target.value })}/></label></div>
      <div className="check-row"><label><input type="checkbox" checked={form.masturbated} onChange={e => setForm({ ...form, masturbated: e.target.checked })}/> Masturbated</label><label><input type="checkbox" checked={form.ejaculated} onChange={e => setForm({ ...form, ejaculated: e.target.checked })}/> Ejaculated</label></div>
      <label>Notes<textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })}/></label>
      <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button></div>
    </form>
  </div></div>;
}

type AddModalProps = {
  onClose: () => void;
  tab: Tab;
  scenes: Scene[];
  performers: Performer[];
  studios: Studio[];
  onScene: (data: typeof blankScene, metadata: ImportedSceneMetadata | null) => Promise<void>;
  onPerformer: (data: typeof blankPerformer) => Promise<void>;
  onStudio: (data: typeof blankStudio) => Promise<void>;
  onSession: (data: SessionForm) => Promise<void>;
};

function AddModal({
  onClose,
  tab,
  scenes,
  performers,
  studios,
  onScene,
  onPerformer,
  onStudio,
  onSession
}: AddModalProps) {
  const defaultType = tab === "scenes" ? "scene" : tab === "performers" ? "performer" : tab === "studios" ? "studio" : tab === "journal" ? "session" : "scene";
  const [type, setType] = useState(defaultType);
  const [scene, setScene] = useState(blankScene); const [performer, setPerformer] = useState(blankPerformer); const [studio, setStudio] = useState(blankStudio);
  const [session, setSession] = useState<SessionForm>({ sceneId: "", viewedAt: toLocalDateTimeInput(), durationMinutes: "", masturbated: false, ejaculated: false, satisfaction: "", intentionality: "", notes: "" });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const [importError, setImportError] = useState("");
  const [pasteMessage, setPasteMessage] = useState("");
  const [importedMetadata, setImportedMetadata] = useState<ImportedSceneMetadata | null>(null);
  const [sceneSearchQuery, setSceneSearchQuery] = useState("");
  const [scenePasteText, setScenePasteText] = useState("");
  const [performerPasteText, setPerformerPasteText] = useState("");
  const [fetchingSceneUrl, setFetchingSceneUrl] = useState(false);

  async function fetchSceneFromUrl(targetUrl = scene.sourceUrl) {
    const trimmed = targetUrl.trim();
    if (!trimmed) {
      setImportError("Paste a public scene URL first.");
      return;
    }
    setFetchingSceneUrl(true);
    setImportError("");
    setPasteMessage("");
    try {
      const { data: sessionData, error: sessionErr } = await requireSupabase().auth.getSession();
      if (sessionErr) throw sessionErr;
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Sign in before fetching scene metadata.");
      const response = await fetch("/api/scene-metadata", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ url: trimmed }),
      });
      const payload = (await response.json()) as ImportedSceneMetadata & { error?: string };
      if (!response.ok) {
        throw new Error(payload.error || `Could not fetch metadata (HTTP ${response.status}).`);
      }
      applyImportedMetadata(payload, trimmed);
      setPasteMessage("Fetched metadata from URL. Review the fields before saving.");
    } catch (e) {
      setImportError(message(e));
    } finally {
      setFetchingSceneUrl(false);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      if (type === "scene") { if (!scene.title.trim()) throw new Error("Scene title is required."); await onScene(scene, importedMetadata); }
      if (type === "performer") { if (!performer.name.trim()) throw new Error("Performer name is required."); await onPerformer(performer); }
      if (type === "studio") { if (!studio.name.trim()) throw new Error("Studio name is required."); await onStudio(studio); }
      if (type === "session") await onSession(session);
    } catch (e) { setErr(message(e)); }
    finally { setBusy(false); }
  }
  const setS = <K extends keyof typeof blankScene>(key: K, value: (typeof blankScene)[K]) => {
    setScene(old => ({ ...old, [key]: value }));
  };
  function applyImportedMetadata(metadata: ImportedSceneMetadata, sourceUrl = scene.sourceUrl) {
    setImportedMetadata(metadata);
    setScene(old => ({
      ...old,
      sourceUrl,
      title: metadata.title || old.title,
      releaseDate: metadata.releaseDate || old.releaseDate,
      durationSeconds: metadata.durationSeconds === null ? old.durationSeconds : String(metadata.durationSeconds),
      studioId: old.studioId || studios.find(item =>
        item.name.trim().toLocaleLowerCase() === metadata.studio?.name.trim().toLocaleLowerCase()
      )?.id || "",
      performerIds: [...new Set([
        ...old.performerIds,
        ...metadata.performers.map(person =>
          performers.find(item => item.name.trim().toLocaleLowerCase() === person.name.trim().toLocaleLowerCase())?.id
        ).filter((id): id is string => Boolean(id))
      ])],
      genreTags: metadata.tags.length ? metadata.tags.join(", ") : old.genreTags
    }));
  }
  function parseScenePaste() {
    const lines = pastedLines(scenePasteText);
    if (!lines.length) {
      setImportError("Paste scene details from the page first.");
      setPasteMessage("");
      return;
    }
    const fullText = lines.join("\n");
    const loweredText = fullText.toLowerCase();

    const pastedTitle = pastedField(lines, "title|scene title|name") || lines[0]?.slice(0, 180) || "";
    const title = pastedTitle || scene.title.trim();
    const labeledStudio = pastedField(lines, "studio|site|producer");
    const matchedSavedStudio = studios.find(st => loweredText.includes(st.name.toLowerCase()));
    const studioName = labeledStudio || matchedSavedStudio?.name || "";

    const labeledPerformers = pastedField(lines, "performers|performer|actors|models|cast")
      .split(/[,;|]/).map(value => value.trim()).filter(Boolean).slice(0, 40);
    const matchedSavedPerformers = performers
      .filter(p => {
        const names = [p.name, ...(p.aliases ? p.aliases.split(",") : [])].map(n => n.trim().toLowerCase()).filter(Boolean);
        return names.some(n => n.length >= 3 && loweredText.includes(n));
      })
      .map(p => p.name);
    const performerNames = [...new Set([...labeledPerformers, ...matchedSavedPerformers])].slice(0, 40);

    const tags = pastedField(lines, "tags|genres|genre")
      .split(/[,;|]/).map(value => value.trim()).filter(Boolean).slice(0, 30);

    const labeledCategories = pastedCategories(pastedField(lines, "categories|scene categories"));
    const inferredCategories = SCENE_CONTENT_CATEGORIES.filter(cat =>
      loweredText.includes(cat.replace(/-/g, " ")) || (cat === "double-penetration" && /\bdp\b/i.test(fullText))
    );
    const categories = [...new Set([...labeledCategories, ...inferredCategories])];

    const releaseDate = pastedDate(pastedField(lines, "release date|released|date published|date") || fullText);
    const durationSeconds = pastedDuration(pastedField(lines, "duration|length|runtime|run time") || fullText);
    const detectedUrl = pastedUrl(lines);

    const metadata: ImportedSceneMetadata = {
      title,
      releaseDate,
      durationSeconds,
      studio: studioName ? { name: studioName.slice(0, 180), website: "" } : null,
      performers: performerNames.map(name => ({ name: name.slice(0, 180), aliases: "", profileUrl: "" })),
      tags
    };
    applyImportedMetadata(metadata, detectedUrl || scene.sourceUrl);
    if (categories.length) setScene(old => ({ ...old, contentCategories: categories }));
    setImportError("");
    setPasteMessage("Fields filled from pasted text (worked with or without labels). Review before saving.");
  }
  function parsePerformerPaste() {
    const lines = pastedLines(performerPasteText);
    if (!lines.length) {
      setImportError("Paste performer details from the page first.");
      setPasteMessage("");
      return;
    }
    const pastedName = pastedField(lines, "stage name|performer|name");
    const name = pastedName || performer.name.trim();
    const aliases = pastedField(lines, "aliases|also known as|aka");
    const profileUrl = pastedField(lines, "profile url|url|link") || pastedUrl(lines);
    if (!pastedName && !aliases && !profileUrl) {
      setImportError("No performer fields recognized. Try labeled lines such as Name:, Aliases:, and Profile URL:.");
      setPasteMessage("");
      return;
    }
    setPerformer(old => ({
      ...old,
      name: name || old.name,
      aliases: aliases || old.aliases,
      profileUrl: profileUrl || old.profileUrl
    }));
    setImportError("");
    setPasteMessage("Fields filled from your pasted text. Review them before saving.");
  }
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div className="modal"><div className="modal-head"><div><div className="eyebrow">ADD TO YOUR ARCHIVE</div><h2>New record</h2></div><button className="icon-btn" onClick={onClose}><X/></button></div><div className="type-tabs">{[["scene","Scene"],["performer","Performer"],["studio","Studio"],["session","Journal entry"]].map(([v,l]) => <button key={v} className={type === v ? "type-tab selected" : "type-tab"} onClick={() => setType(v)}>{l}</button>)}</div><form onSubmit={submit} className="modal-form">
    {type === "scene" && <>
      <label>Source URL
        <div className="import-row">
          <input
            type="url"
            value={scene.sourceUrl}
            onChange={e => setS("sourceUrl", e.target.value)}
            placeholder="https://www.deeper.com/videos/..."
          />
          <button
            type="button"
            className="secondary"
            disabled={!scene.sourceUrl.trim() || fetchingSceneUrl}
            onClick={() => void fetchSceneFromUrl()}
          >
            {fetchingSceneUrl ? "Fetching…" : "Fetch details"}
          </button>
        </div>
      </label>
      <details className="rate-details">
        <summary>Or search NaughtyBlog / paste scene text</summary>
        <label>Search NaughtyBlog
          <div className="import-row">
            <input value={sceneSearchQuery} onChange={e => setSceneSearchQuery(e.target.value)} placeholder="Scene title or performer"/>
            <button type="button" className="secondary" disabled={!sceneSearchQuery.trim()} onClick={() => window.open(
              siteSearchUrl("naughtyblog.st", sceneSearchQuery), "_blank", "noopener,noreferrer"
            )}>Search</button>
          </div>
        </label>
        <label>Paste scene details<textarea value={scenePasteText} onChange={e => {
          setScenePasteText(e.target.value);
          setImportError("");
          setPasteMessage("");
        }} placeholder={"Title: ...\nStudio: ...\nPerformers: ...\nRelease date: ...\nDuration: ...\nTags: ...\nCategories: vaginal, anal, threesome"} maxLength={50000}/></label>
        <button type="button" className="secondary" onClick={parseScenePaste}>Fill fields from pasted text</button>
      </details>
      {importError && <p className="error-text">{importError}</p>}
      {pasteMessage && <p className="helper">{pasteMessage}</p>}
      {importedMetadata && <p className="helper">
        {importedMetadata.studio ? `Studio: ${importedMetadata.studio.name}. ` : ""}
        {importedMetadata.performers.length
          ? `Performers: ${importedMetadata.performers.map(person => person.name).join(", ")}. Missing directory entries will be added when you save.`
          : "Review the imported fields before saving."}
      </p>}
      <label>Scene title<input value={scene.title} onChange={e => setS("title",e.target.value)} required/></label>
      <div className="two-col"><label>Studio<select value={scene.studioId} onChange={e => setS("studioId",e.target.value)}><option value="">Auto / none</option>{studios.map((s: Studio) => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label><label>Director<input value={scene.director} onChange={e => setS("director", e.target.value)} placeholder="Director name"/></label></div>
      <label>Release date<input type="date" value={scene.releaseDate} onChange={e => setS("releaseDate",e.target.value)}/></label>
      <label>Performers ({scene.performerIds.length} selected)
        <select
          value=""
          onChange={e => {
            const id = e.target.value;
            if (id && !scene.performerIds.includes(id)) {
              setS("performerIds", [...scene.performerIds, id]);
            }
          }}
        >
          <option value="">+ Quick-add saved performer…</option>
          {performers.filter((p: Performer) => !scene.performerIds.includes(p.id)).map((p: Performer) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <div className="tag-row" style={{ marginTop: 6, marginBottom: 6 }}>
          {performers.map((p: Performer) => {
            const selected = scene.performerIds.includes(p.id);
            return (
              <button
                key={p.id}
                type="button"
                className={selected ? "type-tab selected" : "type-tab"}
                onClick={() => setS(
                  "performerIds",
                  selected
                    ? scene.performerIds.filter(id => id !== p.id)
                    : [...scene.performerIds, p.id]
                )}
              >
                {selected ? "✓ " : "+ "}{p.name}
              </button>
            );
          })}
        </div>
        <small>Use the dropdown or click chips to add/remove multiple performers (including male co-stars).</small>
      </label>
      <label>Scene categories ({scene.contentCategories.length} selected)
        <div className="tag-row" style={{ marginTop: 6, marginBottom: 6 }}>
          {SCENE_CONTENT_CATEGORIES.map(category => {
            const selected = scene.contentCategories.includes(category);
            return (
              <button
                key={category}
                type="button"
                className={selected ? "type-tab selected" : "type-tab"}
                onClick={() => setS(
                  "contentCategories",
                  selected
                    ? scene.contentCategories.filter(c => c !== category)
                    : [...scene.contentCategories, category]
                )}
              >
                {selected ? "✓ " : "+ "}{category.replace(/-/g, " ")}
              </button>
            );
          })}
        </div>
      </label>
      <div className="two-col"><label>Duration (seconds)<input type="number" min="1" value={scene.durationSeconds} onChange={e => setS("durationSeconds",e.target.value)}/></label><label>Tags<input value={scene.genreTags} onChange={e => setS("genreTags",e.target.value)} placeholder="comma-separated tags"/></label></div>
      <label>Notes<textarea value={scene.notes} onChange={e => setS("notes",e.target.value)}/></label>
    </>}
    {type === "performer" && <>
      <label>Performer name<input value={performer.name} onChange={e => setPerformer({...performer,name:e.target.value})} required/></label>
      <button type="button" className="secondary" disabled={!performer.name.trim()} onClick={() => window.open(
        siteSearchUrl("babepedia.com", performer.name), "_blank", "noopener,noreferrer"
      )}>Search Babepedia</button>
      <p className="helper">Search opens Google with a Babepedia-only query; Google receives the performer name only when you click Search. Copy profile text and paste it here. Pasted text is parsed in this browser and is not uploaded.</p>
      <label>Paste profile details<textarea value={performerPasteText} onChange={e => {
        setPerformerPasteText(e.target.value);
        setImportError("");
        setPasteMessage("");
      }} placeholder={"Name: ...\nAliases: ...\nProfile URL: ..."} maxLength={50000}/></label>
      <button type="button" className="secondary" onClick={parsePerformerPaste}>Fill fields from pasted text</button>
      {importError && <p className="error-text">{importError}</p>}
      {pasteMessage && <p className="helper">{pasteMessage}</p>}
      <label>Aliases<input value={performer.aliases} onChange={e => setPerformer({...performer,aliases:e.target.value})}/></label>
      <label>Public profile URL<input type="url" value={performer.profileUrl} onChange={e => setPerformer({...performer,profileUrl:e.target.value})}/></label>
      <label>Notes<textarea value={performer.notes} onChange={e => setPerformer({...performer,notes:e.target.value})}/></label>
    </>}
    {type === "studio" && <><label>Studio name<input value={studio.name} onChange={e => setStudio({...studio,name:e.target.value})} required/></label><label>Website<input type="url" value={studio.website} onChange={e => setStudio({...studio,website:e.target.value})}/></label></>}
    {type === "session" && <><label>Scene<select value={session.sceneId} onChange={e => setSession({...session,sceneId:e.target.value})}><option value="">Unlinked session</option>{scenes.map((s: Scene) => <option value={s.id} key={s.id}>{s.title}</option>)}</select></label><div className="two-col"><label>Viewed at<input type="datetime-local" value={session.viewedAt} onChange={e => setSession({...session,viewedAt:e.target.value})}/></label><label>Duration (minutes)<input type="number" min="0" value={session.durationMinutes} onChange={e => setSession({...session,durationMinutes:e.target.value})}/></label></div><div className="two-col"><label>Satisfaction (1–10)<input type="number" min="1" max="10" value={session.satisfaction} onChange={e => setSession({...session,satisfaction:e.target.value})}/></label><label>Intentionality (1–10)<input type="number" min="1" max="10" value={session.intentionality} onChange={e => setSession({...session,intentionality:e.target.value})}/></label></div><div className="check-row"><label><input type="checkbox" checked={session.masturbated} onChange={e => setSession({...session,masturbated:e.target.checked})}/> Masturbated</label><label><input type="checkbox" checked={session.ejaculated} onChange={e => setSession({...session,ejaculated:e.target.checked})}/> Ejaculated</label></div><label>Notes<textarea value={session.notes} onChange={e => setSession({...session,notes:e.target.value})}/></label></>}
    {err && <p className="error-text">{err}</p>}<div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save record"}</button></div>
  </form></div></div>;
}
