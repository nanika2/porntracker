import { useEffect, useMemo, useState } from "react";
import {
  Camera, Check, Clapperboard, ExternalLink, Film, Link2, Plus, Sparkles, UserPlus, Users, X
} from "lucide-react";
import { requireSupabase } from "./supabase";
import {
  createItem,
  createSceneWithImportedMetadata,
  createStudioIfMissing,
  uploadScreenshot,
  upsertPerformerByAlias,
} from "./services";
import {
  blankPerformerDraft,
  normalizeAliasKeys,
  normalizeAliases,
  normalizeMatchKey,
} from "./performerUtils";
import PrivateImage from "./PrivateImage";
import {
  SCENE_CONTENT_CATEGORIES,
  type ImageRating,
  type ImportedPerformer,
  type ImportedSceneMetadata,
  type Performer,
  type PerformerType,
  type Scene,
  type Screenshot,
  type Studio,
} from "./types";

type AddSceneTabProps = {
  scenes: Scene[];
  performers: Performer[];
  studios: Studio[];
  screenshots: Screenshot[];
  onRefresh: () => Promise<void>;
  onCreatedScene: (sceneId: string) => void;
  onOpenPerformers: (filterType?: "all" | "female" | "male") => void;
  onOpenImages: (sceneId: string) => void;
};

type PendingPerformer = {
  name: string;
  aliases: string;
  profileUrl: string;
  performerType: PerformerType;
};

const KNOWN_STUDIO_HOSTS: Record<string, string> = {
  "deeper.com": "Deeper",
  "vixen.com": "Vixen",
  "blacked.com": "Blacked",
  "blackedraw.com": "Blacked Raw",
  "tushy.com": "Tushy",
  "tushyraw.com": "Tushy Raw",
  "slayed.com": "Slayed",
  "milfy.com": "Milfy",
  "wifey.com": "Wifey",
  "brazzers.com": "Brazzers",
  "naughtyamerica.com": "Naughty America",
  "realitykings.com": "Reality Kings",
  "bangbros.com": "BangBros",
  "teamskeet.com": "TeamSkeet",
  "girlsway.com": "Girlsway",
  "julesjordan.com": "Jules Jordan",
  "adulttime.com": "Adult Time",
  "mofos.com": "Mofos",
  "evilangel.com": "Evil Angel",
};

function siteSearchUrl(domain: string, query: string) {
  return `https://www.google.com/search?q=${encodeURIComponent(`site:${domain} ${query.trim()}`)}`;
}

function inferFromUrl(rawUrl: string): { title: string; studioName: string; origin: string } {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const studioName = KNOWN_STUDIO_HOSTS[host] || "";
    const parts = u.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] || "";
    const title = last
      .replace(/\.(html?|php|aspx)$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, c => c.toUpperCase())
      .trim();
    return {
      title: title.length >= 2 && !/^\d+$/.test(title) ? title : "",
      studioName,
      origin: u.origin,
    };
  } catch {
    return { title: "", studioName: "", origin: "" };
  }
}

function cleanLines(value: string): string[] {
  return value
    .slice(0, 50000)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function findLabeled(lines: string[], labels: string): string {
  const pattern = new RegExp(`^(?:${labels})\\s*[:\\-–—]\\s*(.+)$`, "i");
  const alts = labels.split("|").map(l => l.toLowerCase());
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(pattern);
    if (m?.[1]) return m[1].trim();
    if (alts.includes(lines[i].replace(/[:：]$/, "").toLowerCase())) {
      return lines[i + 1] || "";
    }
  }
  return "";
}

