import { useEffect, useState } from "react";
import { Camera, Check, Flame, Heart, Sparkles, X } from "lucide-react";
import { deleteScreenshot, saveSessionSafe, uploadScreenshot } from "./services";
import PrivateImage, { invalidatePrivateImageCache } from "./PrivateImage";
import {
  SESSION_HIGHLIGHT_TAGS,
  type ImageRating,
  type Scene,
  type Screenshot,
  type Session,
} from "./types";

type PendingFrame = {
  id: string;
  file: File;
  previewUrl: string;
  cummed: boolean;
  rating: ImageRating;
  note: string;
};

type Props = {
  session: Session | null;
  scenes: Scene[];
  screenshots: Screenshot[];
  initialSceneId?: string;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
};

function toLocalDateTimeInput(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type RatingRowProps = {
  label: string;
  hint: string;
  value: number | null;
  onChange: (v: number | null) => void;
};

function InteractiveRatingRow({ label, hint, value, onChange }: RatingRowProps) {
  return (
    <div className="rating-slider-row">
      <div className="rating-slider-meta">
        <div>
          <strong>{label}</strong>
          <span>{hint}</span>
        </div>
        <div className="rating-readout">
          <span className={value !== null ? "score-pill active" : "score-pill"}>
            {value !== null ? `${value} / 10` : "—"}
          </span>
          {value !== null && (
            <button type="button" className="icon-btn" onClick={() => onChange(null)} title="Clear rating">
              <X size={12} />
            </button>
          )}
        </div>
      </div>
      <div className="score-btn-strip" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => {
          const lit = value !== null && n <= value;
          return (
            <button
              key={n}
              type="button"
              className={`score-step ${lit ? "lit" : ""} ${value === n ? "exact" : ""}`}
              onClick={() => onChange(value === n ? null : n)}
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function SessionLoggerModal({
  session,
  scenes,
  screenshots,
  initialSceneId = "",
  onClose,
  onSaved,
}: Props) {
  const [sceneId, setSceneId] = useState(session?.sceneId || initialSceneId || "");
  const [viewedAt, setViewedAt] = useState(toLocalDateTimeInput(session?.viewedAt));
  const [durationMinutes, setDurationMinutes] = useState(
    session?.durationMinutes !== null && session?.durationMinutes !== undefined ? String(session.durationMinutes) : ""
  );
  const [masturbated, setMasturbated] = useState(session?.masturbated ?? false);
  const [ejaculated, setEjaculated] = useState(session?.ejaculated ?? false);
  const [peakTimestamp, setPeakTimestamp] = useState(session?.peakTimestamp || "");

  // 8 interactive ratings
  const [satisfaction, setSatisfaction] = useState<number | null>(session?.satisfaction ?? null);
  const [intentionality, setIntentionality] = useState<number | null>(session?.intentionality ?? null);
  const [performanceRating, setPerformanceRating] = useState<number | null>(session?.performanceRating ?? null);
  const [dirtyTalkRating, setDirtyTalkRating] = useState<number | null>(session?.dirtyTalkRating ?? null);
  const [moaningRating, setMoaningRating] = useState<number | null>(session?.moaningRating ?? null);
  const [expressionRating, setExpressionRating] = useState<number | null>(session?.expressionRating ?? null);
  const [chemistryRating, setChemistryRating] = useState<number | null>(session?.chemistryRating ?? null);
  const [productionRating, setProductionRating] = useState<number | null>(session?.productionRating ?? null);

  // Highlight chips + rich text
  const [highlights, setHighlights] = useState<string[]>(session?.highlights ? [...session.highlights] : []);
  const [standoutNotes, setStandoutNotes] = useState(session?.standoutNotes || "");
  const [notes, setNotes] = useState(session?.notes || "");

  // Pending pasted/uploaded favorite frames
  const [pendingFrames, setPendingFrames] = useState<PendingFrame[]>([]);
  const [frameRatingMode, setFrameRatingMode] = useState<ImageRating>("nude");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    return () => {
      for (const f of pendingFrames) URL.revokeObjectURL(f.previewUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const existingFrames = session
    ? screenshots.filter(im => !im.performerId && im.sessionId === session.id)
    : [];

  const activeScene = scenes.find(s => s.id === sceneId) || null;
  const activeSceneThumb = activeScene
    ? screenshots.find(im => !im.performerId && im.sceneId === activeScene.id && (im.imageRating || "sfw") === "sfw")
    : undefined;

  function addFrameFile(file: File | null, markCummed = false) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("Paste or upload a JPG, PNG, or WebP frame.");
      return;
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setPendingFrames(prev => [
      ...prev,
      {
        id,
        file,
        previewUrl: URL.createObjectURL(file),
        cummed: markCummed,
        rating: frameRatingMode,
        note: peakTimestamp.trim() ? `@ ${peakTimestamp.trim()}` : "",
      },
    ]);
    setError("");
  }

  function removePendingFrame(id: string) {
    setPendingFrames(prev => {
      const target = prev.find(f => f.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(f => f.id !== id);
    });
  }

  const toggleHighlight = (tag: string) => {
    setHighlights(prev => (prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]));
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const payload = {
        sceneId,
        viewedAt: viewedAt ? new Date(viewedAt).toISOString() : new Date().toISOString(),
        durationMinutes: durationMinutes ? Number(durationMinutes) : null,
        masturbated,
        ejaculated,
        satisfaction,
        intentionality,
        performanceRating,
        dirtyTalkRating,
        moaningRating,
        expressionRating,
        chemistryRating,
        productionRating,
        peakTimestamp: peakTimestamp.trim(),
        highlights,
        standoutNotes: standoutNotes.trim(),
        notes: notes.trim(),
      };
      const saved = await saveSessionSafe(payload, session?.id);

      // Upload any pasted/attached favorite or finishing frames
      for (const frame of pendingFrames) {
        await uploadScreenshot(frame.file, sceneId, {
          sessionId: saved.id,
          cummed: frame.cummed,
          frameNote: frame.note.trim(),
          imageRating: frame.rating,
        });
      }

      await onSaved(
        pendingFrames.length
          ? `Session saved with ${pendingFrames.length} frame(s)!`
          : session ? "Session updated" : "Viewing session logged"
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save session.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-wide session-modal">
        <div className="modal-head">
          <div>
            <div className="eyebrow">{session ? "EDIT SESSION" : "IMMERSIVE WATCH LOG"}</div>
            <h2>{session ? "Update viewing session" : "Log viewing session"}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X /></button>
        </div>

        <form onSubmit={e => void handleSubmit(e)} className="modal-form session-form">
          {/* Scene + Timing */}
          <div className="session-scene-header">
            {activeSceneThumb && (
              <div className="session-scene-thumb">
                <PrivateImage screenshot={activeSceneThumb} alt={activeScene?.title || "Scene"} fit="cover" />
              </div>
            )}
            <div style={{ flex: 1, display: "grid", gap: 10 }}>
              <label>
                Scene
                <select value={sceneId} onChange={e => setSceneId(e.target.value)}>
                  <option value="">Unlinked session</option>
                  {scenes.map(s => <option value={s.id} key={s.id}>{s.title}</option>)}
                </select>
              </label>
              <div className="three-col">
                <label>Viewed at<input type="datetime-local" value={viewedAt} onChange={e => setViewedAt(e.target.value)} /></label>
                <label>Duration (min)<input type="number" min="0" value={durationMinutes} onChange={e => setDurationMinutes(e.target.value)} placeholder="e.g. 24" /></label>
                <label>Peak / Finish time<input value={peakTimestamp} onChange={e => setPeakTimestamp(e.target.value)} placeholder="e.g. 14:32" /></label>
              </div>
            </div>
          </div>

          {/* Clean Toggle Pills (fixes stacked checkbox bug!) */}
          <div className="session-toggle-row">
            <button
              type="button"
              className={`session-pill ${masturbated ? "active" : ""}`}
              onClick={() => setMasturbated(prev => !prev)}
            >
              {masturbated ? <Check size={14} /> : <Heart size={14} />}
              <span>Activity / Masturbated</span>
            </button>
            <button
              type="button"
              className={`session-pill finish ${ejaculated ? "active" : ""}`}
              onClick={() => {
                setEjaculated(prev => {
                  const next = !prev;
                  if (next) setMasturbated(true);
                  return next;
                });
              }}
            >
              {ejaculated ? <Check size={14} /> : <Flame size={14} />}
              <span>Finished / Ejaculated</span>
            </button>
          </div>

          {/* Interactive 1–10 Ratings */}
          <div className="ratings-panel">
            <div className="ratings-panel-head">
              <Sparkles size={14} />
              <strong>Detailed ratings (tap 1–10 · optional)</strong>
            </div>
            <InteractiveRatingRow label="Overall satisfaction" hint="How good the session felt overall" value={satisfaction} onChange={setSatisfaction} />
            <InteractiveRatingRow label="Her performance" hint="Energy, presence, commitment & vibe" value={performanceRating} onChange={setPerformanceRating} />
            <InteractiveRatingRow label="Dirty talk & voice" hint="Tone, phrasing, confidence & vocal tease" value={dirtyTalkRating} onChange={setDirtyTalkRating} />
            <InteractiveRatingRow label="Moaning & vocal energy" hint="Realness, intensity & rhythm" value={moaningRating} onChange={setMoaningRating} />
            <InteractiveRatingRow label="Facial expressions" hint="Eye contact, reactions & intensity" value={expressionRating} onChange={setExpressionRating} />
            <InteractiveRatingRow label="Chemistry & pacing" hint="Flow, buildup & co-star dynamic" value={chemistryRating} onChange={setChemistryRating} />
            <InteractiveRatingRow label="Production & visuals" hint="Lighting, framing, audio & look" value={productionRating} onChange={setProductionRating} />
            <InteractiveRatingRow label="Intentionality" hint="Planned & mindful vs. impulsive" value={intentionality} onChange={setIntentionality} />
          </div>

          {/* Highlight Chips */}
          <div className="session-section">
            <span className="eyebrow">WHAT STOOD OUT / WHAT YOU LOVED</span>
            <div className="chip-grid" style={{ marginTop: 8 }}>
              {SESSION_HIGHLIGHT_TAGS.map(tag => {
                const active = highlights.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`cast-chip ${active ? "selected" : ""}`}
                    onClick={() => toggleHighlight(tag)}
                  >
                    <span>{tag}</span>
                    {active && <Check size={12} />}
                  </button>
                );
              })}
            </div>
            <label style={{ marginTop: 10 }}>
              What specifically hooked you in her?
              <textarea
                value={standoutNotes}
                onChange={e => setStandoutNotes(e.target.value)}
                placeholder="Her eye contact during…, the way she sounded when…, exact moment that did it…"
                rows={2}
              />
            </label>
          </div>

          {/* Favorite Frames & Finishing Frame Paste / Upload */}
          <div className="session-section">
            <div className="ratings-panel-head" style={{ justifyContent: "space-between" }}>
              <div className="check-row" style={{ alignItems: "center" }}>
                <Camera size={14} />
                <strong>Favorite frames &amp; finishing moment ({existingFrames.length + pendingFrames.length})</strong>
              </div>
              <div className="visibility-toggle" style={{ width: 150 }}>
                <button type="button" className={frameRatingMode === "sfw" ? "active" : ""} onClick={() => setFrameRatingMode("sfw")}>SFW</button>
                <button type="button" className={frameRatingMode === "nude" ? "active nsfw" : ""} onClick={() => setFrameRatingMode("nude")}>NSFW</button>
              </div>
            </div>

            <div
              className="paste-drop-strip"
              style={{ marginTop: 8 }}
              tabIndex={0}
              onPaste={e => {
                const img = Array.from(e.clipboardData.items).find(item => item.type.startsWith("image/"));
                const file = img?.getAsFile();
                if (file) {
                  e.preventDefault();
                  addFrameFile(file, false);
                }
              }}
            >
              <span>Click here &amp; press <strong>Cmd+V / Ctrl+V</strong> to paste a frame screenshot</span>
              <div className="check-row">
                <label className="secondary" style={{ cursor: "pointer", padding: "6px 10px" }}>
                  + Add loved frame
                  <input
                    type="file" accept="image/jpeg,image/png,image/webp" multiple hidden
                    onChange={e => {
                      Array.from(e.target.files || []).forEach(f => addFrameFile(f, false));
                      e.currentTarget.value = "";
                    }}
                  />
                </label>
                <label className="link-pill accent" style={{ cursor: "pointer" }}>
                  <Flame size={11} /> Finishing frame
                  <input
                    type="file" accept="image/jpeg,image/png,image/webp" hidden
                    onChange={e => {
                      addFrameFile(e.target.files?.[0] || null, true);
                      e.currentTarget.value = "";
                    }}
                  />
                </label>
              </div>
            </div>

            {(existingFrames.length > 0 || pendingFrames.length > 0) && (
              <div className="frame-strip-grid">
                {existingFrames.map(im => (
                  <div className={`frame-mini-card ${im.cummed ? "finishing" : ""}`} key={im.id}>
                    <div className="frame-mini-media">
                      <PrivateImage screenshot={im} alt={im.frameNote || "Session frame"} fit="contain" />
                      {im.cummed && <span className="frame-mini-badge"><Flame size={10} /> Finish</span>}
                    </div>
                    <div className="frame-mini-meta">
                      <small>{im.frameNote || (im.imageRating || "sfw").toUpperCase()}</small>
                      <button
                        type="button" className="icon-btn danger-icon"
                        onClick={() => {
                          if (!window.confirm("Delete this frame?")) return;
                          invalidatePrivateImageCache(`${im.id}:${im.storagePath || ""}`);
                          void deleteScreenshot(im).then(() => onSaved("Frame removed"));
                        }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                ))}
                {pendingFrames.map(frame => (
                  <div className={`frame-mini-card ${frame.cummed ? "finishing" : ""}`} key={frame.id}>
                    <div className="frame-mini-media">
                      <img src={frame.previewUrl} alt="Pending frame" />
                      <button type="button" className="icon-btn preview-clear" onClick={() => removePendingFrame(frame.id)}>
                        <X size={12} />
                      </button>
                    </div>
                    <div className="frame-mini-controls">
                      <input
                        value={frame.note}
                        onChange={e => setPendingFrames(prev => prev.map(f => (f.id === frame.id ? { ...f, note: e.target.value } : f)))}
                        placeholder="Moment / timestamp note…"
                      />
                      <button
                        type="button"
                        className={`cummed-pill ${frame.cummed ? "active" : ""}`}
                        onClick={() => setPendingFrames(prev => prev.map(f => (f.id === frame.id ? { ...f, cummed: !f.cummed } : f)))}
                      >
                        {frame.cummed ? "🔥 Made me finish" : "♡ Loved frame"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <label>
            General session notes
            <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Anything else about the mood or session…" rows={2} />
          </label>

          {error && <p className="error-text">{error}</p>}

          <div className="modal-actions">
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : session ? "Save session changes" : `Save session${pendingFrames.length ? ` + ${pendingFrames.length} frame(s)` : ""}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
