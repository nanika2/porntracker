import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, BarChart3, BookOpen, Camera, Check, Clapperboard, Download, Eye, Film, Flame,
  LockKeyhole, LogOut, Menu, Pencil, Plus, PlusCircle, Search, ShieldCheck, Star,
  Trash2, Upload, Users, X
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { User } from "@supabase/supabase-js";
import { isSupabaseConfigured, requireSupabase, supabase } from "./supabase";
import {
  createItem, deleteScreenshot, exportUserData, importUserData,
  listPerformers, listRatings, listScenes, listScreenshots, listSessions, listStudios,
  removeItem, removePerformerAndRefs, removeSceneAndRefs, removeStudioAndRefs,
  updateItem, updatePerformerManual, uploadScreenshot, upsertPerformerByAlias
} from "./services";
import AddSceneTab from "./AddSceneTab";
import ImagesTab from "./ImagesTab";
import PerformerEditor from "./PerformerEditor";
import PrivateImage, { invalidatePrivateImageCache } from "./PrivateImage";
import type {
  ImageRating, Performer, PerformerDraft, Rating, Scene, Screenshot, Session, Studio
} from "./types";
import { SCENE_CONTENT_CATEGORIES } from "./types";

type Tab = "overview" | "add-scene" | "scenes" | "performers" | "studios" | "journal" | "images" | "analytics";

const Analytics = lazy(() => import("./Analytics"));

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

