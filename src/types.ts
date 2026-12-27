export type PerformerType = "female" | "male" | "other" | "unknown";
export type ScrapeStatus = "ok" | "partial" | "blocked" | "not_found" | "error" | "manual";
export type ExtractionMethod = "html_structured" | "json_ld" | "meta_tag" | "labeled_text" | "manual";
export type ConfidenceLevel = "high" | "medium" | "low";

export type FieldAttribution = {
  sourceName: string;
  sourceUrl: string | null;
  retrievedAt: string;
  rawValue: string | null;
  method: ExtractionMethod;
  confidence: ConfidenceLevel | null;
};

export type AISuggestionHook = {
  field: string;
  suggestedValue: unknown;
  sourceName: string;
  sourceUrl: string | null;
  confidence: ConfidenceLevel | null;
  verifiedByUser: boolean;
  notes: string | null;
};

export type Performer = {
  id: string;
  name: string;
  aliases: string;
  profileUrl: string;
  notes: string;
  createdAt: string;
  performerType?: PerformerType;
  canonicalNameKey?: string;
  aliasKeys?: string[];
  heightCm?: number | null;
  heightRaw?: string | null;
  weightKg?: number | null;
  weightRaw?: string | null;
  measurementsRaw?: string | null;
  bustCm?: number | null;
  waistCm?: number | null;
  hipsCm?: number | null;
  cupBand?: number | null;
  cupSize?: string | null;
  cupRaw?: string | null;
  breastType?: "natural" | "enhanced" | null;
  breastSizeCategory?: string | null;
  hairColor?: string | null;
  eyeColor?: string | null;
  nationality?: string | null;
  ethnicity?: string | null;
  penisLengthCm?: number | null;
  penisLengthRaw?: string | null;
  tags?: string[];
  bioAttributes?: Record<string, string | null>;
  sourceName?: string;
  fieldSources?: Record<string, FieldAttribution>;
  manualOverrides?: Record<string, unknown>;
  missingFields?: string[];
  aiSuggestions?: AISuggestionHook[];
  scrapeStatus?: ScrapeStatus;
  scrapeError?: string | null;
  lastScrapedAt?: string | null;
  updatedAt?: string;
};

export type PerformerDraft = {
  name: string;
  aliases: string;
  profileUrl: string;
  notes: string;
  performerType: PerformerType;
  heightCm: number | null;
  heightRaw: string | null;
  weightKg: number | null;
  weightRaw: string | null;
  measurementsRaw: string | null;
  bustCm: number | null;
  waistCm: number | null;
  hipsCm: number | null;
  cupBand: number | null;
  cupSize: string | null;
  cupRaw: string | null;
  breastType: "natural" | "enhanced" | null;
  breastSizeCategory: string | null;
  hairColor: string | null;
  eyeColor: string | null;
  nationality: string | null;
  ethnicity: string | null;
  penisLengthCm: number | null;
  penisLengthRaw: string | null;
  tags: string[];
  bioAttributes: Record<string, string | null>;
  sourceName: string;
  fieldSources: Record<string, FieldAttribution>;
  manualOverrides: Record<string, unknown>;
  missingFields: string[];
  aiSuggestions: AISuggestionHook[];
  scrapeStatus: ScrapeStatus;
  scrapeError: string | null;
  lastScrapedAt: string | null;
};

export type Studio = { id: string; name: string; website: string; createdAt: string };
export type Scene = {
  id: string; title: string; sourceUrl: string; releaseDate: string; durationSeconds: number | null;
  studioId: string; director?: string; performerIds: string[]; contentCategories: string[]; genreTags: string; notes: string; createdAt: string;
};
export const SCENE_CONTENT_CATEGORIES = [
  "vaginal",
  "anal",
  "double-penetration",
  "oral",
  "solo",
  "threesome",
  "gangbang",
  "group-scene",
  "pregnancy-roleplay"
] as const;
export type SceneContentCategory = typeof SCENE_CONTENT_CATEGORIES[number];
export type ImportedPerformer = { name: string; aliases: string; profileUrl: string; performerType?: PerformerType };
export type ImportedStudio = { name: string; website: string };
export type ImportedPerformerMetadata = {
  name: string;
  aliases: string;
  profileUrl: string;
  notes: string;
};
export type ImportedWebSearchResult = {
  title: string;
  url: string;
};
export type ImportedSceneMetadata = {
  title: string;
  releaseDate: string;
  durationSeconds: number | null;
  director?: string;
  studio: ImportedStudio | null;
  performers: ImportedPerformer[];
  tags: string[];
};
export const SESSION_HIGHLIGHT_TAGS = [
  "Eye contact",
  "Dirty talk",
  "Moaning",
  "Facial expressions",
  "Enthusiasm",
  "Chemistry",
  "Pacing",
  "Tease & buildup",
  "Camera angles",
  "Lighting",
  "Sound design",
  "Wardrobe",
  "Positioning",
  "Climax",
] as const;

export type Session = {
  id: string; sceneId: string; viewedAt: string; durationMinutes: number | null;
  masturbated: boolean; ejaculated: boolean; satisfaction: number | null;
  intentionality: number | null; notes: string;
  performanceRating?: number | null;
  dirtyTalkRating?: number | null;
  moaningRating?: number | null;
  expressionRating?: number | null;
  chemistryRating?: number | null;
  productionRating?: number | null;
  peakTimestamp?: string;
  highlights?: string[];
  standoutNotes?: string;
};
export type Rating = {
  id: string; sceneId: string; overall: number; performance: number | null;
  production: number | null; notes: string; createdAt: string;
};
export type ImageRating = "sfw" | "nude";
export type PerformerImageSlot = "full_body" | "face" | "tits" | "ass" | "pussy" | "asshole";
export const PERFORMER_IMAGE_SLOTS: readonly PerformerImageSlot[] = [
  "full_body",
  "face",
  "tits",
  "ass",
  "pussy",
  "asshole",
] as const;

export type Screenshot = {
  id: string; sceneId: string; sessionId?: string; frameNote?: string;
  performerId?: string; imageRating?: ImageRating; imageSlot?: PerformerImageSlot | "";
  starRating?: number | null; cummed?: boolean;
  imageDocumentId?: string; imageContentType?: string | null; imageSizeBytes?: number | null;
  storagePath?: string; storageBackend?: "supabase" | "firebase" | ""; downloadUrl?: string;
  visiblePeopleCount: number | null; description: string; confidence: string;
  analysisStatus: string; createdAt: string;
};
