import { useEffect, useMemo, useState } from "react";
import {
  Camera, ChevronLeft, ChevronRight, Eye, EyeOff, Film, Maximize2, Star, Trash2, Users, X
} from "lucide-react";
import PrivateImage, { invalidatePrivateImageCache } from "./PrivateImage";
import {
  PERFORMER_IMAGE_SLOTS,
  type ImageRating,
  type Performer,
  type PerformerImageSlot,
  type Scene,
  type Screenshot,
  type Studio,
} from "./types";

type ImagesTabProps = {
  screenshots: Screenshot[];
  scenes: Scene[];
  performers: Performer[];
  studios: Studio[];
  initialGroup?: "scenes" | "performers";
  initialSceneId?: string;
  initialPerformerId?: string;
  initialStudioId?: string;
  onUpload: (file: File, sceneId: string, options?: { performerId?: string; imageRating?: ImageRating; imageSlot?: string }) => Promise<void>;
  onUpdateMeta: (id: string, data: Record<string, unknown>) => Promise<void>;
  onDelete: (item: Screenshot) => Promise<void>;
  onOpenScene: (sceneId: string) => void;
  onOpenPerformer: (performer: Performer) => void;
};

export default function ImagesTab({
  screenshots,
  scenes,
  performers,
  studios,
  initialGroup = "scenes",
  initialSceneId = "",
  initialPerformerId = "",
  initialStudioId = "",
  onUpload,
  onUpdateMeta,
  onDelete,
  onOpenScene,
  onOpenPerformer,
}: ImagesTabProps) {
  const [group, setGroup] = useState<"scenes" | "performers">(initialGroup);
  const [showNsfw, setShowNsfw] = useState(false);

  // Filters
  const [sceneFilter, setSceneFilter] = useState(initialSceneId);
  const [studioFilter, setStudioFilter] = useState(initialStudioId);
  const [tagFilter, setTagFilter] = useState("");
  const [sceneRatingFilter, setSceneRatingFilter] = useState<"all" | ImageRating>("all");
  const [performerFilter, setPerformerFilter] = useState(initialPerformerId);
  const [slotFilter, setSlotFilter] = useState<"all" | PerformerImageSlot>("all");

  // Direct upload / paste state
  const [uploadSceneId, setUploadSceneId] = useState(initialSceneId);
  const [uploadPerformerId, setUploadPerformerId] = useState(initialPerformerId);
  const [uploadRating, setUploadRating] = useState<ImageRating>("sfw");
  const [uploadSlot, setUploadSlot] = useState<PerformerImageSlot>("full_body");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Lightbox full-resolution viewer
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  useEffect(() => { setGroup(initialGroup); }, [initialGroup]);
  useEffect(() => { if (initialSceneId) { setSceneFilter(initialSceneId); setUploadSceneId(initialSceneId); } }, [initialSceneId]);
  useEffect(() => { if (initialPerformerId) { setPerformerFilter(initialPerformerId); setUploadPerformerId(initialPerformerId); } }, [initialPerformerId]);
  useEffect(() => { if (initialStudioId) setStudioFilter(initialStudioId); }, [initialStudioId]);

  const nonMalePerformers = useMemo(
    () => performers.filter(p => p.performerType !== "male"),
    [performers]
  );

  const sceneImages = useMemo(() => {
    return screenshots
      .filter(im => !im.performerId)
      .filter(im => {
        if (sceneFilter && im.sceneId !== sceneFilter) return false;
        const sc = scenes.find(s => s.id === im.sceneId);
        if (studioFilter && sc?.studioId !== studioFilter) return false;
        if (tagFilter.trim() && !(sc?.genreTags || "").toLowerCase().includes(tagFilter.trim().toLowerCase())) return false;
        if (sceneRatingFilter !== "all" && (im.imageRating || "sfw") !== sceneRatingFilter) return false;
        if (!showNsfw && (im.imageRating || "sfw") === "nude") return false;
        return true;
      });
  }, [screenshots, scenes, sceneFilter, studioFilter, tagFilter, sceneRatingFilter, showNsfw]);

  const performerImages = useMemo(() => {
    return screenshots
      .filter(im => Boolean(im.performerId))
      .filter(im => {
        if (performerFilter && im.performerId !== performerFilter) return false;
        if (slotFilter !== "all" && (im.imageSlot || "full_body") !== slotFilter) return false;
        if (!showNsfw && (im.imageRating || "sfw") === "nude") return false;
        return true;
      });
  }, [screenshots, performerFilter, slotFilter, showNsfw]);

  const hiddenNsfwCount = useMemo(() => {
    const base = group === "scenes"
      ? screenshots.filter(im => !im.performerId)
      : screenshots.filter(im => Boolean(im.performerId));
    return base.filter(im => (im.imageRating || "sfw") === "nude").length;
  }, [screenshots, group]);

  const displayed = group === "scenes" ? sceneImages : performerImages;
  const lightboxIndex = lightboxId ? displayed.findIndex(im => im.id === lightboxId) : -1;
  const lightboxItem = lightboxIndex >= 0 ? displayed[lightboxIndex] : null;

  useEffect(() => {
    if (!lightboxItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxId(null);
      if (e.key === "ArrowRight" && lightboxIndex < displayed.length - 1) setLightboxId(displayed[lightboxIndex + 1].id);
      if (e.key === "ArrowLeft" && lightboxIndex > 0) setLightboxId(displayed[lightboxIndex - 1].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxItem, lightboxIndex, displayed]);

  async function handleFileUpload(file: File | null) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("Choose or paste a JPG, PNG, or WebP image.");
      return;
    }
    if (group === "performers" && !uploadPerformerId) {
      setError("Select a performer before uploading.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (group === "scenes") {
        await onUpload(file, uploadSceneId, { imageRating: uploadRating });
        setNotice(`Uploaded ${uploadRating.toUpperCase()} scene image.`);
      } else {
        const slot = uploadRating === "sfw" ? "full_body" : uploadSlot;
        await onUpload(file, "", { performerId: uploadPerformerId, imageRating: uploadRating, imageSlot: slot });
        if (uploadRating === "nude") setShowNsfw(true);
        setNotice(`Uploaded ${uploadRating.toUpperCase()} ${slot.replace(/_/g, " ")} image.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item: Screenshot) {
    if (!window.confirm("Delete this private image permanently?")) return;
    setBusy(true);
    try {
      invalidatePrivateImageCache(`${item.id}:${item.storagePath || ""}`);
      await onDelete(item);
      if (lightboxId === item.id) setLightboxId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete image.");
    } finally {
      setBusy(false);
    }
  }

  const slotLabel = (slot?: string) => (slot || "full_body").replace(/_/g, " ");

  return (
    <section className="images-page">
      <div className="section-head">
        <div>
          <h2>Private gallery</h2>
          <p>Uncropped editorial view of your scenes &amp; performer archives. Every file stays private to your account.</p>
        </div>
        <div className="gallery-header-controls">
          <div className="type-tabs">
            <button type="button" className={group === "scenes" ? "type-tab selected" : "type-tab"} onClick={() => setGroup("scenes")}>
              <Film size={12} /> Scenes &amp; Studios ({sceneImages.length})
            </button>
            <button type="button" className={group === "performers" ? "type-tab selected" : "type-tab"} onClick={() => setGroup("performers")}>
              <Users size={12} /> Performers ({performerImages.length})
            </button>
          </div>
          <button
            type="button"
            className={`nsfw-pill ${showNsfw ? "active" : ""}`}
            onClick={() => setShowNsfw(prev => !prev)}
          >
            {showNsfw ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>{showNsfw ? "NSFW Visible" : `Show NSFW${hiddenNsfwCount ? ` (${hiddenNsfwCount})` : ""}`}</span>
          </button>
        </div>
      </div>

      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={15} /></button></div>}
      {notice && <div className="info-banner"><span>{notice}</span><button onClick={() => setNotice("")}><X size={14} /></button></div>}

      {/* Upload / Paste + Filter Bar */}
      <div className="surface gallery-toolbar">
        <div
          className="paste-drop-strip"
          tabIndex={0}
          onPaste={e => {
            const img = Array.from(e.clipboardData.items).find(item => item.type.startsWith("image/"));
            const file = img?.getAsFile();
            if (file) {
              e.preventDefault();
              void handleFileUpload(file);
            }
          }}
        >
          <Camera size={18} />
          <span>{busy ? "Compressing & saving…" : "Click to paste (Cmd+V) or choose image"}</span>
          <label className="secondary" style={{ cursor: "pointer" }}>
            Browse
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={e => {
                void handleFileUpload(e.target.files?.[0] || null);
                e.currentTarget.value = "";
              }}
            />
          </label>
        </div>

        <div className="gallery-upload-meta">
          {group === "scenes" ? (
            <label>
              Target scene
              <select value={uploadSceneId} onChange={e => setUploadSceneId(e.target.value)}>
                <option value="">Unlinked</option>
                {scenes.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
            </label>
          ) : (
            <label>
              Target performer (non-male)
              <select value={uploadPerformerId} onChange={e => setUploadPerformerId(e.target.value)}>
                <option value="">Select performer…</option>
                {nonMalePerformers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label>
            Rating
            <select value={uploadRating} onChange={e => {
              const r = e.target.value as ImageRating;
              setUploadRating(r);
              if (r === "sfw") setUploadSlot("full_body");
            }}>
              <option value="sfw">SFW</option>
              <option value="nude">Nude / NSFW</option>
            </select>
          </label>
          {group === "performers" && uploadRating === "nude" && (
            <label>
              Body part
              <select value={uploadSlot} onChange={e => setUploadSlot(e.target.value as PerformerImageSlot)}>
                {PERFORMER_IMAGE_SLOTS.map(s => <option key={s} value={s}>{slotLabel(s)}</option>)}
              </select>
            </label>
          )}
        </div>

        <div className="gallery-filters">
          {group === "scenes" ? (
            <>
              <select value={studioFilter} onChange={e => setStudioFilter(e.target.value)}>
                <option value="">All studios</option>
                {studios.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}
              </select>
              <select value={sceneFilter} onChange={e => setSceneFilter(e.target.value)}>
                <option value="">All scenes</option>
                {scenes.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
              <select value={sceneRatingFilter} onChange={e => setSceneRatingFilter(e.target.value as "all" | ImageRating)}>
                <option value="all">All ratings</option>
                <option value="sfw">SFW only</option>
                <option value="nude">NSFW only</option>
              </select>
              <input value={tagFilter} onChange={e => setTagFilter(e.target.value)} placeholder="Filter by tag…" />
            </>
          ) : (
            <>
              <select value={performerFilter} onChange={e => setPerformerFilter(e.target.value)}>
                <option value="">All performers</option>
                {nonMalePerformers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <div className="chip-grid">
                <button type="button" className={`cast-chip ${slotFilter === "all" ? "selected" : ""}`} onClick={() => setSlotFilter("all")}>All</button>
                {PERFORMER_IMAGE_SLOTS.map(s => (
                  <button
                    key={s}
                    type="button"
                    className={`cast-chip ${slotFilter === s ? "selected" : ""}`}
                    style={{ textTransform: "capitalize" }}
                    onClick={() => setSlotFilter(s)}
                  >
                    {slotLabel(s)}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Gallery Grid */}
      {displayed.length === 0 ? (
        <div className="surface empty-state">
          <div className="empty-symbol"><Camera size={22} /></div>
          <b>No images match this view</b>
          <p>
            {!showNsfw && hiddenNsfwCount > 0
              ? `${hiddenNsfwCount} NSFW image(s) are hidden. Toggle "Show NSFW" above to reveal them.`
              : "Paste a copied image or click Browse above to add to your private gallery."}
          </p>
        </div>
      ) : (
        <div className={group === "performers" ? "gallery-grid-performers" : "gallery-grid-scenes"}>
          {displayed.map(im => {
            const sc = scenes.find(s => s.id === im.sceneId);
            const st = sc ? studios.find(x => x.id === sc.studioId) : undefined;
            const perf = performers.find(p => p.id === im.performerId);
            const isNude = (im.imageRating || "sfw") === "nude";

            return (
              <article className={`gallery-card ${group === "performers" ? "portrait" : ""} ${isNude ? "nsfw-card" : ""}`} key={im.id}>
                <button type="button" className="gallery-media-btn" onClick={() => setLightboxId(im.id)}>
                  <PrivateImage screenshot={im} alt={perf?.name || sc?.title || "Private image"} fit="contain" />
                  <span className="gallery-zoom-hint"><Maximize2 size={14} /></span>
                  <span className={`rating-badge ${isNude ? "nude" : "sfw"}`}>
                    {isNude ? "NSFW" : "SFW"}
                  </span>
                  {group === "performers" && (
                    <span className="slot-badge">{slotLabel(im.imageSlot)}</span>
                  )}
                </button>

                <div className="gallery-card-body">
                  <div className="gallery-card-head">
                    {group === "scenes" ? (
                      <button type="button" className="entity-link-btn" onClick={() => sc && onOpenScene(sc.id)}>
                        {sc?.title || "Unlinked scene"}
                      </button>
                    ) : (
                      <button type="button" className="entity-link-btn" onClick={() => perf && onOpenPerformer(perf)}>
                        {perf?.name || "Performer"}
                      </button>
                    )}
                    <button type="button" className="icon-btn danger-icon" onClick={() => void handleDelete(im)} title="Delete image">
                      <Trash2 size={14} />
                    </button>
                  </div>

                  {group === "scenes" ? (
                    <div className="gallery-card-footer">
                      <span className="helper" style={{ margin: 0 }}>{st?.name || "Independent"}</span>
                      <button
                        type="button"
                        className={`cummed-pill ${im.cummed ? "active" : ""}`}
                        onClick={() => void onUpdateMeta(im.id, { cummed: !im.cummed })}
                      >
                        {im.cummed ? "✓ Cummed" : "Mark cummed"}
                      </button>
                    </div>
                  ) : (
                    <div className="star-rating-row" aria-label="Rate body part image">
                      {[1, 2, 3, 4, 5].map(star => {
                        const lit = Boolean(im.starRating && im.starRating >= star);
                        return (
                          <button
                            key={star}
                            type="button"
                            className={`star-btn ${lit ? "lit" : ""}`}
                            onClick={() => void onUpdateMeta(im.id, { starRating: im.starRating === star ? null : star })}
                            title={`${star} star${star > 1 ? "s" : ""}`}
                          >
                            <Star size={14} fill={lit ? "currentColor" : "none"} />
                          </button>
                        );
                      })}
                      <span className="helper" style={{ margin: "0 0 0 auto" }}>
                        {im.starRating ? `${im.starRating}/5` : "Unrated"}
                      </span>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Full-Resolution Lightbox Viewer */}
      {lightboxItem && (
        <div className="lightbox-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setLightboxId(null); }}>
          <button type="button" className="lightbox-close icon-btn" onClick={() => setLightboxId(null)} aria-label="Close viewer">
            <X size={22} />
          </button>
          {lightboxIndex > 0 && (
            <button type="button" className="lightbox-nav prev icon-btn" onClick={() => setLightboxId(displayed[lightboxIndex - 1].id)} aria-label="Previous">
              <ChevronLeft size={26} />
            </button>
          )}
          <div className="lightbox-stage">
            <div className="lightbox-media">
              <PrivateImage screenshot={lightboxItem} alt="Full view" fit="contain" />
            </div>
            <div className="lightbox-bar">
              <div>
                <strong>
                  {group === "performers"
                    ? `${performers.find(p => p.id === lightboxItem.performerId)?.name || "Performer"} · ${slotLabel(lightboxItem.imageSlot)}`
                    : scenes.find(s => s.id === lightboxItem.sceneId)?.title || "Unlinked scene"}
                </strong>
                <span className={`rating-badge inline ${(lightboxItem.imageRating || "sfw") === "nude" ? "nude" : "sfw"}`}>
                  {(lightboxItem.imageRating || "sfw").toUpperCase()}
                </span>
              </div>
              {group === "performers" ? (
                <div className="star-rating-row">
                  {[1, 2, 3, 4, 5].map(star => {
                    const lit = Boolean(lightboxItem.starRating && lightboxItem.starRating >= star);
                    return (
                      <button
                        key={star}
                        type="button"
                        className={`star-btn ${lit ? "lit" : ""}`}
                        onClick={() => void onUpdateMeta(lightboxItem.id, { starRating: lightboxItem.starRating === star ? null : star })}
                      >
                        <Star size={16} fill={lit ? "currentColor" : "none"} />
                      </button>
                    );
                  })}
                </div>
              ) : (
                <button
                  type="button"
                  className={`cummed-pill ${lightboxItem.cummed ? "active" : ""}`}
                  onClick={() => void onUpdateMeta(lightboxItem.id, { cummed: !lightboxItem.cummed })}
                >
                  {lightboxItem.cummed ? "✓ Cummed" : "Mark cummed"}
                </button>
              )}
              <button type="button" className="text-button danger-text" onClick={() => void handleDelete(lightboxItem)}>
                Delete
              </button>
            </div>
          </div>
          {lightboxIndex < displayed.length - 1 && (
            <button type="button" className="lightbox-nav next icon-btn" onClick={() => setLightboxId(displayed[lightboxIndex + 1].id)} aria-label="Next">
              <ChevronRight size={26} />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