function message(e: unknown) {
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return "Something went wrong. Check your connection and Supabase configuration.";
}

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
  const [toast, setToast] = useState("");
  const [mobileNav, setMobileNav] = useState(false);

  // Coherent cross-tab filters
  const [sceneQuery, setSceneQuery] = useState("");
  const [sceneFilterStudioId, setSceneFilterStudioId] = useState("");
  const [sceneFilterPerformerId, setSceneFilterPerformerId] = useState("");
  const [performerSearch, setPerformerSearch] = useState("");
  const [performerTypeFilter, setPerformerTypeFilter] = useState<"all" | "female" | "male">("all");
  const [journalFilterSceneId, setJournalFilterSceneId] = useState("");
  const [imagesInitialGroup, setImagesInitialGroup] = useState<"scenes" | "performers">("scenes");
  const [imagesFilterSceneId, setImagesFilterSceneId] = useState("");
  const [imagesFilterPerformerId, setImagesFilterPerformerId] = useState("");
  const [imagesFilterStudioId, setImagesFilterStudioId] = useState("");

  // Modals
  const [quickModal, setQuickModal] = useState<"studio" | "session" | null>(null);
  const [editingStudio, setEditingStudio] = useState<Studio | null>(null);
  const [editingPerformer, setEditingPerformer] = useState<Performer | null>(null);
  const [showPerformerModal, setShowPerformerModal] = useState(false);
  const [editingScene, setEditingScene] = useState<Scene | null>(null);
  const [editingSession, setEditingSession] = useState<Session | null>(null);

  const refreshIdRef = useRef(0);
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
        invalidatePrivateImageCache();
        setScenes([]); setPerformers([]); setStudios([]);
        setSessions([]); setRatings([]); setScreenshots([]);
      }
      setAuthReady(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 2800);
    return () => window.clearTimeout(t);
  }, [toast]);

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

  async function act(fn: () => Promise<unknown>, successMsg?: string) {
    setError("");
    try {
      await fn();
      await refresh();
      setQuickModal(null);
      setEditingScene(null);
      setEditingSession(null);
      setEditingStudio(null);
      if (successMsg) setToast(successMsg);
    } catch (e) {
      setError(message(e));
    }
  }

  // Coherent cross-navigation helpers
  function openScenesForStudio(studioId: string) {
    setSceneFilterStudioId(studioId);
    setSceneFilterPerformerId("");
    setSceneQuery("");
    setTab("scenes");
  }
  function openScenesForPerformer(performerId: string) {
    setSceneFilterPerformerId(performerId);
    setSceneFilterStudioId("");
    setSceneQuery("");
    setTab("scenes");
  }
  function openImagesForScene(sceneId: string) {
    setImagesInitialGroup("scenes");
    setImagesFilterSceneId(sceneId);
    setImagesFilterPerformerId("");
    setImagesFilterStudioId("");
    setTab("images");
  }
  function openImagesForStudio(studioId: string) {
    setImagesInitialGroup("scenes");
    setImagesFilterStudioId(studioId);
    setImagesFilterSceneId("");
    setImagesFilterPerformerId("");
    setTab("images");
  }
  function openImagesForPerformer(performerId: string) {
    setImagesInitialGroup("performers");
    setImagesFilterPerformerId(performerId);
    setImagesFilterSceneId("");
    setImagesFilterStudioId("");
    setTab("images");
  }
  function openJournalForScene(sceneId: string) {
    setJournalFilterSceneId(sceneId);
    setTab("journal");
  }

  async function quickLogSession(scene: Scene, masturbated: boolean) {
    await act(
      () => createItem("sessions", {
        sceneId: scene.id,
        viewedAt: new Date().toISOString(),
        durationMinutes: scene.durationSeconds ? Math.max(1, Math.round(scene.durationSeconds / 60)) : null,
        masturbated,
        ejaculated: masturbated,
        satisfaction: null,
        intentionality: null,
        notes: "",
      }),
      masturbated ? `Logged activity on "${scene.title}"` : `Logged watch on "${scene.title}"`
    );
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
        "This export may contain private journal data and images. Continuing uploads its records and JPEGs to your Supabase project. Continue?"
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
    if (sceneFilterStudioId && s.studioId !== sceneFilterStudioId) return false;
    if (sceneFilterPerformerId && !s.performerIds.includes(sceneFilterPerformerId)) return false;
    const q = sceneQuery.trim().toLowerCase();
    if (!q) return true;
    const performerNames = s.performerIds.map(id => performers.find(p => p.id === id)?.name || "").join(" ");
    const studioName = studios.find(st => st.id === s.studioId)?.name || "";
    return `${s.title} ${s.director || ""} ${s.genreTags} ${performerNames} ${studioName}`.toLowerCase().includes(q);
  }), [scenes, performers, studios, sceneQuery, sceneFilterStudioId, sceneFilterPerformerId]);

  const filteredPerformers = useMemo(() => {
    const q = performerSearch.trim().toLowerCase();
    return performers.filter(p => {
      if (performerTypeFilter === "female" && p.performerType === "male") return false;
      if (performerTypeFilter === "male" && p.performerType !== "male") return false;
      if (!q) return true;
      return `${p.name} ${p.aliases} ${p.nationality || ""} ${p.ethnicity || ""} ${(p.tags || []).join(" ")}`.toLowerCase().includes(q);
    });
  }, [performers, performerSearch, performerTypeFilter]);

  const femaleCount = useMemo(() => performers.filter(p => p.performerType !== "male").length, [performers]);
  const maleCount = useMemo(() => performers.filter(p => p.performerType === "male").length, [performers]);

  if (!authReady) return <div className="center-screen"><div className="loader" />Loading Afterlog</div>;
  if (!user) return (
    <AuthScreen
      email={email} setEmail={setEmail} password={password} setPassword={setPassword}
      mode={authMode} setMode={mode => { setAuthMode(mode); setAuthNotice(""); }} submit={submitAuth}
      error={error || (!isSupabaseConfigured ? "Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to connect this app to Supabase." : "")}
      notice={authNotice}
    />
  );

  const nav: { id: Tab; label: string; icon: LucideIcon }[] = [
    { id: "overview", label: "Overview", icon: BarChart3 },
    { id: "add-scene", label: "Add Scene", icon: PlusCircle },
    { id: "scenes", label: "Scenes", icon: Film },
    { id: "performers", label: "Performers", icon: Users },
    { id: "studios", label: "Studios", icon: Clapperboard },
    { id: "journal", label: "Journal", icon: Activity },
    { id: "images", label: "Images", icon: Camera },
    { id: "analytics", label: "Analytics", icon: Star },
  ];

  function handleSmartAdd() {
    if (tab === "performers") {
      setEditingPerformer(null);
      setShowPerformerModal(true);
    } else if (tab === "studios") {
      setQuickModal("studio");
    } else if (tab === "journal") {
      setQuickModal("session");
    } else {
      setTab("add-scene");
    }
  }

  const smartAddLabel =
    tab === "performers" ? "Add performer"
      : tab === "studios" ? "Add studio"
        : tab === "journal" ? "Log watch"
          : "Add scene";

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? "open" : ""}`}>
        <div className="brand"><span className="brand-mark">A</span><span>AFTERLOG</span></div>
        <div className="workspace-label">PRIVATE ARCHIVE</div>
        <nav>
          {nav.map(n => (
            <button
              key={n.id}
              className={`${tab === n.id ? "nav-item active" : "nav-item"} ${n.id === "add-scene" ? "nav-cta" : ""}`}
              onClick={() => { setTab(n.id); setMobileNav(false); }}
            >
              <n.icon size={17} /><span>{n.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="privacy-note"><ShieldCheck size={16} /><span>Private, encrypted per-account archive.</span></div>
          <button className="nav-item" onClick={downloadExport}><Download size={17} />Export backup</button>
          <button className="nav-item" onClick={() => document.getElementById("afterlog-import-file")?.click()}><Upload size={17} />Import export</button>
          <input
            id="afterlog-import-file" type="file" accept="application/json,.json" hidden
            onChange={event => {
              void importExportFile(event.target.files?.[0] || null);
              event.currentTarget.value = "";
            }}
          />
          <button className="nav-item" onClick={() => void signOutUser()}><LogOut size={17} />Sign out</button>
          <div className="user-chip"><div className="avatar">{(user.email || "U")[0].toUpperCase()}</div><span>{user.email}</span></div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <button className="mobile-menu icon-btn" onClick={() => setMobileNav(!mobileNav)}><Menu /></button>
          <div>
            <div className="eyebrow">PERSONAL ARCHIVE</div>
            <h1>{nav.find(n => n.id === tab)?.label}</h1>
          </div>
          <div className="top-actions">
            <span className="secure-pill"><LockKeyhole size={13} /> PRIVATE</span>
            {tab !== "add-scene" && (
              <button className="primary" onClick={handleSmartAdd}><Plus size={16} /> {smartAddLabel}</button>
            )}
          </div>
        </header>

        {toast && <div className="toast-banner"><Check size={14} /><span>{toast}</span></div>}
        {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={16} /></button></div>}
        {loading && <div className="loading-line" />}

        {tab === "overview" && (
          <Overview
            scenes={scenes} performers={performers} studios={studios}
            sessions={sessions} ratings={ratings} screenshots={screenshots}
            setTab={setTab} onOpenScene={openJournalForScene}
          />
        )}

        {tab === "add-scene" && (
          <AddSceneTab
            scenes={scenes}
            performers={performers}
            studios={studios}
            screenshots={screenshots}
            onRefresh={refresh}
            onCreatedScene={() => {
              setSceneFilterStudioId("");
              setSceneFilterPerformerId("");
              setTab("scenes");
            }}
            onOpenPerformers={filterType => {
              if (filterType) setPerformerTypeFilter(filterType);
              setTab("performers");
            }}
            onOpenImages={openImagesForScene}
          />
        )}

        {tab === "scenes" && (
          <section>
            <div className="section-head">
              <div>
                <h2>Scene library</h2>
                <p>Click any studio, performer, or thumbnail to jump directly across your archive.</p>
              </div>
              <div className="searchbox">
                <Search size={16} />
                <input value={sceneQuery} onChange={e => setSceneQuery(e.target.value)} placeholder="Search titles, directors, tags, cast…" />
              </div>
            </div>

            {(sceneFilterStudioId || sceneFilterPerformerId) && (
              <div className="active-filters">
                {sceneFilterStudioId && (
                  <button type="button" className="filter-pill" onClick={() => setSceneFilterStudioId("")}>
                    Studio: {studios.find(s => s.id === sceneFilterStudioId)?.name || "Unknown"} <X size={12} />
                  </button>
                )}
                {sceneFilterPerformerId && (
                  <button type="button" className="filter-pill" onClick={() => setSceneFilterPerformerId("")}>
                    Performer: {performers.find(p => p.id === sceneFilterPerformerId)?.name || "Unknown"} <X size={12} />
                  </button>
                )}
              </div>
            )}

            <div className="scene-grid">
              {filteredScenes.map(s => (
                <SceneCard
                  key={s.id}
                  scene={s}
                  performers={performers}
                  studios={studios}
                  ratings={ratings}
                  sessions={sessions}
                  screenshots={screenshots}
                  onEdit={() => setEditingScene(s)}
                  onDelete={() => {
                    if (window.confirm(`Delete scene "${s.title}"? Linked ratings will be removed and sessions/images unlinked.`)) {
                      void act(() => removeSceneAndRefs(s.id), "Scene deleted");
                    }
                  }}
                  onRate={(v, notes) => act(() => createItem("ratings", { sceneId: s.id, overall: v, performance: null, production: null, notes }), "Rating saved")}
                  onQuickWatch={() => void quickLogSession(s, false)}
                  onQuickFap={() => void quickLogSession(s, true)}
                  onOpenStudio={openScenesForStudio}
                  onOpenPerformer={perf => {
                    setPerformerTypeFilter(perf.performerType === "male" ? "male" : "female");
                    setPerformerSearch(perf.name);
                    setTab("performers");
                  }}
                  onOpenImages={() => openImagesForScene(s.id)}
                />
              ))}
              {!filteredScenes.length && (
                <Empty
                  title="No scenes match"
                  body="Use the dedicated Add Scene tab to import a Deeper, NaughtyBlog, or Data18 link."
                  action={<button className="primary" onClick={() => setTab("add-scene")}><PlusCircle size={14} /> Open Add Scene</button>}
                />
              )}
            </div>
          </section>
        )}

        {tab === "performers" && (
          <section>
            <div className="section-head">
              <div>
                <h2>Performers</h2>
                <p>Female profiles carry full Babepedia specs &amp; private galleries; male co-stars stay concise.</p>
              </div>
              <div className="gallery-header-controls">
                <div className="type-tabs">
                  <button type="button" className={performerTypeFilter === "all" ? "type-tab selected" : "type-tab"} onClick={() => setPerformerTypeFilter("all")}>All ({performers.length})</button>
                  <button type="button" className={performerTypeFilter === "female" ? "type-tab selected" : "type-tab"} onClick={() => setPerformerTypeFilter("female")}>Female ({femaleCount})</button>
                  <button type="button" className={performerTypeFilter === "male" ? "type-tab selected" : "type-tab"} onClick={() => setPerformerTypeFilter("male")}>Male ({maleCount})</button>
                </div>
                <div className="searchbox" style={{ width: 220 }}>
                  <Search size={15} />
                  <input value={performerSearch} onChange={e => setPerformerSearch(e.target.value)} placeholder="Search name or alias…" />
                </div>
              </div>
            </div>

            <div className="performer-grid">
              {filteredPerformers.map(p => {
                const isMale = p.performerType === "male";
                const linkedScenes = scenes.filter(s => s.performerIds.includes(p.id));
                const linkedSceneIds = new Set(linkedScenes.map(s => s.id));
                const perfSessions = sessions.filter(se => linkedSceneIds.has(se.sceneId));
                const perfFaps = perfSessions.filter(se => se.masturbated).length;
                const perfImages = screenshots.filter(im => im.performerId === p.id);
                const ratedImages = perfImages.filter(im => typeof im.starRating === "number");
                const avgStars = ratedImages.length
                  ? (ratedImages.reduce((acc, im) => acc + (im.starRating || 0), 0) / ratedImages.length).toFixed(1)
                  : null;

                const statsSummary = isMale
                  ? [p.ethnicity, p.nationality, p.penisLengthRaw || (p.penisLengthCm ? `${p.penisLengthCm} cm` : null)].filter(Boolean).join(" · ")
                  : [
                    p.heightCm ? `${p.heightCm} cm` : null,
                    p.weightKg ? `${p.weightKg} kg` : null,
                    p.cupSize ? `${p.cupBand || ""}${p.cupSize}${p.breastType ? ` (${p.breastType})` : ""}` : null,
                    p.hairColor || null,
                    p.nationality || null,
                  ].filter(Boolean).join(" · ");

                const sfwThumb = !isMale
                  ? perfImages.find(im => im.imageSlot === "full_body" && (im.imageRating || "sfw") === "sfw")
                  : undefined;

                return (
                  <article className={`performer-card ${isMale ? "male-card" : ""}`} key={p.id}>
                    {!isMale && (
                      <button
                        type="button"
                        className="performer-portrait"
                        onClick={() => openImagesForPerformer(p.id)}
                        title="Open full image gallery"
                      >
                        {sfwThumb ? <PrivateImage screenshot={sfwThumb} alt={p.name} fit="contain" /> : <Users size={28} />}
                      </button>
                    )}

                    <div className="performer-card-body">
                      <div className="performer-card-head">
                        <div>
                          <div className="check-row" style={{ alignItems: "center", gap: 6 }}>
                            <h3>{p.name}</h3>
                            <span className={`gender-badge ${isMale ? "male" : p.performerType === "female" ? "female" : "unknown"}`}>
                              {p.performerType === "male" ? "Male" : p.performerType === "female" ? "Female" : "Unsorted"}
                            </span>
                          </div>
                          {p.aliases && <p className="helper" style={{ margin: "2px 0 0" }}>{p.aliases}</p>}
                        </div>
                        <div className="check-row">
                          <button className="icon-btn" title="Edit performer" onClick={() => { setEditingPerformer(p); setShowPerformerModal(true); }}>
                            <Pencil size={15} />
                          </button>
                          <button
                            className="icon-btn danger-icon" title="Delete performer"
                            onClick={() => {
                              if (window.confirm(`Delete performer "${p.name}" and unlink from scenes?`)) {
                                void act(() => removePerformerAndRefs(p.id), "Performer deleted");
                              }
                            }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>

                      {statsSummary && <p className="performer-stats-line">{statsSummary}</p>}

                      <div className="performer-metrics-row">
                        <span>{perfSessions.length} watched</span>
                        <span>{perfFaps} activity</span>
                        {avgStars && <span className="gold-text">★ {avgStars}</span>}
                        {(p.missingFields?.length || 0) > 0 && <span>{p.missingFields?.length} missing</span>}
                      </div>

                      <div className="performer-link-actions">
                        <button type="button" className="link-pill" onClick={() => openScenesForPerformer(p.id)}>
                          <Film size={11} /> Scenes ({linkedScenes.length})
                        </button>
                        {!isMale && (
                          <button type="button" className="link-pill accent" onClick={() => openImagesForPerformer(p.id)}>
                            <Camera size={11} /> Gallery ({perfImages.length})
                          </button>
                        )}
                        {p.profileUrl && (
                          <a className="link-pill" href={p.profileUrl} target="_blank" rel="noreferrer">Babepedia ↗</a>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
              {!filteredPerformers.length && (
                <Empty
                  title="No performers found"
                  body="Add or scrape a performer profile, or clear your search filter."
                  action={<button className="primary" onClick={() => { setEditingPerformer(null); setShowPerformerModal(true); }}><Plus size={14} /> Add performer</button>}
                />
              )}
            </div>
          </section>
        )}

        {tab === "studios" && (
          <section>
            <div className="section-head">
              <div><h2>Studios</h2><p>Production labels connected directly to Scenes and Images.</p></div>
              <button className="secondary" onClick={() => setQuickModal("studio")}><Plus size={14} /> Add studio</button>
            </div>
            <div className="entity-grid">
              {studios.map(s => {
                const studioScenes = scenes.filter(x => x.studioId === s.id);
                const studioSceneIds = new Set(studioScenes.map(x => x.id));
                const studioImages = screenshots.filter(im => !im.performerId && studioSceneIds.has(im.sceneId));
                return (
                  <article className="entity-card" key={s.id}>
                    <div className="entity-icon"><Clapperboard /></div>
                    <div className="entity-content">
                      <h3>{s.name}</h3>
                      <p>{s.website ? <a href={s.website} target="_blank" rel="noreferrer">{s.website}</a> : "No website recorded"}</p>
                      <div className="performer-link-actions">
                        <button type="button" className="link-pill" onClick={() => openScenesForStudio(s.id)}>
                          <Film size={11} /> Scenes ({studioScenes.length})
                        </button>
                        <button type="button" className="link-pill" onClick={() => openImagesForStudio(s.id)}>
                          <Camera size={11} /> Images ({studioImages.length})
                        </button>
                      </div>
                    </div>
                    <div className="check-row">
                      <button className="icon-btn" title="Edit studio" onClick={() => setEditingStudio(s)}>
                        <Pencil size={15} />
                      </button>
                      <button
                        className="icon-btn danger-icon" title="Delete studio"
                        onClick={() => {
                          if (window.confirm(`Delete studio "${s.name}" and clear it from linked scenes?`)) {
                            void act(() => removeStudioAndRefs(s.id), "Studio deleted");
                          }
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </article>
                );
              })}
              {!studios.length && (
                <Empty title="No studios yet" body="Add a studio manually or import a Deeper/studio URL from Add Scene." />
              )}
            </div>
          </section>
        )}

        {tab === "journal" && (
          <Journal
            sessions={sessions}
            scenes={scenes}
            filterSceneId={journalFilterSceneId}
            onClearFilter={() => setJournalFilterSceneId("")}
            onOpenScene={sceneId => { setSceneFilterStudioId(""); setSceneFilterPerformerId(""); setSceneQuery(scenes.find(s => s.id === sceneId)?.title || ""); setTab("scenes"); }}
            onEdit={(sessionItem: Session) => setEditingSession(sessionItem)}
            onDelete={(id: string) => { if (window.confirm("Delete this journal entry?")) void act(() => removeItem("sessions", id), "Session deleted"); }}
          />
        )}

        {tab === "images" && (
          <ImagesTab
            screenshots={screenshots}
            scenes={scenes}
            performers={performers}
            studios={studios}
            initialGroup={imagesInitialGroup}
            initialSceneId={imagesFilterSceneId}
            initialPerformerId={imagesFilterPerformerId}
            initialStudioId={imagesFilterStudioId}
            onUpload={async (file, sceneId, options) => {
              await uploadScreenshot(file, sceneId, options);
              await refresh();
            }}
            onUpdateMeta={async (id, data) => { await act(() => updateItem("screenshots", id, data)); }}
            onDelete={async item => { await act(() => deleteScreenshot(item), "Image deleted"); }}
            onOpenScene={sceneId => {
              setSceneFilterStudioId(""); setSceneFilterPerformerId("");
              setSceneQuery(scenes.find(s => s.id === sceneId)?.title || "");
              setTab("scenes");
            }}
            onOpenPerformer={perf => { setEditingPerformer(perf); setShowPerformerModal(true); }}
          />
        )}

        {tab === "analytics" && (
          <Suspense fallback={<div className="surface">Loading analytics…</div>}>
            <Analytics sessions={sessions} ratings={ratings} scenes={scenes} performers={performers} studios={studios} screenshots={screenshots} />
          </Suspense>
        )}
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
            setToast(`Saved "${draft.name}"`);
          }}
          onSaveEdit={async (id: string, draft: PerformerDraft, existing: Performer) => {
            await updatePerformerManual(id, draft, existing);
            await refresh();
            setToast(`Updated "${draft.name}"`);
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
          onSave={async data => { await act(() => updateItem("scenes", editingScene.id, data), "Scene updated"); }}
        />
      )}

      {editingStudio && (
        <StudioModal
          studio={editingStudio}
          onClose={() => setEditingStudio(null)}
          onSave={async data => { await act(() => updateItem("studios", editingStudio.id, data), "Studio updated"); }}
        />
      )}

      {editingSession && (
        <EditSessionModal
          session={editingSession}
          scenes={scenes}
          onClose={() => setEditingSession(null)}
          onSave={async data => { await act(() => updateItem("sessions", editingSession.id, data), "Session updated"); }}
        />
      )}

      {quickModal === "studio" && (
        <StudioModal
          studio={null}
          onClose={() => setQuickModal(null)}
          onSave={async data => { await act(() => createItem("studios", data), "Studio added"); }}
        />
      )}

      {quickModal === "session" && (
        <EditSessionModal
          session={null}
          scenes={scenes}
          onClose={() => setQuickModal(null)}
          onSave={async data => { await act(() => createItem("sessions", data), "Session logged"); }}
        />
      )}
    </div>
  );
}

function AuthScreen({
  email, setEmail, password, setPassword, mode, setMode, submit, error, notice
}: {
  email: string; setEmail: (v: string) => void;
  password: string; setPassword: (v: string) => void;
  mode: "login" | "register"; setMode: (v: "login" | "register") => void;
  submit: (e: React.FormEvent<HTMLFormElement>) => void;
  error: string; notice: string;
}) {
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="brand centered"><span className="brand-mark">A</span><span>AFTERLOG</span></div>
        <p className="eyebrow centered-text">PRIVATE SENSUAL ARCHIVE</p>
        <h1>{mode === "login" ? "Welcome back." : "Create your vault."}</h1>
        <p className="muted">A private, editorial sanctuary for your scenes, performers, galleries, and journal.</p>
        <form onSubmit={submit}>
          <label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" /></label>
          <label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
          {error && <p className="error-text">{error}</p>}
          {notice && <p className="helper">{notice}</p>}
          <button className="primary full">{mode === "login" ? "Sign in" : "Create account"}</button>
        </form>
        <p className="auth-switch">{mode === "login" ? "New here?" : "Already registered?"} <button onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "Create an account" : "Sign in"}</button></p>
        <div className="auth-foot"><ShieldCheck size={15} /> Per-account isolated storage</div>
      </div>
    </div>
  );
}

function Overview({
  scenes, performers, studios, sessions, ratings, screenshots, setTab, onOpenScene
}: {
  scenes: Scene[]; performers: Performer[]; studios: Studio[];
  sessions: Session[]; ratings: Rating[]; screenshots: Screenshot[];
  setTab: (tab: Tab) => void;
  onOpenScene: (sceneId: string) => void;
}) {
  const mast = sessions.filter(s => s.masturbated).length;
  const ratedSessions = sessions.filter(s => s.satisfaction !== null && s.satisfaction !== undefined);
  const avg = ratedSessions.length
    ? ratedSessions.reduce((a, s) => a + (s.satisfaction || 0), 0) / ratedSessions.length
    : null;
  const recent = sessions.slice(0, 6);
  return (
    <section>
      <div className="welcome-row">
        <div>
          <h2>Your private archive, curated.</h2>
          <p>Jump straight into adding a scene, enriching performers, or browsing your uncropped gallery.</p>
        </div>
        <button className="primary" onClick={() => setTab("add-scene")}><PlusCircle size={15} /> Add new scene</button>
      </div>
      <div className="stat-grid">
        <Stat icon={Film} label="Scenes" value={scenes.length} onClick={() => setTab("scenes")} />
        <Stat icon={Users} label="Performers" value={performers.length} onClick={() => setTab("performers")} />
        <Stat icon={Activity} label="Sessions logged" value={sessions.length} onClick={() => setTab("journal")} />
        <Stat icon={Camera} label="Images" value={screenshots.length} onClick={() => setTab("images")} />
      </div>
      <div className="content-grid">
        <div className="surface">
          <div className="surface-head"><h3>Recent sessions</h3><button className="text-button" onClick={() => setTab("journal")}>View journal ↗</button></div>
          {recent.length ? recent.map(s => {
            const sc = scenes.find(x => x.id === s.sceneId);
            return (
              <div className="recent-row" key={s.id}>
                <div className="recent-icon"><Activity size={16} /></div>
                <div className="recent-main">
                  <button type="button" className="entity-link-btn" onClick={() => sc && onOpenScene(sc.id)}>
                    {sc?.title || "Unlinked session"}
                  </button>
                  <small>{new Date(s.viewedAt).toLocaleString()}</small>
                </div>
                <span className={`subtle-tag ${s.masturbated ? "rose-tag" : ""}`}>
                  {s.masturbated ? "Activity logged" : "Watched"}
                </span>
              </div>
            );
          }) : <Empty title="Nothing logged yet" body="Use Add Scene to catalogue your first scene and log a watch." action={<button className="secondary" onClick={() => setTab("add-scene")}>Add Scene</button>} />}
        </div>
        <div className="surface">
          <div className="surface-head"><h3>Snapshot</h3><Star size={16} /></div>
          <div className="snapshot"><span>Studios connected</span><strong>{studios.length}</strong></div>
          <div className="snapshot"><span>Activity sessions</span><strong>{mast}</strong></div>
          <div className="snapshot"><span>Avg satisfaction</span><strong>{avg !== null ? `${avg.toFixed(1)}/10` : "—"}</strong></div>
          <div className="snapshot"><span>Scene ratings</span><strong>{ratings.length}</strong></div>
        </div>
      </div>
    </section>
  );
}

function Stat({ icon: Icon, label, value, onClick }: { icon: LucideIcon; label: string; value: number | string; onClick?: () => void }) {
  return (
    <button type="button" className="stat-card stat-btn" onClick={onClick}>
      <div className="stat-top"><span>{label}</span><Icon size={18} /></div>
      <strong>{value}</strong>
    </button>
  );
}

function Empty({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-symbol"><BookOpen size={22} /></div>
      <b>{title}</b>
      <p>{body}</p>
      {action && <div style={{ marginTop: 14 }}>{action}</div>}
    </div>
  );
}

function SceneCard({
  scene, performers, studios, ratings, sessions, screenshots,
  onEdit, onDelete, onRate, onQuickWatch, onQuickFap, onOpenStudio, onOpenPerformer, onOpenImages
}: {
  scene: Scene; performers: Performer[]; studios: Studio[]; ratings: Rating[];
  sessions: Session[]; screenshots: Screenshot[];
  onEdit: () => void; onDelete: () => void; onRate: (v: number, n: string) => void;
  onQuickWatch: () => void; onQuickFap: () => void;
  onOpenStudio: (studioId: string) => void;
  onOpenPerformer: (performer: Performer) => void;
  onOpenImages: () => void;
}) {
  const cast = scene.performerIds.map(id => performers.find(p => p.id === id)).filter((p): p is Performer => Boolean(p));
  const studio = studios.find(x => x.id === scene.studioId);
  const sceneRatings = ratings.filter(r => r.sceneId === scene.id);
  const sceneSessions = sessions.filter(se => se.sceneId === scene.id);
  const sceneFaps = sceneSessions.filter(se => se.masturbated).length;
  const sfwThumb = screenshots.find(im => !im.performerId && im.sceneId === scene.id && (im.imageRating || "sfw") === "sfw");
  const avg = sceneRatings.length ? sceneRatings.reduce((n, r) => n + r.overall, 0) / sceneRatings.length : null;
  const cleanTags = (scene.genreTags || "").split(",").map(t => t.trim()).filter(Boolean);
  const [rating, setRating] = useState("7");
  const [notes, setNotes] = useState("");

  return (
    <article className="scene-card">
      <div className="scene-card-top">
        <button type="button" className="scene-poster" onClick={onOpenImages} title="Open scene images">
          {sfwThumb ? <PrivateImage screenshot={sfwThumb} alt={scene.title} fit="cover" /> : <Film size={26} />}
        </button>
        <div className="check-row">
          <button className="icon-btn" onClick={onEdit} title="Edit scene"><Pencil size={14} /></button>
          <button className="icon-btn danger-icon" onClick={onDelete} title="Delete scene"><Trash2 size={14} /></button>
        </div>
      </div>
      <div className="scene-body">
        <div className="scene-meta">
          {studio ? (
            <button type="button" className="inline-meta-link" onClick={() => onOpenStudio(studio.id)}>{studio.name}</button>
          ) : <span>Independent</span>}
          {scene.director ? ` · Dir. ${scene.director}` : ""}
          {scene.releaseDate ? ` · ${scene.releaseDate}` : ""}
        </div>
        <h3>{scene.title}</h3>
        <div className="performer-chip-links">
          {cast.length ? cast.map(p => (
            <button
              key={p.id}
              type="button"
              className={`mini-cast-pill ${p.performerType === "male" ? "male" : ""}`}
              onClick={() => onOpenPerformer(p)}
            >
              {p.name}
            </button>
          )) : <span className="helper" style={{ margin: 0 }}>No performers linked</span>}
        </div>
        {(scene.contentCategories?.length || cleanTags.length > 0) && (
          <div className="tag-row">
            {(scene.contentCategories || []).map((c, idx) => <span className="tag" key={`c-${c}-${idx}`}>{c.replace(/-/g, " ")}</span>)}
            {cleanTags.slice(0, 5).map((t, idx) => <span className="tag" key={`t-${t}-${idx}`}>{t}</span>)}
          </div>
        )}
        <div className="scene-quick-actions">
          <button type="button" className="quick-action-btn" onClick={onQuickWatch} title="Log +1 watch">
            <Eye size={12} /> Watch ({sceneSessions.length})
          </button>
          <button type="button" className="quick-action-btn fap" onClick={onQuickFap} title="Log +1 activity">
            <Flame size={12} /> Activity ({sceneFaps})
          </button>
        </div>
        <div className="scene-footer">
          <span>{avg === null ? "Not rated" : `★ ${avg.toFixed(1)} (${sceneRatings.length})`}</span>
          {scene.sourceUrl && <a href={scene.sourceUrl} target="_blank" rel="noreferrer">Source ↗</a>}
        </div>
        <details className="rate-details">
          <summary>Rate scene</summary>
          <form onSubmit={e => { e.preventDefault(); onRate(Number(rating), notes); }}>
            <select value={rating} onChange={e => setRating(e.target.value)}>{Array.from({ length: 21 }, (_, i) => i * 0.5).map(v => <option key={v} value={v}>{v.toFixed(1)} / 10</option>)}</select>
            <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional notes" />
            <button className="small-primary">Save rating</button>
          </form>
        </details>
      </div>
    </article>
  );
}

function Journal({
  sessions, scenes, filterSceneId, onClearFilter, onOpenScene, onEdit, onDelete
}: {
  sessions: Session[]; scenes: Scene[]; filterSceneId: string;
  onClearFilter: () => void; onOpenScene: (id: string) => void;
  onEdit: (s: Session) => void; onDelete: (id: string) => void;
}) {
  const filtered = filterSceneId ? sessions.filter(s => s.sceneId === filterSceneId) : sessions;
  return (
    <section>
      <div className="section-head">
        <div><h2>Viewing journal</h2><p>Every watch updates scene &amp; performer appearance-weighted analytics live.</p></div>
        {filterSceneId && (
          <button type="button" className="filter-pill" onClick={onClearFilter}>
            Scene: {scenes.find(s => s.id === filterSceneId)?.title || "Filtered"} <X size={12} />
          </button>
        )}
      </div>
      <div className="surface table-surface">
        <table>
          <thead>
            <tr><th>Date</th><th>Scene</th><th>Duration</th><th>Activity</th><th>Finished</th><th>Satisfaction</th><th>Intentionality</th><th>Notes</th><th></th></tr>
          </thead>
          <tbody>
            {filtered.map(s => {
              const sc = scenes.find(x => x.id === s.sceneId);
              return (
                <tr key={s.id}>
                  <td>{new Date(s.viewedAt).toLocaleString()}</td>
                  <td>{sc ? <button type="button" className="entity-link-btn" onClick={() => onOpenScene(sc.id)}>{sc.title}</button> : "—"}</td>
                  <td>{s.durationMinutes ?? "—"} min</td>
                  <td>{s.masturbated ? "Yes" : "No"}</td>
                  <td>{s.ejaculated ? "Yes" : "No"}</td>
                  <td>{s.satisfaction ?? "—"}</td>
                  <td>{s.intentionality ?? "—"}</td>
                  <td>{s.notes || "—"}</td>
                  <td>
                    <div className="check-row">
                      <button className="icon-btn" title="Edit session" onClick={() => onEdit(s)}><Pencil size={14} /></button>
                      <button className="icon-btn danger-icon" title="Delete session" onClick={() => onDelete(s.id)}><Trash2 size={14} /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!filtered.length && <Empty title="No journal entries" body="Click + Watch or + Activity on any Scene card to log instantly." />}
      </div>
    </section>
  );
}

function StudioModal({ studio, onClose, onSave }: { studio: Studio | null; onClose: () => void; onSave: (data: Record<string, unknown>) => Promise<void>; }) {
  const [name, setName] = useState(studio?.name || "");
  const [website, setWebsite] = useState(studio?.website || "");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try { await onSave({ name: name.trim(), website: website.trim() }); }
    finally { setBusy(false); }
  }
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-head"><div><div className="eyebrow">{studio ? "EDIT STUDIO" : "NEW STUDIO"}</div><h2>{studio ? studio.name : "Add studio"}</h2></div><button className="icon-btn" onClick={onClose}><X /></button></div>
        <form onSubmit={e => void submit(e)} className="modal-form">
          <label>Studio name<input value={name} onChange={e => setName(e.target.value)} required placeholder="e.g. Deeper" /></label>
          <label>Website<input type="url" value={website} onChange={e => setWebsite(e.target.value)} placeholder="https://www.deeper.com" /></label>
          <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save studio"}</button></div>
        </form>
      </div>
    </div>
  );
}

function EditSceneModal({
  scene, performers, studios, screenshots, onMediaChange, onClose, onSave
}: {
  scene: Scene; performers: Performer[]; studios: Studio[]; screenshots: Screenshot[];
  onMediaChange: () => Promise<void>; onClose: () => void;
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
  const sceneImage = screenshots.find(im => !im.performerId && im.sceneId === scene.id);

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

  async function replaceSceneImage(file: File) {
    setBusy(true);
    setMediaError("");
    try {
      if (sceneImage) {
        invalidatePrivateImageCache(`${sceneImage.id}:${sceneImage.storagePath || ""}`);
        await deleteScreenshot(sceneImage);
      }
      await uploadScreenshot(file, scene.id, { imageRating });
      await onMediaChange();
    } catch (err) {
      setMediaError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-wide">
        <div className="modal-head"><div><div className="eyebrow">EDIT SCENE</div><h2>{scene.title}</h2></div><button className="icon-btn" onClick={onClose}><X /></button></div>
        <form onSubmit={e => void submit(e)} className="modal-form">
          <label>Scene title<input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} required /></label>
          <label>Source URL<input type="url" value={form.sourceUrl} onChange={e => setForm({ ...form, sourceUrl: e.target.value })} /></label>
          <div className="two-col">
            <label>Studio<select value={form.studioId} onChange={e => setForm({ ...form, studioId: e.target.value })}><option value="">Independent / none</option>{studios.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
            <label>Director<input value={form.director} onChange={e => setForm({ ...form, director: e.target.value })} /></label>
          </div>
          <div className="two-col">
            <label>Release date<input type="date" value={form.releaseDate} onChange={e => setForm({ ...form, releaseDate: e.target.value })} /></label>
            <label>Duration (seconds)<input type="number" min="1" value={form.durationSeconds} onChange={e => setForm({ ...form, durationSeconds: e.target.value })} /></label>
          </div>
          <label>
            Performers ({form.performerIds.length} linked)
            <div className="chip-grid" style={{ marginTop: 4 }}>
              {performers.map(p => {
                const selected = form.performerIds.includes(p.id);
                return (
                  <button
                    key={p.id} type="button"
                    className={`cast-chip ${selected ? "selected" : ""} ${p.performerType === "male" ? "male" : ""}`}
                    onClick={() => setForm({ ...form, performerIds: selected ? form.performerIds.filter(id => id !== p.id) : [...form.performerIds, p.id] })}
                  >
                    <span>{p.name}</span>
                    {selected ? <Check size={12} /> : <Plus size={12} />}
                  </button>
                );
              })}
            </div>
          </label>
          <label>
            Categories ({form.contentCategories.length})
            <div className="chip-grid" style={{ marginTop: 4 }}>
              {SCENE_CONTENT_CATEGORIES.map(c => {
                const selected = form.contentCategories.includes(c);
                return (
                  <button
                    key={c} type="button"
                    className={`cast-chip ${selected ? "selected" : ""}`}
                    onClick={() => setForm({ ...form, contentCategories: selected ? form.contentCategories.filter(x => x !== c) : [...form.contentCategories, c] })}
                  >
                    <span>{c.replace(/-/g, " ")}</span>
                    {selected ? <Check size={12} /> : <Plus size={12} />}
                  </button>
                );
              })}
            </div>
          </label>
          <label>Tags (comma-separated)<input value={form.genreTags} onChange={e => setForm({ ...form, genreTags: e.target.value })} /></label>
          <label>Notes<textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label>

          <details className="rate-details" open>
            <summary>Scene cover image (max 1)</summary>
            <div className="scene-edit-image-row">
              {sceneImage && (
                <div className="slot-preview-box" style={{ width: 120, height: 90 }}>
                  <PrivateImage screenshot={sceneImage} alt={scene.title} fit="contain" />
                </div>
              )}
              <div style={{ flex: 1, display: "grid", gap: 8 }}>
                <div className="check-row">
                  <select value={imageRating} onChange={e => setImageRating(e.target.value as ImageRating)} style={{ width: 110 }}>
                    <option value="sfw">SFW</option>
                    <option value="nude">Nude</option>
                  </select>
                  <label className="secondary" style={{ cursor: "pointer" }}>
                    {sceneImage ? "Replace" : "Upload"}
                    <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => {
                      const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void replaceSceneImage(f);
                    }} />
                  </label>
                  {sceneImage && (
                    <button type="button" className="text-button danger-text" onClick={() => {
                      void (async () => {
                        setBusy(true);
                        try { invalidatePrivateImageCache(`${sceneImage.id}:${sceneImage.storagePath || ""}`); await deleteScreenshot(sceneImage); await onMediaChange(); }
                        finally { setBusy(false); }
                      })();
                    }}>Remove</button>
                  )}
                </div>
                <div
                  className="paste-drop-strip"
                  tabIndex={0}
                  onPaste={e => {
                    const img = Array.from(e.clipboardData.items).find(item => item.type.startsWith("image/"));
                    const file = img?.getAsFile();
                    if (file) { e.preventDefault(); void replaceSceneImage(file); }
                  }}
                >
                  <span>Click &amp; press <strong>Cmd+V</strong> to paste image ({imageRating.toUpperCase()})</span>
                </div>
                {mediaError && <p className="error-text">{mediaError}</p>}
              </div>
            </div>
          </details>

          <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button></div>
        </form>
      </div>
    </div>
  );
}

function EditSessionModal({
  session, scenes, onClose, onSave
}: {
  session: Session | null; scenes: Scene[]; onClose: () => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
}) {
  const [form, setForm] = useState<SessionForm>({
    sceneId: session?.sceneId || "",
    viewedAt: toLocalDateTimeInput(session?.viewedAt),
    durationMinutes: session?.durationMinutes !== null && session?.durationMinutes !== undefined ? String(session.durationMinutes) : "",
    masturbated: session?.masturbated ?? false,
    ejaculated: session?.ejaculated ?? false,
    satisfaction: session?.satisfaction !== null && session?.satisfaction !== undefined ? String(session.satisfaction) : "",
    intentionality: session?.intentionality !== null && session?.intentionality !== undefined ? String(session.intentionality) : "",
    notes: session?.notes || "",
  });
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave({
        ...form,
        viewedAt: form.viewedAt ? new Date(form.viewedAt).toISOString() : new Date().toISOString(),
        durationMinutes: form.durationMinutes ? Number(form.durationMinutes) : null,
        satisfaction: form.satisfaction ? Number(form.satisfaction) : null,
        intentionality: form.intentionality ? Number(form.intentionality) : null,
      });
    } finally { setBusy(false); }
  }
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-head"><div><div className="eyebrow">{session ? "EDIT SESSION" : "LOG WATCH"}</div><h2>{session ? "Update viewing session" : "Log viewing session"}</h2></div><button className="icon-btn" onClick={onClose}><X /></button></div>
        <form onSubmit={e => void submit(e)} className="modal-form">
          <label>Scene<select value={form.sceneId} onChange={e => setForm({ ...form, sceneId: e.target.value })}><option value="">Unlinked session</option>{scenes.map(s => <option value={s.id} key={s.id}>{s.title}</option>)}</select></label>
          <div className="two-col"><label>Viewed at<input type="datetime-local" value={form.viewedAt} onChange={e => setForm({ ...form, viewedAt: e.target.value })} /></label><label>Duration (minutes)<input type="number" min="0" value={form.durationMinutes} onChange={e => setForm({ ...form, durationMinutes: e.target.value })} /></label></div>
          <div className="two-col"><label>Satisfaction (1–10)<input type="number" min="1" max="10" value={form.satisfaction} onChange={e => setForm({ ...form, satisfaction: e.target.value })} /></label><label>Intentionality (1–10)<input type="number" min="1" max="10" value={form.intentionality} onChange={e => setForm({ ...form, intentionality: e.target.value })} /></label></div>
          <div className="check-row"><label><input type="checkbox" checked={form.masturbated} onChange={e => setForm({ ...form, masturbated: e.target.checked })} /> Activity / Masturbated</label><label><input type="checkbox" checked={form.ejaculated} onChange={e => setForm({ ...form, ejaculated: e.target.checked })} /> Finished / Ejaculated</label></div>
          <label>Notes<textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label>
          <div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save session"}</button></div>
        </form>
      </div>
    </div>
  );
}