function parseDateSmart(value: string): string {
  const iso = value.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
  if (iso) {
    const d = new Date(`${iso}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : "";
  }
  const textual = value.match(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/i)?.[0];
  if (textual) {
    const t = Date.parse(textual);
    if (!Number.isNaN(t)) return new Date(t).toISOString().slice(0, 10);
  }
  const dmy = value.match(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/);
  if (dmy) {
    const isoCandidate = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
    const d = new Date(`${isoCandidate}T00:00:00.000Z`);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === isoCandidate) return isoCandidate;
  }
  return "";
}

function parseDurationInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return n > 0 && n <= 86400 ? n : null;
  }
  const clock = trimmed.match(/(?:^|\D)(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\D|$)/);
  if (clock) {
    const s = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    return s > 0 && s <= 86400 ? s : null;
  }
  const h = Number(trimmed.match(/(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?/i)?.[1] || 0);
  const m = Number(trimmed.match(/(\d+(?:\.\d+)?)\s*m(?:in(?:utes?|s)?)?/i)?.[1] || 0);
  const s = Number(trimmed.match(/(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?|s)?)?/i)?.[1] || 0);
  const total = Math.round(h * 3600 + m * 60 + s);
  return total > 0 && total <= 86400 ? total : null;
}

function formatDurationClock(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function extractUrl(text: string): string {
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const candidate = m[0].replace(/[),.;]+$/, "");
    try {
      const u = new URL(candidate);
      if (["https:", "http:"].includes(u.protocol) && !u.username && !u.password) return u.href;
    } catch {
      continue;
    }
  }
  return "";
}

function splitCastNames(raw: string): string[] {
  return raw
    .split(/(?:[,;|]|\s+(?:&|and|feat\.?|ft\.?|with)\s+)/i)
    .map(n => n.replace(/^(?:starring|featuring|cast|models|performers)\s*[:\-–]?\s*/i, "").trim())
    .filter(n => n.length >= 2 && n.length <= 80);
}

export default function AddSceneTab({
  scenes,
  performers,
  studios,
  screenshots,
  onRefresh,
  onCreatedScene,
  onOpenPerformers,
  onOpenImages,
}: AddSceneTabProps) {
  const [sourceUrl, setSourceUrl] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [showPasteBox, setShowPasteBox] = useState(false);

  const [title, setTitle] = useState("");
  const [studioId, setStudioId] = useState("");
  const [studioWebsiteHint, setStudioWebsiteHint] = useState("");
  const [pendingStudioName, setPendingStudioName] = useState("");
  const [director, setDirector] = useState("");
  const [releaseDate, setReleaseDate] = useState("");
  const [durationInput, setDurationInput] = useState("");
  const [selectedPerformerIds, setSelectedPerformerIds] = useState<string[]>([]);
  const [pendingPerformers, setPendingPerformers] = useState<PendingPerformer[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [notes, setNotes] = useState("");

  // Quick inline creation states
  const [newStudioName, setNewStudioName] = useState("");
  const [newPerfName, setNewPerfName] = useState("");
  const [newPerfType, setNewPerfType] = useState<PerformerType>("female");
  const [perfFilter, setPerfFilter] = useState("");

  // Optional cover image (max 1)
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState("");
  const [coverRating, setCoverRating] = useState<ImageRating>("sfw");

  // Optional immediate viewing log
  const [logNow, setLogNow] = useState(false);
  const [logMasturbated, setLogMasturbated] = useState(false);
  const [logEjaculated, setLogEjaculated] = useState(false);
  const [logSatisfaction, setLogSatisfaction] = useState("8");
  const [logIntentionality, setLogIntentionality] = useState("7");

  const [fetching, setFetching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [savedScene, setSavedScene] = useState<{ id: string; title: string } | null>(null);

  useEffect(() => {
    return () => {
      if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    };
  }, [coverPreviewUrl]);

  const femalePerformers = useMemo(
    () => performers.filter(p => (p.performerType || "unknown") === "female"),
    [performers]
  );
  const malePerformers = useMemo(
    () => performers.filter(p => p.performerType === "male"),
    [performers]
  );
  const otherPerformers = useMemo(
    () => performers.filter(p => !["female", "male"].includes(p.performerType || "unknown")),
    [performers]
  );

  const normalizedFilter = perfFilter.trim().toLowerCase();
  const matchesFilter = (p: Performer) =>
    !normalizedFilter
    || p.name.toLowerCase().includes(normalizedFilter)
    || (p.aliases || "").toLowerCase().includes(normalizedFilter);

  const selectedStudio = studios.find(s => s.id === studioId) || null;
  const activeStudioLabel = selectedStudio?.name || pendingStudioName || "Independent";

  const duplicateScene = useMemo(() => {
    const key = normalizeMatchKey(title);
    if (!key) return null;
    return scenes.find(s => normalizeMatchKey(s.title) === key) || null;
  }, [title, scenes]);

  const parsedDurationSeconds = parseDurationInput(durationInput);

  function matchExistingPerformer(name: string, aliases = ""): Performer | undefined {
    const key = normalizeMatchKey(name);
    const aliasKeys = normalizeAliasKeys(aliases, name);
    const searchKeys = new Set([key, ...aliasKeys].filter(Boolean));
    return performers.find(ex => {
      const exKey = ex.canonicalNameKey || normalizeMatchKey(ex.name);
      const exAliasKeys = ex.aliasKeys || normalizeAliasKeys(ex.aliases, ex.name);
      if (searchKeys.has(exKey)) return true;
      return exAliasKeys.some(ak => searchKeys.has(ak));
    });
  }

  function applyDetectedPerformers(list: ImportedPerformer[]) {
    const matchedIds: string[] = [];
    const nextPending: PendingPerformer[] = [];
    const seenPending = new Set<string>();

    for (const person of list) {
      const cleanName = person.name.trim();
      if (!cleanName) continue;
      const existing = matchExistingPerformer(cleanName, person.aliases);
      if (existing) {
        matchedIds.push(existing.id);
      } else {
        const key = normalizeMatchKey(cleanName);
        if (key && !seenPending.has(key)) {
          seenPending.add(key);
          nextPending.push({
            name: cleanName,
            aliases: person.aliases || "",
            profileUrl: person.profileUrl || "",
            performerType: person.performerType && person.performerType !== "unknown" ? person.performerType : "unknown",
          });
        }
      }
    }

    if (matchedIds.length) {
      setSelectedPerformerIds(prev => [...new Set([...prev, ...matchedIds])]);
    }
    if (nextPending.length) {
      setPendingPerformers(prev => {
        const existingKeys = new Set(prev.map(p => normalizeMatchKey(p.name)));
        return [...prev, ...nextPending.filter(p => !existingKeys.has(normalizeMatchKey(p.name)))];
      });
    }
  }

  function applyStudioName(name: string, website = "") {
    const trimmed = name.trim();
    if (!trimmed) return;
    const matched = studios.find(s => s.name.trim().toLowerCase() === trimmed.toLowerCase());
    if (matched) {
      setStudioId(matched.id);
      setPendingStudioName("");
    } else {
      setStudioId("");
      setPendingStudioName(trimmed);
      if (website) setStudioWebsiteHint(website);
    }
  }

  function attachCoverFile(file: File | null) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setError("Choose or paste a JPG, PNG, or WebP image.");
      return;
    }
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    setCoverFile(file);
    setCoverPreviewUrl(URL.createObjectURL(file));
    setError("");
  }

  function addTagsFromString(raw: string) {
    const incoming = raw.split(/[,;|\n]+/).map(t => t.trim()).filter(Boolean);
    if (!incoming.length) return;
    setTags(prev => {
      const seen = new Set(prev.map(t => t.toLowerCase()));
      const merged = [...prev];
      for (const t of incoming) {
        if (!seen.has(t.toLowerCase())) {
          seen.add(t.toLowerCase());
          merged.push(t.slice(0, 60));
        }
      }
      return merged.slice(0, 40);
    });
  }

  async function handleFetchUrl() {
    const trimmed = sourceUrl.trim();
    if (!trimmed) {
      setError("Paste a public scene URL first.");
      return;
    }
    setFetching(true);
    setError("");
    setNotice("");

    const hint = inferFromUrl(trimmed);
    if (hint.studioName && !studioId && !pendingStudioName) {
      applyStudioName(hint.studioName, hint.origin);
    }
    if (hint.title && !title.trim()) {
      setTitle(hint.title);
    }

    try {
      const { data: sessionData, error: sessionErr } = await requireSupabase().auth.getSession();
      if (sessionErr) throw sessionErr;
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Sign in before fetching scene metadata.");

      const response = await fetch("/api/scene-metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ url: trimmed }),
      });
      const rawText = await response.text();
      let payload: (ImportedSceneMetadata & { error?: string }) | null = null;
      try {
        payload = JSON.parse(rawText) as ImportedSceneMetadata & { error?: string };
      } catch {
        payload = null;
      }

      if (!response.ok || !payload) {
        const reason = payload?.error || `Server returned HTTP ${response.status}.`;
        setNotice(
          hint.title
            ? `URL pre-filled (${hint.studioName ? `${hint.studioName} — ` : ""}"${hint.title}"). Remote fetch stopped: ${reason} Paste the scene text below to fill cast, director & date.`
            : ""
        );
        setShowPasteBox(true);
        setError(hint.title ? "" : `${reason} Try pasting the page text below instead.`);
        return;
      }

      if (payload.title) setTitle(payload.title);
      if (payload.releaseDate) setReleaseDate(payload.releaseDate);
      if (payload.durationSeconds) setDurationInput(formatDurationClock(payload.durationSeconds));
      if (payload.director) setDirector(payload.director);
      if (payload.studio?.name) applyStudioName(payload.studio.name, payload.studio.website);
      if (payload.performers?.length) applyDetectedPerformers(payload.performers);
      if (payload.tags?.length) addTagsFromString(payload.tags.join(", "));
      setNotice("Fetched metadata from URL! Review cast types (Female / Male), then hit Save Scene.");
    } catch (err) {
      setShowPasteBox(true);
      setError(`${err instanceof Error ? err.message : "Could not fetch URL."} Use the Paste text box below — we already pre-filled any safe URL slug hints.`);
    } finally {
      setFetching(false);
    }
  }

  function handleParsePaste() {
    const lines = cleanLines(pasteText);
    if (!lines.length) {
      setError("Paste scene text (formatted or raw copy from Deeper / NaughtyBlog / Data18) first.");
      return;
    }
    const full = lines.join("\n");
    const lowered = full.toLowerCase();

    const detectedUrl = extractUrl(full);
    if (detectedUrl && !sourceUrl.trim()) setSourceUrl(detectedUrl);
    const urlHint = detectedUrl ? inferFromUrl(detectedUrl) : null;

    const labeledTitle = findLabeled(lines, "title|scene title|scene|name");
    const candidateTitle = labeledTitle || urlHint?.title || lines[0].slice(0, 180);
    if (candidateTitle && (!title.trim() || labeledTitle)) setTitle(candidateTitle);

    const labeledStudio = findLabeled(lines, "studio|site|producer|label");
    const matchedStudio = studios.find(st => lowered.includes(st.name.toLowerCase()));
    const knownHostStudio = Object.values(KNOWN_STUDIO_HOSTS).find(st => lowered.includes(st.toLowerCase()));
    const resolvedStudio = labeledStudio || matchedStudio?.name || urlHint?.studioName || knownHostStudio || "";
    if (resolvedStudio) applyStudioName(resolvedStudio, urlHint?.origin || "");

    const labeledDirector = findLabeled(lines, "director|directed by|dir\\.?");
    if (labeledDirector) setDirector(labeledDirector.slice(0, 180));

    const labeledCast = findLabeled(lines, "performers|performer|starring|models|actors|cast|featuring");
    const parsedCast: ImportedPerformer[] = splitCastNames(labeledCast).map(name => ({
      name,
      aliases: "",
      profileUrl: "",
      performerType: "unknown",
    }));
    // Also auto-match any existing saved performers (by name or alias!) anywhere in the text
    for (const p of performers) {
      const names = [p.name, ...(p.aliases ? p.aliases.split(",") : [])].map(n => n.trim().toLowerCase()).filter(n => n.length >= 3);
      if (names.some(n => lowered.includes(n))) {
        parsedCast.push({ name: p.name, aliases: p.aliases, profileUrl: p.profileUrl, performerType: p.performerType });
      }
    }
    if (parsedCast.length) applyDetectedPerformers(parsedCast);

    const labeledDate = findLabeled(lines, "release date|released|date published|published|date");
    const date = parseDateSmart(labeledDate || full);
    if (date) setReleaseDate(date);

    const labeledDur = findLabeled(lines, "duration|runtime|run time|length");
    const dur = parseDurationInput(labeledDur || full);
    if (dur) setDurationInput(formatDurationClock(dur));

    const labeledTags = findLabeled(lines, "tags|genres|genre|keywords");
    if (labeledTags) addTagsFromString(labeledTags);

    const inferredCats = SCENE_CONTENT_CATEGORIES.filter(cat => {
      const phrase = cat.replace(/-/g, " ");
      if (lowered.includes(phrase)) return true;
      if (cat === "double-penetration" && /\b(?:dp|double[\s-]penetration)\b/i.test(full)) return true;
      if (cat === "oral" && /\b(?:blowjob|bj|oral)\b/i.test(full)) return true;
      if (cat === "group-scene" && /\b(?:orgy|foursome|group)\b/i.test(full)) return true;
      return false;
    });
    if (inferredCats.length) setCategories(prev => [...new Set([...prev, ...inferredCats])]);

    setError("");
    setNotice("Extracted details from pasted text! Set Female/Male on any new detected performers below before saving.");
  }

  async function handleQuickAddStudio() {
    const name = newStudioName.trim();
    if (!name) return;
    setSaving(true);
    setError("");
    try {
      const created = await createStudioIfMissing(name, studioWebsiteHint);
      await onRefresh();
      setStudioId(created.id);
      setPendingStudioName("");
      setNewStudioName("");
      setNotice(`Studio "${created.name}" ready & selected.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add studio.");
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickAddPerformer() {
    const name = newPerfName.trim();
    if (!name) return;
    setSaving(true);
    setError("");
    try {
      const existing = matchExistingPerformer(name);
      if (existing) {
        setSelectedPerformerIds(prev => [...new Set([...prev, existing.id])]);
        setNotice(`Matched existing performer "${existing.name}" (no duplicate created).`);
      } else {
        const draft = blankPerformerDraft(newPerfType);
        draft.name = name;
        draft.aliases = normalizeAliases("", name);
        const created = await upsertPerformerByAlias(draft);
        await onRefresh();
        setSelectedPerformerIds(prev => [...new Set([...prev, created.id])]);
        setNotice(`Added ${newPerfType} performer "${created.name}" and linked to scene.`);
      }
      setNewPerfName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add performer.");
    } finally {
      setSaving(false);
    }
  }

  function resetForm() {
    setSourceUrl("");
    setPasteText("");
    setTitle("");
    setStudioId("");
    setStudioWebsiteHint("");
    setPendingStudioName("");
    setDirector("");
    setReleaseDate("");
    setDurationInput("");
    setSelectedPerformerIds([]);
    setPendingPerformers([]);
    setCategories([]);
    setTags([]);
    setTagDraft("");
    setNotes("");
    if (coverPreviewUrl) URL.revokeObjectURL(coverPreviewUrl);
    setCoverFile(null);
    setCoverPreviewUrl("");
    setLogNow(false);
    setLogMasturbated(false);
    setLogEjaculated(false);
    setNotice("");
    setError("");
  }

  async function handleSaveScene(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setError("Scene title is required.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const finalTags = tagDraft.trim()
        ? [...new Set([...tags, ...tagDraft.split(/[,;]+/).map(t => t.trim()).filter(Boolean)])]
        : tags;

      const metadata: ImportedSceneMetadata | null =
        pendingStudioName || pendingPerformers.length
          ? {
            title: title.trim(),
            releaseDate,
            durationSeconds: parsedDurationSeconds,
            director: director.trim(),
            studio: pendingStudioName ? { name: pendingStudioName, website: studioWebsiteHint } : null,
            performers: pendingPerformers.map(p => ({
              name: p.name,
              aliases: p.aliases,
              profileUrl: p.profileUrl,
              performerType: p.performerType,
            })),
            tags: finalTags,
          }
          : null;

      const created = await createSceneWithImportedMetadata(
        {
          title: title.trim(),
          sourceUrl: sourceUrl.trim(),
          releaseDate,
          durationSeconds: parsedDurationSeconds,
          studioId,
          director: director.trim(),
          performerIds: selectedPerformerIds,
          contentCategories: categories,
          genreTags: finalTags.join(", "),
          notes: notes.trim(),
        },
        metadata
      );

      if (coverFile) {
        await uploadScreenshot(coverFile, created.id, { imageRating: coverRating });
      }

      if (logNow) {
        await createItem("sessions", {
          sceneId: created.id,
          viewedAt: new Date().toISOString(),
          durationMinutes: parsedDurationSeconds ? Math.max(1, Math.round(parsedDurationSeconds / 60)) : null,
          masturbated: logMasturbated,
          ejaculated: logEjaculated,
          satisfaction: logSatisfaction ? Number(logSatisfaction) : null,
          intentionality: logIntentionality ? Number(logIntentionality) : null,
          notes: "",
        });
      }

      await onRefresh();
      setSavedScene({ id: created.id, title: title.trim() });
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save scene.");
    } finally {
      setSaving(false);
    }
  }

  const togglePerformer = (id: string) => {
    setSelectedPerformerIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const selectedPerformersList = useMemo(
    () => selectedPerformerIds.map(id => performers.find(p => p.id === id)).filter((p): p is Performer => Boolean(p)),
    [selectedPerformerIds, performers]
  );

  const searchQuery = [activeStudioLabel !== "Independent" ? activeStudioLabel : "", title].filter(Boolean).join(" ").trim();

  const renderPerformerChips = (list: Performer[], emptyLabel: string) => {
    const filtered = list.filter(matchesFilter);
    if (!filtered.length) return <span className="helper">{emptyLabel}</span>;
    return (
      <div className="chip-grid">
        {filtered.map(p => {
          const isSelected = selectedPerformerIds.includes(p.id);
          const thumb = p.performerType !== "male"
            ? screenshots.find(im => im.performerId === p.id && im.imageSlot === "full_body" && (im.imageRating || "sfw") === "sfw")
            : undefined;
          return (
            <button
              key={p.id}
              type="button"
              className={`cast-chip ${isSelected ? "selected" : ""} ${p.performerType === "male" ? "male" : ""}`}
              onClick={() => togglePerformer(p.id)}
            >
              {thumb && (
                <span className="cast-chip-avatar">
                  <PrivateImage screenshot={thumb} alt={p.name} fit="cover" />
                </span>
              )}
              <span>{p.name}</span>
              {isSelected ? <Check size={12} /> : <Plus size={12} />}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <section className="add-scene-page">
      <div className="section-head">
        <div>
          <h2>Add new scene</h2>
          <p>Paste a link or raw page copy, organize female &amp; male cast cleanly, attach a cover, and optionally log your watch in one flow.</p>
        </div>
        <div className="check-row">
          <button type="button" className="secondary" onClick={resetForm}>Clear form</button>
          <button type="button" className="secondary" onClick={() => onOpenPerformers("all")}>
            <Users size={14} /> Manage performers
          </button>
        </div>
      </div>

      {savedScene && (
        <div className="saved-banner">
          <div>
            <strong>Saved “{savedScene.title}” to your library.</strong>
            <span className="helper">Everything is linked across Scenes, Performers, Studios, Images, and Analytics.</span>
          </div>
          <div className="check-row">
            <button type="button" className="primary" onClick={() => onCreatedScene(savedScene.id)}>View in Scenes</button>
            <button type="button" className="secondary" onClick={() => onOpenImages(savedScene.id)}>Open Images</button>
            <button type="button" className="secondary" onClick={() => onOpenPerformers("female")}>Enrich Performers</button>
            <button type="button" className="icon-btn" onClick={() => setSavedScene(null)} aria-label="Dismiss"><X size={15} /></button>
          </div>
        </div>
      )}

      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError("")}><X size={15} /></button></div>}
      {notice && <div className="info-banner"><Sparkles size={15} /><span>{notice}</span><button onClick={() => setNotice("")}><X size={14} /></button></div>}

      <form onSubmit={e => void handleSaveScene(e)} className="add-scene-layout">
        <div className="add-scene-main">
          {/* STEP 1: Smart Import */}
          <div className="surface studio-card">
            <div className="step-head">
              <span className="step-num">01</span>
              <div>
                <h3>Source link &amp; smart import</h3>
                <p className="helper">Works with Deeper, Vixen, Blacked, Tushy, NaughtyBlog, Data18, or any public HTTPS scene page.</p>
              </div>
            </div>

            <div className="import-row" style={{ marginTop: 12 }}>
              <input
                type="url"
                value={sourceUrl}
                onChange={e => setSourceUrl(e.target.value)}
                onPaste={e => {
                  const pasted = e.clipboardData.getData("text").trim();
                  if (/^https?:\/\//i.test(pasted)) {
                    const hint = inferFromUrl(pasted);
                    if (hint.studioName && !studioId && !pendingStudioName) applyStudioName(hint.studioName, hint.origin);
                    if (hint.title && !title.trim()) setTitle(hint.title);
                  }
                }}
                placeholder="https://www.deeper.com/videos/happily-ever-after"
              />
              <button type="button" className="primary" disabled={!sourceUrl.trim() || fetching} onClick={() => void handleFetchUrl()}>
                <Link2 size={14} /> {fetching ? "Fetching…" : "Fetch details"}
              </button>
            </div>

            <div className="quick-search-row">
              <span className="helper" style={{ margin: 0 }}>Quick search:</span>
              <button type="button" className="link-pill" disabled={!searchQuery} onClick={() => window.open(siteSearchUrl("deeper.com", searchQuery), "_blank", "noopener,noreferrer")}>
                Deeper <ExternalLink size={11} />
              </button>
              <button type="button" className="link-pill" disabled={!searchQuery} onClick={() => window.open(siteSearchUrl("naughtyblog.st", searchQuery), "_blank", "noopener,noreferrer")}>
                NaughtyBlog <ExternalLink size={11} />
              </button>
              <button type="button" className="link-pill" disabled={!searchQuery} onClick={() => window.open(siteSearchUrl("data18.com", searchQuery), "_blank", "noopener,noreferrer")}>
                Data18 <ExternalLink size={11} />
              </button>
              <button type="button" className="link-pill" disabled={!searchQuery} onClick={() => window.open(`https://www.google.com/search?q=${encodeURIComponent(searchQuery)}`, "_blank", "noopener,noreferrer")}>
                Google <ExternalLink size={11} />
              </button>
              <button type="button" className="link-pill accent" onClick={() => setShowPasteBox(prev => !prev)}>
                {showPasteBox ? "Hide paste box" : "Paste raw page text"}
              </button>
            </div>

            {showPasteBox && (
              <div className="paste-panel">
                <textarea
                  value={pasteText}
                  onChange={e => setPasteText(e.target.value)}
                  placeholder="Paste anything copied from Deeper, NaughtyBlog, or Data18 — labels are optional! We'll auto-detect title, studio, director, cast, aliases, date, duration, tags, and categories."
                  rows={5}
                />
                <div className="modal-actions">
                  <button type="button" className="secondary" onClick={handleParsePaste}>
                    <Sparkles size={14} /> Extract metadata from text
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* STEP 2: Scene Core Details */}
          <div className="surface studio-card">
            <div className="step-head">
              <span className="step-num">02</span>
              <div>
                <h3>Scene details</h3>
                <p className="helper">Clean, searchable metadata linked to your Studio, Director, and Analytics.</p>
              </div>
            </div>

            <div className="field-stack">
              <label>
                Scene title *
                <input
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  placeholder="Happily Ever After"
                  required
                />
              </label>

              {duplicateScene && (
                <div className="error-banner" style={{ margin: 0 }}>
                  <span>A scene titled “{duplicateScene.title}” already exists in your library.</span>
                </div>
              )}

              <div className="two-col">
                <label>
                  Studio
                  <select value={studioId} onChange={e => { setStudioId(e.target.value); if (e.target.value) setPendingStudioName(""); }}>
                    <option value="">{pendingStudioName ? `Auto-create: ${pendingStudioName}` : "Independent / None"}</option>
                    {studios.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <label>
                  Director
                  <input value={director} onChange={e => setDirector(e.target.value)} placeholder="e.g. Kayden Kross" />
                </label>
              </div>

              <div className="import-row">
                <input
                  value={newStudioName}
                  onChange={e => setNewStudioName(e.target.value)}
                  placeholder="Or create a new studio (e.g. Deeper)…"
                />
                <button type="button" className="secondary" disabled={!newStudioName.trim() || saving} onClick={() => void handleQuickAddStudio()}>
                  <Clapperboard size={13} /> Add studio
                </button>
              </div>

              <div className="two-col">
                <label>
                  Release date
                  <input type="date" value={releaseDate} onChange={e => setReleaseDate(e.target.value)} />
                </label>
                <label>
                  Duration (MM:SS or seconds)
                  <input
                    value={durationInput}
                    onChange={e => setDurationInput(e.target.value)}
                    placeholder="e.g. 42:15 or 2535"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* STEP 3: Cast — Female & Male Performers cleanly separated */}
          <div className="surface studio-card">
            <div className="step-head">
              <span className="step-num">03</span>
              <div>
                <h3>Cast &amp; performers ({selectedPerformerIds.length + pendingPerformers.length} linked)</h3>
                <p className="helper">Sort female &amp; male performers accurately so body analytics and image galleries stay clean.</p>
              </div>
            </div>

            <div className="field-stack">
              <div className="inline-add-bar">
                <input
                  value={newPerfName}
                  onChange={e => setNewPerfName(e.target.value)}
                  placeholder="Quick-create performer (e.g. Lulu Chu or male co-star)…"
                />
                <select value={newPerfType} onChange={e => setNewPerfType(e.target.value as PerformerType)}>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                  <option value="other">Other</option>
                </select>
                <button type="button" className="secondary" disabled={!newPerfName.trim() || saving} onClick={() => void handleQuickAddPerformer()}>
                  <UserPlus size={13} /> Add
                </button>
              </div>

              {pendingPerformers.length > 0 && (
                <div className="pending-cast-box">
                  <span className="eyebrow">Auto-detected (will be created on save)</span>
                  <div className="pending-cast-list">
                    {pendingPerformers.map((p, idx) => (
                      <div className="pending-cast-item" key={p.name}>
                        <strong>{p.name}</strong>
                        <select
                          value={p.performerType}
                          onChange={e => {
                            const nextType = e.target.value as PerformerType;
                            setPendingPerformers(prev => prev.map((item, i) => (i === idx ? { ...item, performerType: nextType } : item)));
                          }}
                        >
                          <option value="female">Female</option>
                          <option value="male">Male</option>
                          <option value="other">Other</option>
                          <option value="unknown">Unsorted</option>
                        </select>
                        <button type="button" className="icon-btn danger-icon" onClick={() => setPendingPerformers(prev => prev.filter((_, i) => i !== idx))}>
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {performers.length > 6 && (
                <input
                  value={perfFilter}
                  onChange={e => setPerfFilter(e.target.value)}
                  placeholder="Filter saved performers by name or alias…"
                />
              )}

              <div className="cast-group">
                <div className="cast-group-label"><span className="gender-dot female" /> Female performers ({femalePerformers.length})</div>
                {renderPerformerChips(femalePerformers, "No saved female performers yet — add one above.")}
              </div>

              <div className="cast-group">
                <div className="cast-group-label"><span className="gender-dot male" /> Male co-stars ({malePerformers.length})</div>
                {renderPerformerChips(malePerformers, "No saved male performers yet — choose Male above to keep stats clean.")}
              </div>

              {otherPerformers.length > 0 && (
                <div className="cast-group">
                  <div className="cast-group-label"><span className="gender-dot other" /> Unsorted / Other ({otherPerformers.length})</div>
                  {renderPerformerChips(otherPerformers, "")}
                </div>
              )}
            </div>
          </div>

          {/* STEP 4: Categories, Tags & Notes */}
          <div className="surface studio-card">
            <div className="step-head">
              <span className="step-num">04</span>
              <div>
                <h3>Categories, tags &amp; notes</h3>
                <p className="helper">Controlled scene categories plus freeform tags for filtering Images &amp; Analytics.</p>
              </div>
            </div>

            <div className="field-stack">
              <div className="chip-grid">
                {SCENE_CONTENT_CATEGORIES.map(cat => {
                  const active = categories.includes(cat);
                  return (
                    <button
                      key={cat}
                      type="button"
                      className={`cast-chip ${active ? "selected" : ""}`}
                      onClick={() => setCategories(prev => (active ? prev.filter(c => c !== cat) : [...prev, cat]))}
                    >
                      <span>{cat.replace(/-/g, " ")}</span>
                      {active ? <Check size={12} /> : <Plus size={12} />}
                    </button>
                  );
                })}
              </div>

              <div className="import-row">
                <input
                  value={tagDraft}
                  onChange={e => setTagDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      addTagsFromString(tagDraft);
                      setTagDraft("");
                    }
                  }}
                  placeholder="Add tags (press Enter or comma)…"
                />
                <button type="button" className="secondary" onClick={() => { addTagsFromString(tagDraft); setTagDraft(""); }}>
                  Add tag
                </button>
              </div>

              {tags.length > 0 && (
                <div className="tag-row">
                  {tags.map(t => (
                    <button key={t} type="button" className="tag tag-removable" onClick={() => setTags(prev => prev.filter(x => x !== t))}>
                      {t} <X size={10} />
                    </button>
                  ))}
                </div>
              )}

              <label>
                Private notes
                <textarea value={notes} onChange={e => setNotes(e.target.value)} placeholder="Personal thoughts, favourite moments, timecodes…" rows={3} />
              </label>
            </div>
          </div>
        </div>

        {/* RIGHT STICKY RAIL: Live Preview + Cover Paste + First Log + Save */}
        <aside className="add-scene-rail">
          <div className="surface preview-card-sticky">
            <span className="eyebrow">LIVE PREVIEW</span>
            <div
              className={`preview-poster ${coverPreviewUrl ? "has-image" : ""}`}
              tabIndex={0}
              onPaste={e => {
                const img = Array.from(e.clipboardData.items).find(item => item.type.startsWith("image/"));
                const file = img?.getAsFile();
                if (file) {
                  e.preventDefault();
                  attachCoverFile(file);
                }
              }}
            >
              {coverPreviewUrl ? (
                <>
                  <img src={coverPreviewUrl} alt="Scene preview" />
                  <button
                    type="button"
                    className="icon-btn preview-clear"
                    onClick={() => {
                      URL.revokeObjectURL(coverPreviewUrl);
                      setCoverPreviewUrl("");
                      setCoverFile(null);
                    }}
                    aria-label="Remove cover image"
                  >
                    <X size={14} />
                  </button>
                </>
              ) : (
                <div className="preview-poster-empty">
                  <Film size={28} />
                  <span>Click here &amp; press <strong>Cmd+V</strong> to paste cover</span>
                  <label className="link-pill" style={{ cursor: "pointer" }}>
                    <Camera size={12} /> Upload file
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      hidden
                      onChange={e => {
                        attachCoverFile(e.target.files?.[0] || null);
                        e.currentTarget.value = "";
                      }}
                    />
                  </label>
                </div>
              )}
            </div>

            {coverFile && (
              <div className="visibility-toggle">
                <button type="button" className={coverRating === "sfw" ? "active" : ""} onClick={() => setCoverRating("sfw")}>SFW</button>
                <button type="button" className={coverRating === "nude" ? "active nsfw" : ""} onClick={() => setCoverRating("nude")}>Nude</button>
              </div>
            )}

            <div className="preview-meta">
              <div className="scene-meta">
                {activeStudioLabel}
                {director.trim() ? ` · Dir. ${director.trim()}` : ""}
                {releaseDate ? ` · ${releaseDate}` : ""}
              </div>
              <h3>{title.trim() || "Untitled scene"}</h3>
              <p className="performer-list">
                {[...selectedPerformersList.map(p => p.name), ...pendingPerformers.map(p => p.name)].join(" · ") || "No performers linked yet"}
              </p>
              {(categories.length > 0 || tags.length > 0) && (
                <div className="tag-row">
                  {categories.map(c => <span className="tag" key={c}>{c.replace(/-/g, " ")}</span>)}
                  {tags.slice(0, 6).map(t => <span className="tag" key={t}>{t}</span>)}
                </div>
              )}
            </div>

            <div className="quick-log-toggle">
              <label className="toggle-line">
                <input type="checkbox" checked={logNow} onChange={e => setLogNow(e.target.checked)} />
                <span>Log viewing session right now</span>
              </label>
              {logNow && (
                <div className="quick-log-fields">
                  <div className="check-row">
                    <label><input type="checkbox" checked={logMasturbated} onChange={e => setLogMasturbated(e.target.checked)} /> Activity</label>
                    <label><input type="checkbox" checked={logEjaculated} onChange={e => setLogEjaculated(e.target.checked)} /> Finished</label>
                  </div>
                  <div className="two-col">
                    <label>Satisfaction<input type="number" min="1" max="10" value={logSatisfaction} onChange={e => setLogSatisfaction(e.target.value)} /></label>
                    <label>Intentionality<input type="number" min="1" max="10" value={logIntentionality} onChange={e => setLogIntentionality(e.target.value)} /></label>
                  </div>
                </div>
              )}
            </div>

            <button className="primary full" disabled={saving || !title.trim()}>
              {saving ? "Saving scene…" : logNow ? "Save scene & log watch" : "Save scene"}
            </button>
          </div>
        </aside>
      </form>
    </section>
  );
}
