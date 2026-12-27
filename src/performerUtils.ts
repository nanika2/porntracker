import type {
  FieldAttribution,
  Performer,
  PerformerDraft,
  PerformerType,
  ScrapeStatus,
} from "./types";

const CM_PER_INCH = 2.54;
const KG_PER_LB = 0.45359237;

const COLOR_SYNONYMS: Record<string, string> = {
  blond: "blonde",
  blonde: "blonde",
  brunet: "brown",
  brunette: "brown",
  grey: "gray",
  redhead: "red",
  ginger: "red",
};

const UNKNOWN_TOKENS = new Set([
  "", "-", "—", "–", "n/a", "na", "none", "null", "unknown", "?", "tbd", "not available",
]);

export function cleanText(value: string | null | undefined, maxLen = 500): string | null {
  if (value === null || value === undefined) return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (UNKNOWN_TOKENS.has(normalized.toLowerCase())) return null;
  return normalized.slice(0, maxLen);
}

export function normalizeMatchKey(value: string | null | undefined): string {
  const cleaned = cleanText(value, 250);
  if (!cleaned) return "";
  return cleaned
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeUrlKey(url: string | null | undefined): string {
  const cleaned = cleanText(url, 2048);
  if (!cleaned) return "";
  try {
    const parsed = new URL(cleaned);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol.toLowerCase()}//${host}${path}`;
  } catch {
    return "";
  }
}

export function normalizeAliases(raw: string, canonicalName?: string | null): string {
  const canonicalKey = normalizeMatchKey(canonicalName);
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const part of raw.split(/(?:[,;|\n]+|\b(?:a\.k\.a\.?|aka|also known as)(?=\s|$))/i)) {
    const cleaned = cleanText(part, 180)?.replace(/^[ "'()[\]]+|[ "'()[\]]+$/g, "") ?? null;
    if (!cleaned) continue;
    const key = normalizeMatchKey(cleaned);
    if (!key || key === canonicalKey || seen.has(key)) continue;
    seen.add(key);
    aliases.push(cleaned);
  }
  return aliases.slice(0, 40).join(", ");
}

export function normalizeAliasKeys(aliases: string, canonicalName?: string | null): string[] {
  const canonicalKey = normalizeMatchKey(canonicalName);
  const keys = new Set<string>();
  for (const part of normalizeAliases(aliases, canonicalName).split(",")) {
    const key = normalizeMatchKey(part);
    if (key && key !== canonicalKey) keys.add(key);
  }
  return [...keys].sort();
}

export function normalizeTags(raw: string | string[]): string[] {
  const parts = Array.isArray(raw) ? raw.flatMap(item => item.split(/[,;|\n]+/)) : raw.split(/[,;|\n]+/);
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const cleaned = cleanText(part, 80);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(cleaned);
    if (tags.length >= 40) break;
  }
  return tags;
}

