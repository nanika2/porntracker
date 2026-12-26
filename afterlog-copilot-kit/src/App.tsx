import { useEffect, useMemo, useState } from "react";
import {
  Activity, BarChart3, BookOpen, Camera, Clapperboard, Film, LogOut, Plus, Search,
  Settings, ShieldCheck, Star, Trash2, Users, X, Download, Menu, LockKeyhole
} from "lucide-react";
import {
  createUserWithEmailAndPassword, onAuthStateChanged, signInWithEmailAndPassword,
  signOut, User
} from "firebase/auth";
import { doc, getDoc, setDoc } from "firebase/firestore";
import { auth, db } from "./firebase";
import {
  analyzeScreenshot, createItem, deleteScreenshot, exportUserData, listPerformers,
  listRatings, listScenes, listScreenshots, listSessions, listStudios, removeItem,
  uploadScreenshot, updateItem
} from "./services";
import type { Performer, Studio, Scene, Session, Rating, Screenshot } from "./types";

type Tab = "overview" | "scenes" | "performers" | "studios" | "journal" | "screenshots" | "analytics";
const blankScene = { title: "", sourceUrl: "", releaseDate: "", durationSeconds: "", studioId: "", performerIds: [] as string[], genreTags: "", notes: "" };
const blankPerformer = { name: "", aliases: "", profileUrl: "", notes: "" };
const blankStudio = { name: "", website: "" };

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");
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
  const [mobileNav, setMobileNav] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");

  useEffect(() => onAuthStateChanged(auth, async current => {
    setUser(current); setAuthReady(true);
    if (current) {
      try {
        const profile = doc(db, "users", current.uid);
        const snap = await getDoc(profile);
        if (!snap.exists()) await setDoc(profile, { email: current.email || "", createdAt: new Date().toISOString() });
      } catch (e) { setError(message(e)); }
    }
  }), []);

  async function refresh() {
    if (!auth.currentUser) return;
    setLoading(true); setError("");
    try {
      const [s, p, st, se, r, im] = await Promise.all([
        listScenes(), listPerformers(), listStudios(), listSessions(), listRatings(), listScreenshots()
      ]);
      setScenes(s); setPerformers(p); setStudios(st); setSessions(se); setRatings(r); setScreenshots(im);
    } catch (e) { setError(message(e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { if (user) void refresh(); }, [user]);

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try { await fn(); await refresh(); setShowAdd(false); }
    catch (e) { setError(message(e)); }
  }
  async function submitAuth(e: React.FormEvent) {
    e.preventDefault(); setError("");
    try {
      if (authMode === "register") await createUserWithEmailAndPassword(auth, email.trim(), password);
      else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (e) { setError(message(e)); }
  }
  async function downloadExport() {
    const data = await exportUserData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const a = document.createElement("a");
    a.href = url; a.download = "afterlog-export.json"; a.click(); URL.revokeObjectURL(url);
  }

  const filteredScenes = useMemo(() => scenes.filter(s => {
    const q = queryText.toLowerCase();
    const performerNames = s.performerIds.map(id => performers.find(p => p.id === id)?.name || "").join(" ");
    return `${s.title} ${s.genreTags} ${performerNames}`.toLowerCase().includes(q);
  }), [scenes, performers, queryText]);

  if (!authReady) return <div className="center-screen"><div className="loader" />Loading Afterlog</div>;
  if (!user) return <AuthScreen email={email} setEmail={setEmail} password={password} setPassword={setPassword}
    mode={authMode} setMode={setAuthMode} submit={submitAuth} error={error} />;

  const nav: { id: Tab; label: string; icon: any }[] = [
    { id: "overview", label: "Overview", icon: BarChart3 }, { id: "scenes", label: "Scenes", icon: Film },
    { id: "performers", label: "Performers", icon: Users }, { id: "studios", label: "Studios", icon: Clapperboard },
    { id: "journal", label: "Journal", icon: Activity }, { id: "screenshots", label: "AI inbox", icon: Camera },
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
        <button className="nav-item" onClick={() => signOut(auth)}><LogOut size={17}/>Sign out</button>
        <div className="user-chip"><div className="avatar">{(user.email || "U")[0].toUpperCase()}</div><span>{user.email}</span></div>
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><button className="mobile-menu icon-btn" onClick={() => setMobileNav(!mobileNav)}><Menu/></button>
        <div><div className="eyebrow">PERSONAL ARCHIVE</div><h1>{nav.find(n => n.id === tab)?.label}</h1></div>
        <div className="top-actions"><span className="secure-pill"><LockKeyhole size={13}/> PRIVATE</span><button className="primary" onClick={() => setShowAdd(true)}><Plus size={16}/> Add new</button></div>
      </header>
      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={16}/></button></div>}
      {loading && <div className="loading-line" />}
      {tab === "overview" && <Overview scenes={scenes} performers={performers} sessions={sessions} ratings={ratings} screenshots={screenshots} setTab={setTab}/>}
      {tab === "scenes" && <section><div className="section-head"><div><h2>Scene library</h2><p>Catalogue scenes and connect performers.</p></div><div className="searchbox"><Search size={16}/><input value={queryText} onChange={e => setQueryText(e.target.value)} placeholder="Search titles, tags, performers"/></div></div>
        <div className="scene-grid">{filteredScenes.map(s => <SceneCard key={s.id} scene={s} performers={performers} studios={studios} ratings={ratings} onDelete={() => act(() => removeItem("scenes", s.id))} onRate={(v, notes) => act(() => createItem("ratings", { sceneId: s.id, overall: v, performance: null, production: null, notes }))}/>)}
        {!filteredScenes.length && <Empty title="No scenes yet" body="Add a scene to start building your catalogue."/>}</div></section>}
      {tab === "performers" && <section><div className="section-head"><div><h2>Performers</h2><p>Manually maintain verified performer records.</p></div></div><div className="entity-grid">{performers.map(p => <article className="entity-card" key={p.id}><div className="entity-icon"><Users/></div><div className="entity-content"><h3>{p.name}</h3><p>{p.aliases || "No aliases recorded"}</p><small>{scenes.filter(s => s.performerIds.includes(p.id)).length} linked scenes</small>{p.profileUrl && <a href={p.profileUrl} target="_blank" rel="noreferrer">Public profile ↗</a>}</div><button className="icon-btn danger-icon" title="Delete" onClick={() => act(() => removeItem("performers", p.id))}><Trash2 size={16}/></button></article>)}{!performers.length && <Empty title="No performers" body="Add performer records from the Add new menu."/></div></section>}
      {tab === "studios" && <section><div className="section-head"><div><h2>Studios</h2><p>Production labels and sources.</p></div></div><div className="entity-grid">{studios.map(s => <article className="entity-card" key={s.id}><div className="entity-icon"><Clapperboard/></div><div className="entity-content"><h3>{s.name}</h3><p>{s.website || "No website recorded"}</p><small>{scenes.filter(x => x.studioId === s.id).length} scenes</small></div><button className="icon-btn danger-icon" onClick={() => act(() => removeItem("studios", s.id))}><Trash2 size={16}/></button></article>)}{!studios.length && <Empty title="No studios" body="Add a studio from the Add new menu."/></div></section>}
      {tab === "journal" && <Journal sessions={sessions} scenes={scenes} onDelete={id => act(() => removeItem("sessions", id))}/>}
      {tab === "screenshots" && <ScreenshotInbox screenshots={screenshots} scenes={scenes} onUpload={async (file, sceneId) => {
        const uploaded = await uploadScreenshot(file, sceneId); await refresh();
        try {
          const analysis = await analyzeScreenshot(uploaded.storagePath, file.type);
          await updateItem("screenshots", uploaded.id, { visiblePeopleCount: analysis.visiblePeopleCount, description: analysis.description, confidence: analysis.confidence, analysisStatus: "analysed" });
        } catch (e) { await updateItem("screenshots", uploaded.id, { analysisStatus: `uploaded - ${message(e)}` }); }
        await refresh();
      }} onDelete={item => act(() => deleteScreenshot(item))}/>}
      {tab === "analytics" && <Analytics sessions={sessions} ratings={ratings} scenes={scenes}/>}
    </main>
    {showAdd && <AddModal onClose={() => setShowAdd(false)} tab={tab} scenes={scenes} performers={performers} studios={studios}
      onScene={data => act(() => createItem("scenes", { ...data, durationSeconds: data.durationSeconds ? Number(data.durationSeconds) : null }))}
      onPerformer={data => act(() => createItem("performers", data))}
      onStudio={data => act(() => createItem("studios", data))}
      onSession={data => act(() => createItem("sessions", { ...data, durationMinutes: data.durationMinutes ? Number(data.durationMinutes) : null, satisfaction: data.satisfaction ? Number(data.satisfaction) : null, intentionality: data.intentionality ? Number(data.intentionality) : null, viewedAt: new Date().toISOString() }))}/>}
  </div>;
}

function message(e: unknown) {
  if (e && typeof e === "object" && "message" in e) return String((e as {message: unknown}).message);
  return "Something went wrong. Check your connection and Firebase configuration.";
}

function AuthScreen({ email, setEmail, password, setPassword, mode, setMode, submit, error }: any) {
  return <div className="auth-screen"><div className="auth-card"><div className="brand centered"><span className="brand-mark">A</span><span>AFTERLOG</span></div><p className="eyebrow centered-text">PRIVATE PERSONAL ARCHIVE</p><h1>{mode === "login" ? "Welcome back." : "Create your workspace."}</h1><p className="muted">A private place to catalogue media and reflect on your habits.</p>
    <form onSubmit={submit}><label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email"/></label><label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoComplete={mode === "login" ? "current-password" : "new-password"}/></label>{error && <p className="error-text">{error}</p>}<button className="primary full">{mode === "login" ? "Sign in" : "Create account"}</button></form>
    <p className="auth-switch">{mode === "login" ? "New here?" : "Already registered?"} <button onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "Create an account" : "Sign in"}</button></p><div className="auth-foot"><ShieldCheck size={15}/> Account-scoped database and storage rules</div></div></div>;
}

function Overview({ scenes, performers, sessions, ratings, screenshots, setTab }: any) {
  const count = sessions.length;
  const mast = sessions.filter((s: Session) => s.masturbated).length;
  const avg = sessions.filter((s: Session) => s.satisfaction).reduce((a: number, s: Session) => a + (s.satisfaction || 0), 0) / (sessions.filter((s: Session) => s.satisfaction).length || 1);
  const recent = sessions.slice(0, 5);
  return <section><div className="welcome-row"><div><h2>Your archive, at a glance.</h2><p>Track what you choose to record. No streaks, scores or pressure.</p></div><div className="welcome-mark"><BookOpen size={30}/></div></div>
    <div className="stat-grid"><Stat icon={Film} label="Scenes catalogued" value={scenes.length}/><Stat icon={Users} label="Performers" value={performers.length}/><Stat icon={Activity} label="Sessions logged" value={count}/><Stat icon={Camera} label="Screenshots" value={screenshots.length}/></div>
    <div className="content-grid"><div className="surface"><div className="surface-head"><h3>Recent sessions</h3><button className="text-button" onClick={() => setTab("journal")}>View journal ↗</button></div>{recent.length ? recent.map((s: Session) => <div className="recent-row" key={s.id}><div className="recent-icon"><Activity size={17}/></div><div className="recent-main"><b>{s.sceneId ? scenes.find((x: Scene) => x.id === s.sceneId)?.title || "Deleted scene" : "Unlinked session"}</b><small>{new Date(s.viewedAt).toLocaleString()}</small></div><span className="subtle-tag">{s.masturbated ? "Masturbation logged" : "Viewing logged"}</span></div>) : <Empty title="Nothing logged yet" body="Your first journal entry will appear here."/>}</div>
      <div className="surface"><div className="surface-head"><h3>Personal snapshot</h3><Star size={17}/></div><div className="snapshot"><span>Sessions marked masturbation</span><strong>{mast}</strong></div><div className="snapshot"><span>Average satisfaction</span><strong>{sessions.some((s: Session) => s.satisfaction) ? avg.toFixed(1) + "/10" : "—"}</strong></div><div className="snapshot"><span>Ratings submitted</span><strong>{ratings.length}</strong></div><p className="helper">These are descriptive records, not targets to optimise.</p></div></div>
  </section>;
}
function Stat({ icon: Icon, label, value }: any) { return <article className="stat-card"><div className="stat-top"><span>{label}</span><Icon size={18}/></div><strong>{value}</strong></article>; }
function Empty({ title, body }: any) { return <div className="empty-state"><div className="empty-symbol"><BookOpen size={22}/></div><b>{title}</b><p>{body}</p></div>; }

function SceneCard({ scene, performers, studios, ratings, onDelete, onRate }: any) {
  const names = scene.performerIds.map((id: string) => performers.find((p: Performer) => p.id === id)?.name).filter(Boolean);
  const sceneRatings = ratings.filter((r: Rating) => r.sceneId === scene.id);
  const avg = sceneRatings.length ? sceneRatings.reduce((n: number, r: Rating) => n + r.overall, 0) / sceneRatings.length : null;
  const [rating, setRating] = useState("7"); const [notes, setNotes] = useState("");
  return <article className="scene-card"><div className="scene-card-top"><div className="scene-poster"><Film size={25}/></div><button className="icon-btn danger-icon" onClick={onDelete} title="Delete scene"><Trash2 size={16}/></button></div><div className="scene-body"><div className="scene-meta">{studios.find((x: Studio) => x.id === scene.studioId)?.name || "Independent"}{scene.releaseDate ? ` · ${scene.releaseDate}` : ""}</div><h3>{scene.title}</h3><p className="performer-list">{names.join(" · ") || "No performers linked"}</p>{scene.genreTags && <div className="tag-row">{scene.genreTags.split(",").map((t: string) => <span className="tag" key={t}>{t.trim()}</span>)}</div>}
    <div className="scene-footer"><span>{avg === null ? "Not rated" : `★ ${avg.toFixed(1)} · ${sceneRatings.length} rating(s)`}</span>{scene.sourceUrl && <a href={scene.sourceUrl} target="_blank" rel="noreferrer">Source ↗</a>}</div>
    <details className="rate-details"><summary>Add personal rating</summary><form onSubmit={e => { e.preventDefault(); onRate(Number(rating), notes); }}><select value={rating} onChange={e => setRating(e.target.value)}>{Array.from({length: 21}, (_, i) => i * .5).map(v => <option key={v} value={v}>{v.toFixed(1)} / 10</option>)}</select><input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes"/><button className="small-primary">Save rating</button></form></details>
  </div></article>;
}

function Journal({ sessions, scenes, onDelete }: any) {
  return <section><div className="section-head"><div><h2>Viewing journal</h2><p>Optional notes on viewing, masturbation and satisfaction.</p></div></div><div className="surface table-surface"><table><thead><tr><th>Date</th><th>Scene</th><th>Duration</th><th>Masturbated</th><th>Ejaculated</th><th>Satisfaction</th><th>Intentionality</th><th></th></tr></thead><tbody>{sessions.map((s: Session) => <tr key={s.id}><td>{new Date(s.viewedAt).toLocaleString()}</td><td>{scenes.find((x: Scene) => x.id === s.sceneId)?.title || "—"}</td><td>{s.durationMinutes ?? "—"} min</td><td>{s.masturbated ? "Yes" : "No"}</td><td>{s.ejaculated ? "Yes" : "No"}</td><td>{s.satisfaction ?? "—"}</td><td>{s.intentionality ?? "—"}</td><td><button className="icon-btn danger-icon" onClick={() => onDelete(s.id)}><Trash2 size={15}/></button></td></tr>)}</tbody></table>{!sessions.length && <Empty title="No journal entries" body="Use Add new to record a session if you want to."/></div></section>;
}

function ScreenshotInbox({ screenshots, scenes, onUpload, onDelete }: any) {
  const [file, setFile] = useState<File | null>(null); const [sceneId, setSceneId] = useState(""); const [busy, setBusy] = useState(false); const [localError, setLocalError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setLocalError("Choose a JPG, PNG or WebP image."); return; }
    if (file.size > 12 * 1024 * 1024) { setLocalError("Image must be smaller than 12 MB."); return; }
    setBusy(true); setLocalError("");
    try { await onUpload(file, sceneId); setFile(null); (e.target as HTMLFormElement).reset(); }
    catch (err) { setLocalError(message(err)); }
    finally { setBusy(false); }
  }
  return <section><div className="section-head"><div><h2>Screenshot inbox</h2><p>Upload a still for broad, non-identifying visual metadata.</p></div></div><div className="surface upload-panel"><form onSubmit={submit} className="upload-form"><label className="file-drop"><Camera size={23}/><b>{file ? file.name : "Choose an image"}</b><span>JPG, PNG or WebP · up to 12 MB</span><input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => setFile(e.target.files?.[0] || null)}/></label><label>Link to scene<select value={sceneId} onChange={e => setSceneId(e.target.value)}><option value="">Unlinked screenshot</option>{scenes.map((s: Scene) => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label><button className="primary" disabled={!file || busy}>{busy ? "Uploading and analysing…" : "Upload and analyse"}</button></form>{localError && <p className="error-text">{localError}</p>}<p className="helper">Cloud vision receives the uploaded image when configured. The AI does not identify people or estimate body measurements. Review and correct its output.</p></div>
    <div className="screenshot-grid">{screenshots.map((im: Screenshot) => <article className="screenshot-card" key={im.id}><img src={im.downloadUrl} alt="Private uploaded screenshot"/><div className="screenshot-info"><div className="scene-meta">{scenes.find((s: Scene) => s.id === im.sceneId)?.title || "Unlinked"}</div><h3>{im.visiblePeopleCount === null ? "People count unavailable" : `${im.visiblePeopleCount} visible person(s) — AI estimate`}</h3><p>{im.description || "No description available."}</p><small>Confidence: {im.confidence || "unknown"} · {im.analysisStatus}</small><button className="text-button danger-text" onClick={() => onDelete(im)}>Delete screenshot</button></div></article>)}{!screenshots.length && <Empty title="No screenshots" body="Upload a still when you want to add visual metadata."/>}</div>
  </section>;
}

function Analytics({ sessions, ratings, scenes }: any) {
  const byMonth = new Map<string, number>();
  sessions.forEach((s: Session) => { const m = (s.viewedAt || "").slice(0, 7) || "Unknown"; byMonth.set(m, (byMonth.get(m) || 0) + 1); });
  const avgSat = sessions.filter((s: Session) => s.satisfaction).reduce((a: number, s: Session) => a + s.satisfaction, 0) / (sessions.filter((s: Session) => s.satisfaction).length || 1);
  const avgIntent = sessions.filter((s: Session) => s.intentionality).reduce((a: number, s: Session) => a + s.intentionality, 0) / (sessions.filter((s: Session) => s.intentionality).length || 1);
  const max = Math.max(1, ...byMonth.values());
  const ranked = scenes.map((s: Scene) => { const rr = ratings.filter((r: Rating) => r.sceneId === s.id); return { ...s, avg: rr.length ? rr.reduce((n: number, r: Rating) => n + r.overall, 0) / rr.length : null, count: rr.length }; }).filter((s: any) => s.avg !== null).sort((a: any, b: any) => b.avg - a.avg);
  return <section><div className="section-head"><div><h2>Personal analytics</h2><p>Descriptive trends from entries you chose to record.</p></div></div><div className="stat-grid"><Stat icon={Activity} label="Sessions" value={sessions.length}/><Stat icon={Star} label="Ratings" value={ratings.length}/><Stat icon={Activity} label="Average satisfaction" value={sessions.some((s: Session) => s.satisfaction) ? avgSat.toFixed(1) : "—"}/><Stat icon={Star} label="Average intentionality" value={sessions.some((s: Session) => s.intentionality) ? avgIntent.toFixed(1) : "—"}/></div><div className="surface"><h3>Sessions by month</h3>{[...byMonth.entries()].sort((a,b) => a[0].localeCompare(b[0])).map(([month,count]) => <div className="bar-row" key={month}><span>{month}</span><div className="bar-track"><i style={{width: `${count / max * 100}%`}}/></div><b>{count}</b></div>)}{!sessions.length && <Empty title="No data yet" body="Monthly trends will appear after you add journal entries."/>}</div><div className="surface"><h3>Highest-rated scenes</h3>{ranked.slice(0, 8).map((s: any) => <div className="rank-row" key={s.id}><span>{s.title}</span><b>{s.avg.toFixed(1)} / 10</b></div>)}{!ranked.length && <p className="helper">No ratings yet.</p>}</div></section>;
}

function AddModal({ onClose, tab, scenes, performers, studios, onScene, onPerformer, onStudio, onSession }: any) {
  const defaultType = tab === "scenes" ? "scene" : tab === "performers" ? "performer" : tab === "studios" ? "studio" : tab === "journal" ? "session" : "scene";
  const [type, setType] = useState(defaultType);
  const [scene, setScene] = useState(blankScene); const [performer, setPerformer] = useState(blankPerformer); const [studio, setStudio] = useState(blankStudio);
  const [session, setSession] = useState({ sceneId: "", durationMinutes: "", masturbated: false, ejaculated: false, satisfaction: "", intentionality: "", notes: "" });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      if (type === "scene") { if (!scene.title.trim()) throw new Error("Scene title is required."); await onScene(scene); }
      if (type === "performer") { if (!performer.name.trim()) throw new Error("Performer name is required."); await onPerformer(performer); }
      if (type === "studio") { if (!studio.name.trim()) throw new Error("Studio name is required."); await onStudio(studio); }
      if (type === "session") await onSession(session);
    } catch (e) { setErr(message(e)); }
    finally { setBusy(false); }
  }
  const setS = (key: string, value: any) => setScene(old => ({...old, [key]: value}));
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div className="modal"><div className="modal-head"><div><div className="eyebrow">ADD TO YOUR ARCHIVE</div><h2>New record</h2></div><button className="icon-btn" onClick={onClose}><X/></button></div><div className="type-tabs">{[["scene","Scene"],["performer","Performer"],["studio","Studio"],["session","Journal entry"]].map(([v,l]) => <button key={v} className={type === v ? "type-tab selected" : "type-tab"} onClick={() => setType(v)}>{l}</button>)}</div><form onSubmit={submit} className="modal-form">
    {type === "scene" && <><label>Scene title<input value={scene.title} onChange={e => setS("title",e.target.value)} required/></label><label>Source URL<input type="url" value={scene.sourceUrl} onChange={e => setS("sourceUrl",e.target.value)}/></label><div className="two-col"><label>Studio<select value={scene.studioId} onChange={e => setS("studioId",e.target.value)}><option value="">None</option>{studios.map((s: Studio) => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label><label>Release date<input type="date" value={scene.releaseDate} onChange={e => setS("releaseDate",e.target.value)}/></label></div><label>Performers<select multiple size={4} value={scene.performerIds} onChange={e => setS("performerIds",Array.from(e.target.selectedOptions).map(o => o.value))}>{performers.map((p: Performer) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><small>Use Cmd/Ctrl to select multiple performers.</small></label><label>Tags<input value={scene.genreTags} onChange={e => setS("genreTags",e.target.value)} placeholder="comma-separated tags"/></label><label>Notes<textarea value={scene.notes} onChange={e => setS("notes",e.target.value)}/></label></>}
    {type === "performer" && <><label>Name<input value={performer.name} onChange={e => setPerformer({...performer,name:e.target.value})} required/></label><label>Aliases<input value={performer.aliases} onChange={e => setPerformer({...performer,aliases:e.target.value})}/></label><label>Public profile URL<input type="url" value={performer.profileUrl} onChange={e => setPerformer({...performer,profileUrl:e.target.value})}/></label><label>Notes<textarea value={performer.notes} onChange={e => setPerformer({...performer,notes:e.target.value})}/></label></>}
    {type === "studio" && <><label>Studio name<input value={studio.name} onChange={e => setStudio({...studio,name:e.target.value})} required/></label><label>Website<input type="url" value={studio.website} onChange={e => setStudio({...studio,website:e.target.value})}/></label></>}
    {type === "session" && <><label>Scene<select value={session.sceneId} onChange={e => setSession({...session,sceneId:e.target.value})}><option value="">Unlinked session</option>{scenes.map((s: Scene) => <option value={s.id} key={s.id}>{s.title}</option>)}</select></label><div className="two-col"><label>Duration (minutes)<input type="number" min="0" value={session.durationMinutes} onChange={e => setSession({...session,durationMinutes:e.target.value})}/></label><label>Satisfaction (1–10)<input type="number" min="1" max="10" value={session.satisfaction} onChange={e => setSession({...session,satisfaction:e.target.value})}/></label></div><label>Intentionality (1–10)<input type="number" min="1" max="10" value={session.intentionality} onChange={e => setSession({...session,intentionality:e.target.value})}/></label><div className="check-row"><label><input type="checkbox" checked={session.masturbated} onChange={e => setSession({...session,masturbated:e.target.checked})}/> Masturbated</label><label><input type="checkbox" checked={session.ejaculated} onChange={e => setSession({...session,ejaculated:e.target.checked})}/> Ejaculated</label></div><label>Notes<textarea value={session.notes} onChange={e => setSession({...session,notes:e.target.value})}/></label></>}
    {err && <p className="error-text">{err}</p>}<div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save record"}</button></div>
  </form></div></div>;
}
