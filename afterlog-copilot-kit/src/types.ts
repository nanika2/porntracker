export type Performer = {
  id: string; name: string; aliases: string; profileUrl: string; notes: string; createdAt: string;
};
export type Studio = { id: string; name: string; website: string; createdAt: string };
export type Scene = {
  id: string; title: string; sourceUrl: string; releaseDate: string; durationSeconds: number | null;
  studioId: string; performerIds: string[]; genreTags: string; notes: string; createdAt: string;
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
  id: string; sceneId: string; storagePath: string; downloadUrl: string;
  visiblePeopleCount: number | null; description: string; confidence: string;
  analysisStatus: string; createdAt: string;
};