export function parseHeightCm(raw: string | null | undefined): { cm: number; raw: string } | null {
  const text = cleanText(raw, 120);
  if (!text) return null;
  const norm = text.replace(/[′’]/g, "'").replace(/[″“”]/g, '"');
  const cmMatch = norm.match(/(\d{3}(?:\.\d+)?)\s*cm\b/i);
  if (cmMatch) {
    const v = Number(cmMatch[1]);
    if (v >= 100 && v <= 250) return { cm: Math.round(v * 10) / 10, raw: text };
  }
  const mMatch = norm.match(/\b(1\.\d{2}|2\.\d{2})\s*m\b/i);
  if (mMatch) {
    const v = Number(mMatch[1]) * 100;
    if (v >= 100 && v <= 250) return { cm: Math.round(v * 10) / 10, raw: text };
  }
  const ftIn = norm.match(/\b([3-8])\s*(?:'|ft\.?|feet)\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|in\.?|inches)?\b/i);
  if (ftIn) {
    const feet = Number(ftIn[1]);
    const inches = Number(ftIn[2]);
    if (inches >= 0 && inches < 12) {
      const cm = (feet * 12 + inches) * CM_PER_INCH;
      if (cm >= 100 && cm <= 250) return { cm: Math.round(cm * 10) / 10, raw: text };
    }
  }
  return null;
}

export function parseWeightKg(raw: string | null | undefined): { kg: number; raw: string } | null {
  const text = cleanText(raw, 120);
  if (!text) return null;
  const kgMatch = text.match(/(\d{2,3}(?:\.\d+)?)\s*(?:kg|kgs|kilograms?)\b/i);
  if (kgMatch) {
    const v = Number(kgMatch[1]);
    if (v >= 25 && v <= 250) return { kg: Math.round(v * 10) / 10, raw: text };
  }
  const lbMatch = text.match(/(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/i);
  if (lbMatch) {
    const v = Number(lbMatch[1]) * KG_PER_LB;
    if (v >= 25 && v <= 250) return { kg: Math.round(v * 10) / 10, raw: text };
  }
  return null;
}

export function parseBodyMeasurements(raw: string | null | undefined): {
  raw: string;
  bustCm: number | null;
  waistCm: number | null;
  hipsCm: number | null;
  cupBand: number | null;
  cupSize: string | null;
} | null {
  const text = cleanText(raw, 120);
  if (!text) return null;
  const m = text.match(/\b(\d{2,3}(?:\.\d+)?)\s*([A-Za-z]{1,4})?\s*[-–—/x×]\s*(\d{2,3}(?:\.\d+)?)\s*[-–—/x×]\s*(\d{2,3}(?:\.\d+)?)(?:\s*(cm|in|inch|inches|"))?/i);
  if (!m) return null;
  const v1 = Number(m[1]);
  const embCup = m[2] && !["CM", "IN", "LB", "KG"].includes(m[2].toUpperCase()) ? m[2].toUpperCase() : null;
  const v2 = Number(m[3]);
  const v3 = Number(m[4]);
  const unit = (m[5] || "").toLowerCase();
  const isCm = unit === "cm" || (!unit && v1 >= 65 && v3 >= 65 && v2 >= 40);
  const isIn = ["in", "inch", "inches", '"'].includes(unit) || (!unit && !isCm && Math.max(v1, v2, v3) <= 60 && Math.min(v1, v2, v3) >= 12);
  let bustCm: number | null = null;
  let waistCm: number | null = null;
  let hipsCm: number | null = null;
  if (isIn && v1 >= 20 && v1 <= 65 && v2 >= 15 && v2 <= 60 && v3 >= 20 && v3 <= 70) {
    bustCm = Math.round(v1 * CM_PER_INCH * 10) / 10;
    waistCm = Math.round(v2 * CM_PER_INCH * 10) / 10;
    hipsCm = Math.round(v3 * CM_PER_INCH * 10) / 10;
  } else if (isCm && v1 >= 50 && v1 <= 165 && v2 >= 40 && v2 <= 150 && v3 >= 50 && v3 <= 180) {
    bustCm = Math.round(v1 * 10) / 10;
    waistCm = Math.round(v2 * 10) / 10;
    hipsCm = Math.round(v3 * 10) / 10;
  }
  return {
    raw: text,
    bustCm,
    waistCm,
    hipsCm,
    cupBand: embCup && isIn ? Math.round(v1) : null,
    cupSize: embCup && isIn ? embCup : null,
  };
}

export function parseCupInfo(raw: string | null | undefined): {
  raw: string;
  band: number | null;
  cup: string | null;
  breastType: "natural" | "enhanced" | null;
  sizeCategory: string | null;
} | null {
  const cleanedRaw = cleanText(raw, 120)?.replace(/\bshow conversions\b/gi, "").replace(/\s+/g, " ").trim() ?? null;
  const text = cleanedRaw;
  if (!text) return null;
  const lowered = text.toLowerCase();
  const breastType: "natural" | "enhanced" | null = /\b(natural|real)\b/.test(lowered)
    ? "natural"
    : /\b(enhanced|augmented|fake|implants|silicone)\b/.test(lowered)
      ? "enhanced"
      : null;
  let sizeCategory: string | null = null;
  for (const cat of ["petite", "small", "medium", "large", "very large", "huge"]) {
    if (new RegExp(`\\b${cat}\\b`, "i").test(lowered)) {
      sizeCategory = cat.replace(/\b\w/g, c => c.toUpperCase());
      break;
    }
  }
  const bandCup = text.match(/\b(2[4-9]|3[0-9]|4[0-9]|5[0-4])\s*([A-Za-z]{1,4})\b/);
  let band: number | null = null;
  let cup: string | null = null;
  if (bandCup && !["CM", "IN", "KG", "LB", "LBS", "FT"].includes(bandCup[2].toUpperCase())) {
    band = Number(bandCup[1]);
    cup = bandCup[2].toUpperCase();
  } else {
    const cupOnly = text.match(/\b([A-Za-z]{1,4})\s*[-]?\s*cup\b/i);
    if (cupOnly) cup = cupOnly[1].toUpperCase();
    else if (/^[A-Z]{1,4}$/.test(text.toUpperCase())) cup = text.toUpperCase();
  }
  if (band === null && cup === null && breastType === null && sizeCategory === null) return null;
  return { raw: text, band, cup, breastType, sizeCategory };
}

export function parseLengthCm(raw: string | null | undefined): { cm: number; raw: string } | null {
  const text = cleanText(raw, 120);
  if (!text) return null;
  const cmMatch = text.match(/(\d{1,2}(?:\.\d+)?)\s*(?:cm|centimeters?)\b/i);
  if (cmMatch) {
    const v = Number(cmMatch[1]);
    if (v >= 5 && v <= 40) return { cm: Math.round(v * 10) / 10, raw: text };
  }
  const inMatch = text.match(/(\d{1,2}(?:\.\d+)?)\s*(?:in\.?|inches|")\b/i);
  if (inMatch) {
    const v = Number(inMatch[1]) * CM_PER_INCH;
    if (v >= 5 && v <= 40) return { cm: Math.round(v * 10) / 10, raw: text };
  }
  return null;
}

export function normalizeColor(raw: string | null | undefined): string | null {
  const text = cleanText(raw, 80);
  if (!text) return null;
  const lowered = text.toLowerCase();
  return COLOR_SYNONYMS[lowered] || lowered;
}

export function computeMissingFields(draft: Partial<PerformerDraft> | Performer): string[] {
  const type = draft.performerType || "unknown";
  const fields: Array<{ key: string; value: unknown }> = type === "male"
    ? [
      { key: "name", value: draft.name },
      { key: "ethnicity", value: draft.ethnicity },
      { key: "penis_size", value: draft.penisLengthCm },
    ]
    : [
      { key: "name", value: draft.name },
      { key: "height", value: draft.heightCm },
      { key: "weight", value: draft.weightKg },
      { key: "body_measurements", value: draft.bustCm },
      { key: "cup_size", value: draft.cupSize },
      { key: "hair_color", value: draft.hairColor },
      { key: "eye_color", value: draft.eyeColor },
      { key: "nationality", value: draft.nationality },
      { key: "ethnicity", value: draft.ethnicity },
    ];
  return fields
    .filter(item => item.value === null || item.value === undefined || (typeof item.value === "string" && !item.value.trim()))
    .map(item => item.key);
}

export function blankPerformerDraft(performerType: PerformerType = "female"): PerformerDraft {
  return {
    name: "",
    aliases: "",
    profileUrl: "",
    notes: "",
    performerType,
    heightCm: null,
    heightRaw: null,
    weightKg: null,
    weightRaw: null,
    measurementsRaw: null,
    bustCm: null,
    waistCm: null,
    hipsCm: null,
    cupBand: null,
    cupSize: null,
    cupRaw: null,
    breastType: null,
    breastSizeCategory: null,
    hairColor: null,
    eyeColor: null,
    nationality: null,
    ethnicity: null,
    penisLengthCm: null,
    penisLengthRaw: null,
    tags: [],
    bioAttributes: {},
    sourceName: "manual",
    fieldSources: {},
    manualOverrides: {},
    missingFields: [],
    aiSuggestions: [],
    scrapeStatus: "manual",
    scrapeError: null,
    lastScrapedAt: null,
  };
}

export function performerToDraft(performer: Performer): PerformerDraft {
  return {
    name: performer.name || "",
    aliases: performer.aliases || "",
    profileUrl: performer.profileUrl || "",
    notes: performer.notes || "",
    performerType: performer.performerType || "unknown",
    heightCm: performer.heightCm ?? null,
    heightRaw: performer.heightRaw ?? null,
    weightKg: performer.weightKg ?? null,
    weightRaw: performer.weightRaw ?? null,
    measurementsRaw: performer.measurementsRaw ?? null,
    bustCm: performer.bustCm ?? null,
    waistCm: performer.waistCm ?? null,
    hipsCm: performer.hipsCm ?? null,
    cupBand: performer.cupBand ?? null,
    cupSize: performer.cupSize ?? null,
    cupRaw: performer.cupRaw ?? null,
    breastType: performer.breastType ?? null,
    breastSizeCategory: performer.breastSizeCategory ?? null,
    hairColor: performer.hairColor ?? null,
    eyeColor: performer.eyeColor ?? null,
    nationality: performer.nationality ?? null,
    ethnicity: performer.ethnicity ?? null,
    penisLengthCm: performer.penisLengthCm ?? null,
    penisLengthRaw: performer.penisLengthRaw ?? null,
    tags: performer.tags ? [...performer.tags] : [],
    bioAttributes: performer.bioAttributes ? { ...performer.bioAttributes } : {},
    sourceName: performer.sourceName || "manual",
    fieldSources: performer.fieldSources ? { ...performer.fieldSources } : {},
    manualOverrides: performer.manualOverrides ? { ...performer.manualOverrides } : {},
    missingFields: performer.missingFields ? [...performer.missingFields] : computeMissingFields(performer),
    aiSuggestions: performer.aiSuggestions ? [...performer.aiSuggestions] : [],
    scrapeStatus: performer.scrapeStatus || "manual",
    scrapeError: performer.scrapeError ?? null,
    lastScrapedAt: performer.lastScrapedAt ?? null,
  };
}

export type MatchKind = "url" | "exact_name" | "alias" | "none";
export type PerformerMatch = {
  kind: MatchKind;
  performer: Performer | null;
  reason: string | null;
};

export function findMatchingPerformer(
  candidate: { name: string; aliases?: string; profileUrl?: string },
  existing: Performer[],
): PerformerMatch {
  const urlKey = normalizeUrlKey(candidate.profileUrl);
  const nameKey = normalizeMatchKey(candidate.name);
  const aliasKeys = normalizeAliasKeys(candidate.aliases || "", candidate.name);
  const allKeys = new Set([nameKey, ...aliasKeys].filter(Boolean));

  if (urlKey) {
    const urlMatch = existing.find(p => normalizeUrlKey(p.profileUrl) === urlKey);
    if (urlMatch) {
      return { kind: "url", performer: urlMatch, reason: `Matched profile URL on "${urlMatch.name}"` };
    }
  }
  if (nameKey) {
    const exactMatch = existing.find(p => (p.canonicalNameKey || normalizeMatchKey(p.name)) === nameKey);
    if (exactMatch) {
      return { kind: "exact_name", performer: exactMatch, reason: `Matched canonical name "${exactMatch.name}"` };
    }
  }
  if (allKeys.size > 0) {
    for (const p of existing) {
      const pNameKey = p.canonicalNameKey || normalizeMatchKey(p.name);
      const pKeys = new Set([pNameKey, ...(p.aliasKeys || normalizeAliasKeys(p.aliases, p.name))].filter(Boolean));
      for (const k of allKeys) {
        if (pKeys.has(k)) {
          return { kind: "alias", performer: p, reason: `Matched alias "${k}" on "${p.name}"` };
        }
      }
    }
  }
  return { kind: "none", performer: null, reason: null };
}

function recordSource(
  sources: Record<string, FieldAttribution>,
  key: string,
  rawValue: string | null,
  sourceName: string,
  sourceUrl: string | null,
  retrievedAt: string,
  method: FieldAttribution["method"],
) {
  sources[key] = { sourceName, sourceUrl, retrievedAt, rawValue, method, confidence: "medium" };
}

export function parsePerformerMetadataText(
  text: string,
  performerType: PerformerType,
  sourceUrl: string | null = null,
): PerformerDraft {
  const draft = blankPerformerDraft(performerType);
  draft.sourceName = "manual_paste";
  draft.scrapeStatus = "partial";
  const now = new Date().toISOString();
  draft.lastScrapedAt = now;
  const maleLimited = performerType === "male";

  const lines = text.slice(0, 50000)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i === 0 && !draft.name) {
      const bioMatch = line.match(/^(.+?)\s+Biography$/i);
      if (bioMatch?.[1]) {
        draft.name = cleanText(bioMatch[1], 180) || "";
        recordSource(draft.fieldSources, "name", line, "manual_paste", sourceUrl, now, "labeled_text");
        continue;
      }
    }
    const match = line.match(/^([A-Za-z][A-Za-z0-9 /\-.]{0,35})\s*[:\-–]\s*(.+)$/);
    let label = "";
    let val = "";
    if (match) {
      label = match[1].trim().toLowerCase();
      val = match[2].trim();
    } else if (i + 1 < lines.length) {
      label = line.replace(/[:：]$/, "").trim().toLowerCase();
      val = lines[i + 1];
      if (!["name", "stage name", "aliases", "aka", "height", "weight", "measurements", "bra size", "cup size", "hair color", "hair colour", "eye color", "eye colour", "nationality", "ethnicity", "penis size", "dick size", "length", "size", "profile url", "url", "tags"].includes(label)) {
        continue;
      }
      i += 1;
    } else {
      continue;
    }

    if (["name", "stage name", "performer"].includes(label) && !draft.name) {
      draft.name = cleanText(val, 180) || "";
      recordSource(draft.fieldSources, "name", val, "manual_paste", sourceUrl, now, "labeled_text");
    } else if (["aliases", "alias", "aka", "also known as"].includes(label)) {
      draft.aliases = normalizeAliases([draft.aliases, val].filter(Boolean).join(", "), draft.name);
      recordSource(draft.fieldSources, "aliases", val, "manual_paste", sourceUrl, now, "labeled_text");
    } else if (["profile url", "url", "link", "source url"].includes(label) && /^https?:\/\//i.test(val)) {
      draft.profileUrl = val.slice(0, 2048);
      recordSource(draft.fieldSources, "profileUrl", val, "manual_paste", sourceUrl || val, now, "labeled_text");
    } else if (["ethnicity", "race", "origin"].includes(label)) {
      draft.ethnicity = cleanText(val, 120);
      recordSource(draft.fieldSources, "ethnicity", val, "manual_paste", sourceUrl, now, "labeled_text");
    } else if (["nationality", "country"].includes(label)) {
      const natClean = val.replace(/[()]/g, "").replace(/\s*,\s*/g, ", ").replace(/\s+/g, " ").trim();
      draft.nationality = cleanText(natClean, 120);
      recordSource(draft.fieldSources, "nationality", val, "manual_paste", sourceUrl, now, "labeled_text");
    } else if (["tags", "categories", "genres", "solo", "girl/girl", "boy/girl", "special"].includes(label)) {
      draft.tags = normalizeTags([...draft.tags, val]);
      recordSource(draft.fieldSources, "tags", val, "manual_paste", sourceUrl, now, "labeled_text");
    } else if (["penis size", "dick size", "cock size", "member size", "length", "size"].includes(label)) {
      const len = parseLengthCm(val);
      if (len) {
        draft.penisLengthCm = len.cm;
        draft.penisLengthRaw = len.raw;
        recordSource(draft.fieldSources, "penisLengthCm", val, "manual_paste", sourceUrl, now, "labeled_text");
      }
    } else if (!maleLimited) {
      if (label === "height") {
        const h = parseHeightCm(val);
        if (h) {
          draft.heightCm = h.cm;
          draft.heightRaw = h.raw;
          recordSource(draft.fieldSources, "heightCm", val, "manual_paste", sourceUrl, now, "labeled_text");
        }
      } else if (label === "weight") {
        const w = parseWeightKg(val);
        if (w) {
          draft.weightKg = w.kg;
          draft.weightRaw = w.raw;
          recordSource(draft.fieldSources, "weightKg", val, "manual_paste", sourceUrl, now, "labeled_text");
        }
      } else if (["measurements", "body measurements", "stats"].includes(label)) {
        const meas = parseBodyMeasurements(val);
        if (meas) {
          draft.measurementsRaw = meas.raw;
          draft.bustCm = meas.bustCm;
          draft.waistCm = meas.waistCm;
          draft.hipsCm = meas.hipsCm;
          recordSource(draft.fieldSources, "measurementsRaw", val, "manual_paste", sourceUrl, now, "labeled_text");
          if (meas.cupSize && !draft.cupSize) {
            draft.cupBand = meas.cupBand;
            draft.cupSize = meas.cupSize;
            draft.cupRaw = meas.cupBand ? `${meas.cupBand}${meas.cupSize}` : meas.cupSize;
            recordSource(draft.fieldSources, "cupSize", draft.cupRaw, "manual_paste", sourceUrl, now, "labeled_text");
          }
        }
      } else if (["bra size", "bra/cup size", "cup size", "breast size", "boobs", "breast type"].includes(label)) {
        const cup = parseCupInfo(val);
        if (cup) {
          draft.cupBand = cup.band ?? draft.cupBand;
          draft.cupSize = cup.cup ?? draft.cupSize;
          draft.breastType = cup.breastType ?? draft.breastType;
          draft.breastSizeCategory = cup.sizeCategory ?? draft.breastSizeCategory;
          if (!draft.cupRaw || cup.cup) draft.cupRaw = cup.raw;
          recordSource(draft.fieldSources, "cupSize", val, "manual_paste", sourceUrl, now, "labeled_text");
        }
      } else if (["hair color", "hair colour", "hair"].includes(label)) {
        draft.hairColor = normalizeColor(val);
        recordSource(draft.fieldSources, "hairColor", val, "manual_paste", sourceUrl, now, "labeled_text");
      } else if (["eye color", "eye colour", "eyes"].includes(label)) {
        draft.eyeColor = normalizeColor(val);
        recordSource(draft.fieldSources, "eyeColor", val, "manual_paste", sourceUrl, now, "labeled_text");
      }
    }
  }

  if (!draft.profileUrl) {
    const urlMatch = text.match(/https?:\/\/[^\s<>"']+/i);
    if (urlMatch) {
      draft.profileUrl = urlMatch[0].replace(/[),.;]+$/, "").slice(0, 2048);
    }
  }

  draft.missingFields = computeMissingFields(draft);
  draft.scrapeStatus = draft.missingFields.length === 0 ? "ok" : "partial";
  return draft;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Convert JSON emitted by backend/scraper/cli.py or api_server.py into a PerformerDraft.
 */
export function draftFromScraperJson(raw: unknown): PerformerDraft {
  if (!isPlainObject(raw)) throw new Error("Expected a JSON object from the scraper.");
  const profile = isPlainObject(raw.profile) ? raw.profile : raw;
  const pType = typeof profile.performer_type === "string" && ["female", "male", "other", "unknown"].includes(profile.performer_type)
    ? (profile.performer_type as PerformerType)
    : "unknown";
  const draft = blankPerformerDraft(pType);
  draft.name = typeof profile.name === "string" ? profile.name : "";
  draft.aliases = Array.isArray(profile.aliases)
    ? normalizeAliases(profile.aliases.map(String).join(", "), draft.name)
    : typeof profile.aliases === "string" ? normalizeAliases(profile.aliases, draft.name) : "";
  draft.profileUrl = typeof profile.profile_url === "string" ? profile.profile_url : "";
  if (isPlainObject(profile.height)) {
    draft.heightCm = typeof profile.height.cm === "number" ? profile.height.cm : null;
    draft.heightRaw = typeof profile.height.raw === "string" ? profile.height.raw : null;
  }
  if (isPlainObject(profile.weight)) {
    draft.weightKg = typeof profile.weight.kg === "number" ? profile.weight.kg : null;
    draft.weightRaw = typeof profile.weight.raw === "string" ? profile.weight.raw : null;
  }
  if (isPlainObject(profile.body_measurements)) {
    draft.measurementsRaw = typeof profile.body_measurements.raw === "string" ? profile.body_measurements.raw : null;
    draft.bustCm = typeof profile.body_measurements.bust_cm === "number" ? profile.body_measurements.bust_cm : null;
    draft.waistCm = typeof profile.body_measurements.waist_cm === "number" ? profile.body_measurements.waist_cm : null;
    draft.hipsCm = typeof profile.body_measurements.hips_cm === "number" ? profile.body_measurements.hips_cm : null;
  }
  if (isPlainObject(profile.cup_size)) {
    draft.cupRaw = typeof profile.cup_size.raw === "string" ? profile.cup_size.raw : null;
    draft.cupBand = typeof profile.cup_size.band === "number" ? profile.cup_size.band : null;
    draft.cupSize = typeof profile.cup_size.cup === "string" ? profile.cup_size.cup : null;
    draft.breastType = profile.cup_size.breast_type === "natural" || profile.cup_size.breast_type === "enhanced"
      ? profile.cup_size.breast_type
      : null;
    draft.breastSizeCategory = typeof profile.cup_size.size_category === "string" ? profile.cup_size.size_category : null;
  }
  if (isPlainObject(profile.penis_size)) {
    draft.penisLengthCm = typeof profile.penis_size.cm === "number" ? profile.penis_size.cm : null;
    draft.penisLengthRaw = typeof profile.penis_size.raw === "string" ? profile.penis_size.raw : null;
  }
  draft.hairColor = typeof profile.hair_color === "string" ? profile.hair_color : null;
  draft.eyeColor = typeof profile.eye_color === "string" ? profile.eye_color : null;
  draft.nationality = typeof profile.nationality === "string" ? profile.nationality : null;
  draft.ethnicity = typeof profile.ethnicity === "string" ? profile.ethnicity : null;
  draft.tags = Array.isArray(profile.tags) ? normalizeTags(profile.tags.map(String)) : [];
  draft.sourceName = typeof profile.source === "string" ? profile.source : "babepedia";
  draft.scrapeStatus = typeof profile.scrape_status === "string"
    && ["ok", "partial", "blocked", "not_found", "error", "manual"].includes(profile.scrape_status)
    ? (profile.scrape_status as ScrapeStatus)
    : "partial";
  draft.scrapeError = typeof profile.scrape_error === "string" ? profile.scrape_error : null;
  draft.lastScrapedAt = typeof profile.retrieved_at === "string" ? profile.retrieved_at : new Date().toISOString();
  if (isPlainObject(profile.field_sources)) {
    for (const [k, v] of Object.entries(profile.field_sources)) {
      if (!isPlainObject(v)) continue;
      draft.fieldSources[k] = {
        sourceName: typeof v.source_name === "string" ? v.source_name : draft.sourceName,
        sourceUrl: typeof v.source_url === "string" ? v.source_url : null,
        retrievedAt: typeof v.retrieved_at === "string" ? v.retrieved_at : (draft.lastScrapedAt || new Date().toISOString()),
        rawValue: typeof v.raw_value === "string" ? v.raw_value : null,
        method: (typeof v.method === "string" ? v.method : "html_structured") as FieldAttribution["method"],
        confidence: (typeof v.confidence === "string" ? v.confidence : null) as FieldAttribution["confidence"],
      };
    }
  }
  draft.missingFields = computeMissingFields(draft);
  return draft;
}
