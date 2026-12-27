export type Performer = {
  id: string; name: string; aliases: string; profileUrl: string; notes: string; createdAt: string;
};
export type Studio = { id: string; name: string; website: string; createdAt: string };
export type Scene = {
  id: string; title: string; sourceUrl: string; releaseDate: string; durationSeconds: number | null;
  studioId: string; performerIds: string[]; contentCategories: string[]; genreTags: string; notes: string; createdAt: string;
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
export type ImportedPerformer = { name: string; aliases: string; profileUrl: string };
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
  studio: ImportedStudio | null;
  performers: ImportedPerformer[];
  tags: string[];
};
export type Session = {
  id: string; sceneId: string; viewedAt: string; durationMinutes: number | null;
  masturbated: boolean; ejaculated: boolean; satisfaction: number | null;
  intentionality: number | null; notes: string;
};
export type Rating = {
  id: string; sceneId: string; overall: number; performance: number | null;
  production: number | null; notes: string; createdAt: string;
};
export type Screenshot = {
  id: string; sceneId: string; imageDocumentId?: string; imageContentType?: string | null; imageSizeBytes?: number | null;
  storagePath?: string; storageBackend?: "supabase" | "firebase" | ""; downloadUrl?: string;
  visiblePeopleCount: number | null; description: string; confidence: string;
  analysisStatus: string; createdAt: string;
};
