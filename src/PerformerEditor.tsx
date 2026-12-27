import { useMemo, useState } from "react";
import { X } from "lucide-react";
import {
  blankPerformerDraft,
  computeMissingFields,
  draftFromScraperJson,
  findMatchingPerformer,
  normalizeTags,
  parsePerformerMetadataText,
  performerToDraft,
} from "./performerUtils";
import { PERFORMER_IMAGE_SLOTS, type ImageRating, type Performer, type PerformerDraft, type PerformerImageSlot, type PerformerType, type Screenshot } from "./types";
import { deleteScreenshot, uploadScreenshot } from "./services";
import PrivateImage, { invalidatePrivateImageCache } from "./PrivateImage";

type Props = {
  existingPerformers: Performer[];
  editingPerformer: Performer | null;
  screenshots?: Screenshot[];
  onMediaChange?: () => Promise<void>;
  onClose: () => void;
  onSaveNew: (draft: PerformerDraft) => Promise<void>;
  onSaveEdit: (id: string, draft: PerformerDraft, existing: Performer) => Promise<void>;
};

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:4175";

function siteSearchUrl(domain: string, query: string) {
  return `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} ${query.trim()}`)}`;
}

function nullableNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function nullableText(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed || null;
}

export default function PerformerEditor({
  existingPerformers,
  editingPerformer,
  screenshots = [],
  onMediaChange,
  onClose,
  onSaveNew,
  onSaveEdit,
}: Props) {
  const [draft, setDraft] = useState<PerformerDraft>(() =>
    editingPerformer ? performerToDraft(editingPerformer) : blankPerformerDraft("female")
  );
  const [tagsInput, setTagsInput] = useState(() => (editingPerformer?.tags || []).join(", "));
  const [pasteText, setPasteText] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [bridgeUrl, setBridgeUrl] = useState(DEFAULT_BRIDGE_URL);
  const [bridgeToken, setBridgeToken] = useState("");
  const [scrapeQuery, setScrapeQuery] = useState(() => editingPerformer?.profileUrl || editingPerformer?.name || "");
  const [busy, setBusy] = useState(false);
  const [imageRating, setImageRating] = useState<ImageRating>("sfw");
  const [pasteSlot, setPasteSlot] = useState<PerformerImageSlot>("full_body");
  const [notice, setNotice] = useState("");
  const [err, setErr] = useState("");

  const isMale = draft.performerType === "male";

  const duplicateMatch = useMemo(() => {
    if (editingPerformer) return null;
    if (!draft.name.trim() && !draft.profileUrl.trim()) return null;
    const match = findMatchingPerformer(
      { name: draft.name, aliases: draft.aliases, profileUrl: draft.profileUrl },
      existingPerformers
    );
    return match.kind === "none" ? null : match;
  }, [draft.name, draft.aliases, draft.profileUrl, editingPerformer, existingPerformers]);

  const missingFields = useMemo(() => computeMissingFields(draft), [draft]);

  function applyParsedDraft(parsed: PerformerDraft, statusNote: string) {
    setDraft(old => ({
      ...old,
      name: parsed.name || old.name,
      aliases: parsed.aliases || old.aliases,
      profileUrl: parsed.profileUrl || old.profileUrl,
      performerType: parsed.performerType !== "unknown" ? parsed.performerType : old.performerType,
      heightCm: old.manualOverrides.heightCm !== undefined ? old.heightCm : (parsed.heightCm ?? old.heightCm),
      heightRaw: old.manualOverrides.heightRaw !== undefined ? old.heightRaw : (parsed.heightRaw ?? old.heightRaw),
      weightKg: old.manualOverrides.weightKg !== undefined ? old.weightKg : (parsed.weightKg ?? old.weightKg),
      weightRaw: old.manualOverrides.weightRaw !== undefined ? old.weightRaw : (parsed.weightRaw ?? old.weightRaw),
      measurementsRaw: old.manualOverrides.measurementsRaw !== undefined ? old.measurementsRaw : (parsed.measurementsRaw ?? old.measurementsRaw),
      bustCm: old.manualOverrides.bustCm !== undefined ? old.bustCm : (parsed.bustCm ?? old.bustCm),
      waistCm: old.manualOverrides.waistCm !== undefined ? old.waistCm : (parsed.waistCm ?? old.waistCm),
      hipsCm: old.manualOverrides.hipsCm !== undefined ? old.hipsCm : (parsed.hipsCm ?? old.hipsCm),
      cupBand: old.manualOverrides.cupBand !== undefined ? old.cupBand : (parsed.cupBand ?? old.cupBand),
      cupSize: old.manualOverrides.cupSize !== undefined ? old.cupSize : (parsed.cupSize ?? old.cupSize),
      cupRaw: old.manualOverrides.cupRaw !== undefined ? old.cupRaw : (parsed.cupRaw ?? old.cupRaw),
      breastType: old.manualOverrides.breastType !== undefined ? old.breastType : (parsed.breastType ?? old.breastType),
      breastSizeCategory: old.manualOverrides.breastSizeCategory !== undefined ? old.breastSizeCategory : (parsed.breastSizeCategory ?? old.breastSizeCategory),
      hairColor: old.manualOverrides.hairColor !== undefined ? old.hairColor : (parsed.hairColor ?? old.hairColor),
      eyeColor: old.manualOverrides.eyeColor !== undefined ? old.eyeColor : (parsed.eyeColor ?? old.eyeColor),
      nationality: old.manualOverrides.nationality !== undefined ? old.nationality : (parsed.nationality ?? old.nationality),
      ethnicity: old.manualOverrides.ethnicity !== undefined ? old.ethnicity : (parsed.ethnicity ?? old.ethnicity),
      penisLengthCm: old.manualOverrides.penisLengthCm !== undefined ? old.penisLengthCm : (parsed.penisLengthCm ?? old.penisLengthCm),
      penisLengthRaw: old.manualOverrides.penisLengthRaw !== undefined ? old.penisLengthRaw : (parsed.penisLengthRaw ?? old.penisLengthRaw),
      tags: normalizeTags([...old.tags, ...parsed.tags]),
      fieldSources: { ...parsed.fieldSources, ...old.fieldSources },
      sourceName: parsed.sourceName || old.sourceName,
      scrapeStatus: parsed.scrapeStatus,
      scrapeError: parsed.scrapeError,
      lastScrapedAt: parsed.lastScrapedAt || new Date().toISOString(),
    }));
    const mergedTags = normalizeTags([...draft.tags, ...parsed.tags]);
    setTagsInput(mergedTags.join(", "));
    setErr("");
    setNotice(statusNote);
  }

  function handleParsePaste() {
    if (!pasteText.trim()) {
      setErr("Paste performer profile text first.");
      return;
    }
    const parsed = parsePerformerMetadataText(pasteText, draft.performerType, draft.profileUrl || null);
    applyParsedDraft(parsed, "Parsed fields from pasted text (manual overrides preserved). Review before saving.");
  }

  function handleImportJson() {
    if (!jsonText.trim()) {
      setErr("Paste JSON output from backend/scraper/cli.py first.");
      return;
    }
    try {
      const parsed = draftFromScraperJson(JSON.parse(jsonText) as unknown);
      applyParsedDraft(parsed, "Imported structured scraper JSON with source attribution.");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not parse scraper JSON.");
    }
  }

  async function callBridge(path: string, body: Record<string, unknown>) {
    if (!bridgeToken.trim()) {
      throw new Error("Enter the access token printed by `python3 -m backend.scraper.api_server`.");
    }
    const response = await fetch(`${bridgeUrl.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bridgeToken.trim()}`,
      },
      body: JSON.stringify(body),
    });
    const payload = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      throw new Error(typeof payload.error === "string" ? payload.error : `Scraper bridge returned HTTP ${response.status}.`);
    }
    return payload;
  }

  async function handleLiveScrape() {
    if (!scrapeQuery.trim()) {
      setErr("Enter a performer name or public Babepedia profile URL.");
      return;
    }
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const payload = await callBridge("/scrape-performer", {
        query: scrapeQuery.trim(),
        performerType: draft.performerType,
        useCache: true,
      });
      if (payload.profile) {
        const parsed = draftFromScraperJson(payload);
        const note = typeof payload.match_reason === "string" && payload.match_reason
          ? payload.match_reason
          : "Fetched metadata from Babepedia.";
        applyParsedDraft(parsed, note);
      } else {
        setErr(
          `${typeof payload.error === "string" ? payload.error : "Could not fetch profile."} `
          + (typeof payload.fallback_instructions === "string" ? payload.fallback_instructions : "")
        );
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Local Python scraper bridge is not reachable.");
    } finally {
      setBusy(false);
    }
  }

  async function handleIndexPaste() {
    if (!pasteText.trim()) {
      setErr("Paste profile text first before indexing it.");
      return;
    }
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      await callBridge("/index-document", {
        title: draft.name.trim() || scrapeQuery.trim() || "Indexed Profile",
        text: pasteText,
        sourceUrl: draft.profileUrl || null,
        performerType: draft.performerType,
        format: /<[a-z][\s\S]*>/i.test(pasteText) ? "html" : "text",
      });
      setNotice("Indexed text locally for future TF-IDF search fallback.");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not index document.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSearchIndex() {
    const q = scrapeQuery.trim() || draft.name.trim();
    if (!q) {
      setErr("Enter a performer name or alias to search the local text index.");
      return;
    }
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const payload = await callBridge("/search-index", {
        query: q,
        performerType: draft.performerType,
        topK: 3,
      });
      if (payload.extractedProfile) {
        const parsed = draftFromScraperJson(payload.extractedProfile);
        const score = typeof payload.bestScore === "number" ? payload.bestScore.toFixed(2) : "—";
        applyParsedDraft(parsed, `Loaded metadata from local text search index (similarity score ${score}).`);
      } else {
        setNotice("No matching text found in the local search index yet.");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not query local search index.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.name.trim()) {
      setErr("Performer name is required.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const finalDraft: PerformerDraft = {
        ...draft,
        name: draft.name.trim(),
        tags: normalizeTags(tagsInput),
        missingFields: computeMissingFields(draft),
      };
      if (editingPerformer) {
        await onSaveEdit(editingPerformer.id, finalDraft, editingPerformer);
      } else {
        await onSaveNew(finalDraft);
      }
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save performer.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-head">
          <div>
            <div className="eyebrow">{editingPerformer ? "MANUAL EDIT & PROVENANCE" : "NEW CANONICAL PERFORMER"}</div>
            <h2>{editingPerformer ? editingPerformer.name : "Add performer"}</h2>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X /></button>
        </div>

        <form onSubmit={e => void handleSubmit(e)} className="modal-form">
          <div className="two-col">
            <label>
              Performer name
              <input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} required />
            </label>
            <label>
              Profile type
              <select
                value={draft.performerType}
                onChange={e => setDraft({ ...draft, performerType: e.target.value as PerformerType })}
              >
                <option value="female">Female (full metadata)</option>
                <option value="male">Male (name, ethnicity, size)</option>
                <option value="other">Other</option>
                <option value="unknown">Unknown</option>
              </select>
            </label>
          </div>

          {duplicateMatch?.performer && (
            <div className="error-banner">
              <span>
                Possible duplicate: {duplicateMatch.reason}. Saving via alias-aware upsert will merge into the existing record instead of duplicating it.
              </span>
            </div>
          )}

          <div className="two-col">
            <label>
              Aliases (comma-separated)
              <input value={draft.aliases} onChange={e => setDraft({ ...draft, aliases: e.target.value })} placeholder="Stage alias 1, Stage alias 2" />
            </label>
            <label>
              Public profile URL
              <input type="url" value={draft.profileUrl} onChange={e => setDraft({ ...draft, profileUrl: e.target.value })} placeholder="https://www.babepedia.com/babe/..." />
            </label>
          </div>

          <label>
            Babepedia / local index lookup
            <div className="import-row">
              <input value={scrapeQuery} onChange={e => setScrapeQuery(e.target.value)} placeholder="Performer name or Babepedia HTTPS URL" />
              <button
                type="button"
                className="secondary"
                disabled={!(scrapeQuery.trim() || draft.name.trim())}
                onClick={() => window.open(siteSearchUrl("babepedia.com", scrapeQuery.trim() || draft.name.trim()), "_blank", "noopener,noreferrer")}
              >
                Google ↗
              </button>
            </div>
          </label>

          <details className="rate-details">
            <summary>Optional local Python scraper &amp; search index bridge (127.0.0.1:4175)</summary>
            <div className="two-col">
              <label>Bridge URL<input value={bridgeUrl} onChange={e => setBridgeUrl(e.target.value)} /></label>
              <label>Access token<input type="password" value={bridgeToken} onChange={e => setBridgeToken(e.target.value)} placeholder="From python3 -m backend.scraper.api_server" /></label>
            </div>
            <div className="check-row">
              <button type="button" className="secondary" disabled={busy} onClick={() => void handleLiveScrape()}>Scrape Babepedia / cache</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => void handleSearchIndex()}>Search local text index</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => void handleIndexPaste()}>Index pasted text</button>
            </div>
            <p className="helper">If a site blocks direct fetching, paste copied text below and click Index pasted text so future lookups retrieve from your local TF-IDF index.</p>
          </details>

          <label>
            Paste profile text (parsed locally — no upload)
            <textarea
              value={pasteText}
              onChange={e => setPasteText(e.target.value)}
              placeholder={"Name: ...\nAliases: ...\nHeight: 5'5\" (165 cm)\nWeight: 115 lbs\nMeasurements: 34B-24-36\nCup Size: 34B (Natural)\nHair Color: Brown\nEye Color: Hazel\nNationality: American\nEthnicity: Asian"}
              maxLength={50000}
            />
          </label>
          <button type="button" className="secondary" onClick={handleParsePaste}>Fill fields from pasted text</button>

          <details className="rate-details">
            <summary>Paste JSON output from backend/scraper/cli.py</summary>
            <textarea value={jsonText} onChange={e => setJsonText(e.target.value)} placeholder='{"status":"ok","profile":{...}}' />
            <button type="button" className="secondary" onClick={handleImportJson}>Import scraper JSON</button>
          </details>

          {notice && <p className="helper">{notice}</p>}
          {err && <p className="error-text">{err}</p>}

          <div className="two-col">
            <label>
              Ethnicity
              <input value={draft.ethnicity || ""} onChange={e => setDraft({ ...draft, ethnicity: nullableText(e.target.value) })} />
            </label>
            <label>
              Nationality
              <input value={draft.nationality || ""} onChange={e => setDraft({ ...draft, nationality: nullableText(e.target.value) })} />
            </label>
          </div>

          {isMale ? (
              <div className="two-col">
                <label>
                  Published length (cm)
                  <input
                    type="number"
                    step="0.1"
                    min="5"
                    max="40"
                    value={draft.penisLengthCm ?? ""}
                    onChange={e => {
                      const cm = nullableNumber(e.target.value);
                      setDraft({
                        ...draft,
                        penisLengthCm: cm,
                        penisLengthRaw: cm !== null ? `${(cm / 2.54).toFixed(1)} in (${cm} cm)` : null,
                      });
                    }}
                  />
                </label>
                <label>
                  Published length (in / raw text)
                  <input
                    value={draft.penisLengthRaw || ""}
                    onChange={e => {
                      const raw = nullableText(e.target.value);
                      const inMatch = raw?.match(/(\d+(?:\.\d+)?)\s*(?:in|"|inch)/i);
                      const parsedCm = inMatch ? Math.round(Number(inMatch[1]) * 2.54 * 10) / 10 : draft.penisLengthCm;
                      setDraft({ ...draft, penisLengthRaw: raw, penisLengthCm: parsedCm && parsedCm >= 5 && parsedCm <= 40 ? parsedCm : draft.penisLengthCm });
                    }}
                    placeholder='e.g. 7.5 in'
                  />
                </label>
              </div>
          ) : (
            <>
              <div className="two-col">
                <label>
                  Height (cm)
                  <input type="number" step="0.1" min="100" max="250" value={draft.heightCm ?? ""} onChange={e => setDraft({ ...draft, heightCm: nullableNumber(e.target.value) })} />
                </label>
                <label>
                  Weight (kg)
                  <input type="number" step="0.1" min="25" max="250" value={draft.weightKg ?? ""} onChange={e => setDraft({ ...draft, weightKg: nullableNumber(e.target.value) })} />
                </label>
              </div>
              <div className="two-col">
                <label>
                  Measurements (raw)
                  <input value={draft.measurementsRaw || ""} onChange={e => setDraft({ ...draft, measurementsRaw: nullableText(e.target.value) })} placeholder="34B-24-36" />
                </label>
                <label>
                  Bust / Waist / Hips (cm)
                  <div className="import-row">
                    <input type="number" step="0.1" placeholder="Bust" value={draft.bustCm ?? ""} onChange={e => setDraft({ ...draft, bustCm: nullableNumber(e.target.value) })} />
                    <input type="number" step="0.1" placeholder="Waist" value={draft.waistCm ?? ""} onChange={e => setDraft({ ...draft, waistCm: nullableNumber(e.target.value) })} />
                    <input type="number" step="0.1" placeholder="Hips" value={draft.hipsCm ?? ""} onChange={e => setDraft({ ...draft, hipsCm: nullableNumber(e.target.value) })} />
                  </div>
                </label>
              </div>
              <div className="two-col">
                <label>
                  Cup size (e.g. B, DD)
                  <input value={draft.cupSize || ""} onChange={e => setDraft({ ...draft, cupSize: nullableText(e.target.value) })} />
                </label>
                <label>
                  Breast type
                  <select value={draft.breastType || ""} onChange={e => setDraft({ ...draft, breastType: (e.target.value || null) as "natural" | "enhanced" | null })}>
                    <option value="">Unknown / not published</option>
                    <option value="natural">Natural</option>
                    <option value="enhanced">Enhanced</option>
                  </select>
                </label>
              </div>
              <div className="two-col">
                <label>
                  Size category (non-numeric)
                  <select value={draft.breastSizeCategory || ""} onChange={e => setDraft({ ...draft, breastSizeCategory: nullableText(e.target.value) })}>
                    <option value="">Not published</option>
                    <option value="Petite">Petite</option>
                    <option value="Small">Small</option>
                    <option value="Medium">Medium</option>
                    <option value="Large">Large</option>
                    <option value="Very Large">Very Large</option>
                    <option value="Huge">Huge</option>
                  </select>
                </label>
                <label>
                  Hair colour
                  <input value={draft.hairColor || ""} onChange={e => setDraft({ ...draft, hairColor: nullableText(e.target.value) })} />
                </label>
              </div>
              <div className="two-col">
                <label>
                  Eye colour
                  <input value={draft.eyeColor || ""} onChange={e => setDraft({ ...draft, eyeColor: nullableText(e.target.value) })} />
                </label>
                <label>
                  Band (e.g. 32, 34)
                  <input type="number" min="24" max="54" value={draft.cupBand ?? ""} onChange={e => setDraft({ ...draft, cupBand: nullableNumber(e.target.value) })} />
                </label>
              </div>
            </>
          )}

          <label>
            Tags (comma-separated)
            <input value={tagsInput} onChange={e => setTagsInput(e.target.value)} placeholder="petite, brunette, ..." />
          </label>
          <label>
            Notes
            <textarea value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })} />
          </label>

          {editingPerformer && !isMale && (
            <details className="rate-details">
              <summary>Private images (SFW: Full body · Nude: Full body + Face, Tits, Ass, Pussy, Asshole)</summary>
              <div className="check-row" style={{ marginTop: 8 }}>
                <label>
                  Visibility:
                  <select value={imageRating} onChange={e => {
                    const next = e.target.value as ImageRating;
                    setImageRating(next);
                    if (next === "sfw") setPasteSlot("full_body");
                  }}>
                    <option value="sfw">SFW (Full body)</option>
                    <option value="nude">Nude (Full body + body parts)</option>
                  </select>
                </label>
                {imageRating === "nude" && (
                  <label>
                    Paste target:
                    <select value={pasteSlot} onChange={e => setPasteSlot(e.target.value as PerformerImageSlot)}>
                      {PERFORMER_IMAGE_SLOTS.map(s => (
                        <option key={s} value={s}>{s.replace(/_/g, " ")}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div
                tabIndex={0}
                onPaste={e => {
                  const imgItem = Array.from(e.clipboardData.items).find(item => item.type.startsWith("image/"));
                  const file = imgItem?.getAsFile();
                  if (!file) return;
                  e.preventDefault();
                  const targetSlot: PerformerImageSlot = imageRating === "sfw" ? "full_body" : pasteSlot;
                  const existingImg = screenshots.find(
                    im => im.performerId === editingPerformer.id && im.imageSlot === targetSlot && (im.imageRating || "sfw") === imageRating
                  );
                  void (async () => {
                    setBusy(true);
                    setErr("");
                    try {
                      if (existingImg) await deleteScreenshot(existingImg);
                      await uploadScreenshot(file, "", {
                        performerId: editingPerformer.id,
                        imageRating,
                        imageSlot: targetSlot,
                      });
                      if (onMediaChange) await onMediaChange();
                      setNotice(`Pasted ${imageRating.toUpperCase()} ${targetSlot.replace(/_/g, " ")} image.`);
                    } catch (error) {
                      setErr(error instanceof Error ? error.message : "Paste upload failed.");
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
                Click here and press <strong>Cmd+V / Ctrl+V</strong> to paste a copied image into{" "}
                <strong>{imageRating === "sfw" ? "SFW Full body" : `Nude ${pasteSlot.replace(/_/g, " ")}`}</strong>.
              </div>
              <div className="entity-grid" style={{ marginTop: 8 }}>
                {(imageRating === "sfw" ? (["full_body"] as const) : PERFORMER_IMAGE_SLOTS).map((slot: PerformerImageSlot) => {
                  const existingImg = screenshots.find(
                    im => im.performerId === editingPerformer.id && im.imageSlot === slot && (im.imageRating || "sfw") === imageRating
                  );
                  const slotLabel = slot.replace(/_/g, " ");
                  return (
                    <div className="slot-upload-card" key={`${imageRating}-${slot}`}>
                      <div className="slot-preview-box">
                        {existingImg
                          ? <PrivateImage screenshot={existingImg} alt={slotLabel} fit="contain" />
                          : <span className="helper" style={{ margin: 0 }}>Empty</span>}
                      </div>
                      <div className="slot-upload-meta">
                        <strong style={{ textTransform: "capitalize" }}>{slotLabel}</strong>
                        <small>{existingImg ? `${(existingImg.imageRating || "sfw").toUpperCase()}${existingImg.starRating ? ` · ★${existingImg.starRating}` : ""}` : "No image"}</small>
                      </div>
                      <div className="check-row">
                        <label className="secondary" style={{ cursor: "pointer", padding: "5px 9px", borderRadius: 7 }}>
                          {existingImg ? "Replace" : "Upload"}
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
                                setErr("");
                                try {
                                  if (existingImg) {
                                    invalidatePrivateImageCache(`${existingImg.id}:${existingImg.storagePath || ""}`);
                                    await deleteScreenshot(existingImg);
                                  }
                                  await uploadScreenshot(file, "", {
                                    performerId: editingPerformer.id,
                                    imageRating,
                                    imageSlot: slot,
                                  });
                                  if (onMediaChange) await onMediaChange();
                                  setNotice(`Uploaded ${imageRating.toUpperCase()} ${slotLabel} image.`);
                                } catch (error) {
                                  setErr(error instanceof Error ? error.message : "Upload failed.");
                                } finally {
                                  setBusy(false);
                                }
                              })();
                            }}
                          />
                        </label>
                        {existingImg && (
                          <button
                            type="button"
                            className="text-button danger-text"
                            onClick={() => {
                              void (async () => {
                                setBusy(true);
                                try {
                                  invalidatePrivateImageCache(`${existingImg.id}:${existingImg.storagePath || ""}`);
                                  await deleteScreenshot(existingImg);
                                  if (onMediaChange) await onMediaChange();
                                } finally {
                                  setBusy(false);
                                }
                              })();
                            }}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </details>
          )}

          <p className="helper">
            Missing fields ({missingFields.length}): {missingFields.length ? missingFields.join(", ") : "none"}.
            Source: {draft.sourceName} · Scrape status: {draft.scrapeStatus}.
            Manual edits are locked in <code>manualOverrides</code> so future scrapes do not overwrite them.
          </p>

          <div className="modal-actions">
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : editingPerformer ? "Save corrections" : duplicateMatch?.performer ? "Merge into existing" : "Save performer"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
