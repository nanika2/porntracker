import type {
  Performer, PerformerDraft, Studio, Scene, Session, Rating, Screenshot,
  ImportedSceneMetadata, FieldAttribution
} from "./types";
import { computeMissingFields, normalizeAliasKeys, normalizeAliases, normalizeMatchKey } from "./performerUtils";
import { requireSupabase } from "./supabase";

export const MAX_SCREENSHOT_BYTES = 800 * 1024;
const MAX_SOURCE_IMAGE_BYTES = 12 * 1024 * 1024;
const SCREENSHOT_BUCKET = "afterlog-screenshots";

type TableName = "performers" | "studios" | "scenes" | "sessions" | "ratings" | "screenshots";
type DataRecord = Record<string, unknown>;

function toDatabaseRecord(data: DataRecord): DataRecord {
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [
    key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`),
    value
  ]));
}

function fromDatabaseRecord<T>(data: DataRecord): T {
  const record: DataRecord = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === "user_id") continue;
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    record[camelKey] = value;
  }
  return record as T;
}

async function currentUserId(): Promise<string> {
  const { data, error } = await requireSupabase().auth.getSession();
  if (error) throw error;
  const userId = data.session?.user.id;
  if (!userId) throw new Error("You must be signed in.");
  return userId;
}

export async function listItems<T>(name: TableName, sort = "createdAt"): Promise<T[]> {
  const column = sort.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
  const { data, error } = await requireSupabase()
    .from(name)
    .select("*")
    .order(column, { ascending: sort === "name" });
  if (error) throw error;
  return (data || []).map(row => fromDatabaseRecord<T>(row as DataRecord));
}

export async function listPerformers(): Promise<Performer[]> {
  return listItems<Performer>("performers", "name");
}

export async function listStudios(): Promise<Studio[]> {
  return listItems<Studio>("studios", "name");
}

export async function listScenes(): Promise<Scene[]> {
  return listItems<Scene>("scenes");
}

export async function listSessions(): Promise<Session[]> {
  return listItems<Session>("sessions", "viewedAt");
}

export async function listRatings(): Promise<Rating[]> {
  return listItems<Rating>("ratings");
}

export async function listScreenshots(): Promise<Screenshot[]> {
  return listItems<Screenshot>("screenshots");
}

export async function createItem(name: TableName, data: DataRecord) {
  const userId = await currentUserId();
  const { data: result, error } = await requireSupabase()
    .from(name)
    .insert({ ...toDatabaseRecord(data), user_id: userId })
    .select("id")
    .single();
  if (error) throw error;
  return { id: String(result.id) };
}

export async function removeItem(name: TableName, id: string) {
  const { data, error } = await requireSupabase()
    .from(name)
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Record not found or not permitted.");
}

export async function updateItem(name: TableName, id: string, data: DataRecord) {
  const { data: result, error } = await requireSupabase()
    .from(name)
    .update(toDatabaseRecord(data))
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!result) throw new Error("Record not found or not permitted.");
}

export async function upsertPerformerByAlias(draft: PerformerDraft): Promise<Performer> {
  const normalizedDraft: PerformerDraft = {
    ...draft,
    aliases: normalizeAliases(draft.aliases, draft.name),
    missingFields: computeMissingFields(draft),
  };
  const { data, error } = await requireSupabase().rpc("upsert_performer_by_alias", {
    p_performer: normalizedDraft
  });
  if (!error && isRecord(data)) {
    return fromDatabaseRecord<Performer>(data);
  }
  // Fallback if 20261227000000_performer_profiles_and_dedup.sql hasn't been run in Supabase yet
  if (error && /upsert_performer_by_alias|function .* does not exist|404/i.test(error.message || "")) {
    const created = await createItem("performers", {
      name: normalizedDraft.name,
      aliases: normalizedDraft.aliases,
      profileUrl: normalizedDraft.profileUrl,
      notes: normalizedDraft.notes,
    });
    return {
      id: created.id,
      name: normalizedDraft.name,
      aliases: normalizedDraft.aliases,
      profileUrl: normalizedDraft.profileUrl,
      notes: normalizedDraft.notes,
      createdAt: new Date().toISOString(),
    };
  }
  if (error) throw error;
  throw new Error("Supabase returned an invalid performer record.");
}

const MANUAL_TRACKED_FIELDS: ReadonlyArray<keyof PerformerDraft> = [
  "name", "aliases", "profileUrl", "performerType",
  "heightCm", "heightRaw", "weightKg", "weightRaw",
  "measurementsRaw", "bustCm", "waistCm", "hipsCm",
  "cupBand", "cupSize", "cupRaw", "breastType", "breastSizeCategory",
  "hairColor", "eyeColor", "nationality", "ethnicity",
  "penisLengthCm", "penisLengthRaw", "tags", "notes",
];

export async function updatePerformerManual(
  id: string,
  draft: PerformerDraft,
  existing: Performer,
): Promise<void> {
  const now = new Date().toISOString();
  const fieldSources: Record<string, FieldAttribution> = {
    ...(existing.fieldSources || {}),
    ...(draft.fieldSources || {}),
  };
  const manualOverrides: Record<string, unknown> = {
    ...(existing.manualOverrides || {}),
    ...(draft.manualOverrides || {}),
  };

  const existingMap = existing as unknown as Record<string, unknown>;
  const draftMap = draft as unknown as Record<string, unknown>;
  for (const field of MANUAL_TRACKED_FIELDS) {
    const prevVal = existingMap[field] ?? null;
    const nextVal = draftMap[field] ?? null;
    if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
      manualOverrides[field] = nextVal;
      fieldSources[field] = {
        sourceName: "manual",
        sourceUrl: null,
        retrievedAt: now,
        rawValue: nextVal === null ? null : Array.isArray(nextVal) ? nextVal.join(", ") : String(nextVal),
        method: "manual",
        confidence: "high",
      };
    }
  }

  const normalizedAliases = normalizeAliases(draft.aliases, draft.name);
  const payload: DataRecord = {
    ...draft,
    aliases: normalizedAliases,
    canonicalNameKey: normalizeMatchKey(draft.name),
    aliasKeys: normalizeAliasKeys(normalizedAliases, draft.name),
    fieldSources,
    manualOverrides,
    missingFields: computeMissingFields(draft),
    updatedAt: now,
  };
  try {
    await updateItem("performers", id, payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/column .* does not exist|schema cache/i.test(msg)) {
      await updateItem("performers", id, {
        name: draft.name,
        aliases: normalizedAliases,
        profileUrl: draft.profileUrl,
        notes: draft.notes,
      });
      return;
    }
    throw err;
  }
}

export async function saveSessionSafe(data: DataRecord, id?: string): Promise<{ id: string }> {
  const baseFields = new Set([
    "sceneId", "viewedAt", "durationMinutes", "masturbated",
    "ejaculated", "satisfaction", "intentionality", "notes"
  ]);
  const write = async (payload: DataRecord) => {
    if (id) {
      await updateItem("sessions", id, payload);
      return { id };
    }
    return createItem("sessions", payload);
  };
  try {
    return await write(data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (/column .* does not exist|schema cache/i.test(msg)) {
      const stripped = Object.fromEntries(Object.entries(data).filter(([k]) => baseFields.has(k)));
      return write(stripped);
    }
    throw err;
  }
}

export async function removePerformerAndRefs(id: string): Promise<void> {
  const scenes = await listScenes();
  for (const scene of scenes) {
    if ((scene.performerIds || []).includes(id)) {
      await updateItem("scenes", scene.id, {
        performerIds: scene.performerIds.filter(pid => pid !== id)
      });
    }
  }
  await removeItem("performers", id);
}

export async function removeStudioAndRefs(id: string): Promise<void> {
  const scenes = await listScenes();
  for (const scene of scenes) {
    if (scene.studioId === id) {
      await updateItem("scenes", scene.id, { studioId: "" });
    }
  }
  await removeItem("studios", id);
}

export async function removeSceneAndRefs(id: string): Promise<void> {
  const client = requireSupabase();
  await client.from("sessions").update({ scene_id: "" }).eq("scene_id", id);
  await client.from("ratings").delete().eq("scene_id", id);
  await client.from("screenshots").update({ scene_id: "" }).eq("scene_id", id);
  await removeItem("scenes", id);
}

export async function createStudioIfMissing(name: string, website = ""): Promise<Studio> {
  const cleanedName = name.trim().slice(0, 180);
  if (!cleanedName) throw new Error("Studio name is required.");
  const existing = await listStudios();
  const matched = existing.find(s => s.name.trim().toLowerCase() === cleanedName.toLowerCase());
  if (matched) return matched;
  const created = await createItem("studios", { name: cleanedName, website: website.trim().slice(0, 2048) });
  return { id: created.id, name: cleanedName, website: website.trim().slice(0, 2048), createdAt: new Date().toISOString() };
}

export async function createSceneWithImportedMetadata(
  scene: Omit<Scene, "id" | "createdAt">,
  metadata: ImportedSceneMetadata | null
) {
  if (!metadata || (!metadata.studio?.name && !metadata.performers.length)) {
    try {
      return await createItem("scenes", scene);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/director|schema cache|column .* does not exist/i.test(msg)) {
        const { director: _ignored, ...baseScene } = scene;
        void _ignored;
        return createItem("scenes", baseScene);
      }
      throw err;
    }
  }

  const { data, error } = await requireSupabase().rpc("create_scene_with_metadata", {
    p_scene: scene,
    p_metadata: metadata
  });
  if (!error && typeof data === "string") return { id: data };

  // Fallback if the latest RPC migration hasn't been executed in Supabase yet
  if (error && /create_scene_with_metadata|function .* does not exist|column .* does not exist|schema cache|404/i.test(error.message || "")) {
    let resolvedStudioId = scene.studioId || "";
    if (!resolvedStudioId && metadata.studio?.name) {
      const studio = await createStudioIfMissing(metadata.studio.name, metadata.studio.website);
      resolvedStudioId = studio.id;
    }
    const existingPerformers = await listPerformers();
    const performerIds = new Set(scene.performerIds || []);
    for (const person of metadata.performers) {
      const pName = person.name.trim();
      if (!pName) continue;
      const pKey = normalizeMatchKey(pName);
      const match = existingPerformers.find(ex => {
        const exKey = ex.canonicalNameKey || normalizeMatchKey(ex.name);
        const exAliases = ex.aliasKeys || normalizeAliasKeys(ex.aliases, ex.name);
        return exKey === pKey || exAliases.includes(pKey);
      });
      if (match) {
        performerIds.add(match.id);
      } else {
        const created = await upsertPerformerByAlias({
          name: pName,
          aliases: normalizeAliases(person.aliases || "", pName),
          profileUrl: person.profileUrl || "",
          notes: "",
          performerType: person.performerType || "unknown",
          heightCm: null, heightRaw: null, weightKg: null, weightRaw: null,
          measurementsRaw: null, bustCm: null, waistCm: null, hipsCm: null,
          cupBand: null, cupSize: null, cupRaw: null, breastType: null, breastSizeCategory: null,
          hairColor: null, eyeColor: null, nationality: null, ethnicity: null,
          penisLengthCm: null, penisLengthRaw: null, tags: [], bioAttributes: {},
          sourceName: "scene_import", fieldSources: {}, manualOverrides: {},
          missingFields: [], aiSuggestions: [], scrapeStatus: "partial", scrapeError: null, lastScrapedAt: new Date().toISOString()
        });
        performerIds.add(created.id);
      }
    }
    const finalScene = { ...scene, studioId: resolvedStudioId, performerIds: [...performerIds] };
    try {
      return await createItem("scenes", finalScene);
    } catch (innerErr) {
      const msg = innerErr instanceof Error ? innerErr.message : "";
      if (/director|schema cache|column .* does not exist/i.test(msg)) {
        const { director: _ignored, ...baseScene } = finalScene;
        void _ignored;
        return createItem("scenes", baseScene);
      }
      throw innerErr;
    }
  }
  if (error) throw error;
  throw new Error("Supabase returned an invalid scene ID.");
}

async function canvasJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) reject(new Error("The browser could not compress this image."));
      else resolve(blob);
    }, "image/jpeg", quality);
  });
}

async function compressScreenshot(file: File): Promise<Blob> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPG, PNG or WebP image.");
  }
  if (!file.size || file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error("Choose an image no larger than 12 MiB.");
  }
  if (typeof createImageBitmap !== "function") {
    throw new Error("This browser cannot resize images. Use a supported browser or a smaller image.");
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("The selected file could not be opened as an image.");
  }
  try {
    let scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("The browser could not prepare this image for compression.");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.86, 0.76, 0.66, 0.56, 0.46]) {
        const compressed = await canvasJpeg(canvas, quality);
        if (compressed.type !== "image/jpeg") {
          throw new Error("The browser could not encode the image as JPEG.");
        }
        if (compressed.size <= MAX_SCREENSHOT_BYTES) return compressed;
      }
      if (Math.max(canvas.width, canvas.height) <= 320) break;
      scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("This image could not be reduced below 800 KiB. Choose a smaller or simpler image.");
}

function isOwnedStoragePath(path: string, ownerId: string): boolean {
  return path.startsWith(`${ownerId}/`)
    && path.split("/").length === 2
    && !path.split("/").some(segment => segment === "." || segment === "..");
}

async function removeStorageObject(path: string) {
  const { error } = await requireSupabase().storage.from(SCREENSHOT_BUCKET).remove([path]);
  if (error) throw error;
}

export type UploadScreenshotOptions = {
  performerId?: string;
  sessionId?: string;
  cummed?: boolean;
  frameNote?: string;
  imageRating?: "sfw" | "nude";
  imageSlot?: string;
};

async function uploadScreenshotBytes(
  image: Blob,
  sceneId: string,
  id?: string,
  createdAt?: string,
  options?: UploadScreenshotOptions
): Promise<Screenshot> {
  const client = requireSupabase();
  const { data, error: sessionError } = await client.auth.getSession();
  if (sessionError) throw sessionError;
  const accessToken = data.session?.access_token;
  if (!accessToken) throw new Error("You must be signed in.");

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "image/jpeg",
    "X-Afterlog-Scene-Id": sceneId
  };
  if (options?.performerId) headers["X-Afterlog-Performer-Id"] = options.performerId;
  if (options?.sessionId) headers["X-Afterlog-Session-Id"] = options.sessionId;
  if (options?.cummed) headers["X-Afterlog-Cummed"] = "true";
  if (options?.frameNote) headers["X-Afterlog-Frame-Note"] = encodeURIComponent(options.frameNote.slice(0, 300));
  if (options?.imageRating) headers["X-Afterlog-Image-Rating"] = options.imageRating;
  if (options?.imageSlot) headers["X-Afterlog-Image-Slot"] = options.imageSlot;
  if (id) headers["X-Afterlog-Screenshot-Id"] = id;
  if (createdAt) headers["X-Afterlog-Created-At"] = createdAt;
  const response = await fetch("/api/screenshots", { method: "POST", headers, body: image });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error("The screenshot server returned an invalid response.");
  }
  if (!response.ok) {
    const error = isRecord(result) && typeof result.error === "string"
      ? result.error
      : "The screenshot upload failed.";
    throw new Error(error);
  }
  if (!isRecord(result) || !isRecord(result.screenshot)) {
    throw new Error("The screenshot server returned invalid metadata.");
  }
  return fromDatabaseRecord<Screenshot>(result.screenshot);
}

export async function uploadScreenshot(
  file: File,
  sceneId: string,
  options?: UploadScreenshotOptions
): Promise<Screenshot> {
  const image = await compressScreenshot(file);
  return uploadScreenshotBytes(image, sceneId, undefined, undefined, options);
}

export async function getScreenshotImage(screenshot: Screenshot): Promise<Blob> {
  const userId = await currentUserId();
  if (screenshot.storageBackend !== "supabase" || !screenshot.storagePath) {
    throw new Error("This legacy screenshot image is still stored in Firebase and was not copied to Supabase.");
  }
  if (!isOwnedStoragePath(screenshot.storagePath, userId)) {
    throw new Error("The screenshot path does not belong to your account.");
  }
  const { data, error } = await requireSupabase().storage
    .from(SCREENSHOT_BUCKET)
    .download(screenshot.storagePath);
  if (error) throw error;
  if ((data.type && data.type !== "image/jpeg")
    || data.size <= 0
    || data.size > MAX_SCREENSHOT_BYTES
    || (screenshot.imageSizeBytes !== null && screenshot.imageSizeBytes !== undefined
      && data.size !== screenshot.imageSizeBytes)) {
    throw new Error("The stored screenshot image is invalid or exceeds the 800 KiB limit.");
  }
  return data;
}

export async function deleteScreenshot(item: Screenshot) {
  const userId = await currentUserId();
  if (item.storageBackend !== "supabase" || !item.storagePath) {
    throw new Error("Legacy Firebase screenshot records cannot be deleted from Supabase.");
  }
  if (!isOwnedStoragePath(item.storagePath, userId)) {
    throw new Error("The screenshot path does not belong to your account.");
  }
  // Delete metadata record first so a DB permission error does not irreversibly orphan/lose the image.
  const { data, error } = await requireSupabase()
    .from("screenshots")
    .delete()
    .eq("id", item.id)
    .select("id")
    .maybeSingle();
  if (error || !data) {
    const reason = error?.message || "record not found or not permitted";
    throw new Error(`Could not delete screenshot record: ${reason}`);
  }
  try {
    await removeStorageObject(item.storagePath);
  } catch (storageError) {
    const reason = storageError instanceof Error ? storageError.message : "unknown storage error";
    throw new Error(`The screenshot record was deleted, but its stored image could not be removed: ${reason}`);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32 * 1024) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32 * 1024));
  }
  return btoa(binary);
}

export async function exportUserData() {
  const names: TableName[] = ["performers", "studios", "scenes", "sessions", "ratings"];
  const data: Record<string, unknown[]> = {};
  for (const name of names) data[name] = await listItems(name);
  const screenshots = await listScreenshots();
  data.screenshots = await Promise.all(screenshots.map(async screenshot => {
    const exported: DataRecord = { ...screenshot };
    if (screenshot.storageBackend === "supabase" && screenshot.storagePath) {
      const image = await getScreenshotImage(screenshot);
      exported.imageBase64 = bytesToBase64(new Uint8Array(await image.arrayBuffer()));
      exported.imageEncoding = "base64";
    } else if (screenshot.storageBackend === "firebase") {
      exported.imageExportStatus = "legacy Firebase image not copied to Supabase";
    }
    return exported;
  }));
  return data;
}

const importFields: Record<Exclude<TableName, "screenshots">, readonly string[]> = {
  performers: [
    "name", "aliases", "profileUrl", "notes", "createdAt", "performerType",
    "heightCm", "heightRaw", "weightKg", "weightRaw", "measurementsRaw",
    "bustCm", "waistCm", "hipsCm", "cupBand", "cupSize", "cupRaw",
    "breastType", "breastSizeCategory", "hairColor", "eyeColor",
    "nationality", "ethnicity", "penisLengthCm", "penisLengthRaw",
    "tags", "bioAttributes", "sourceName", "fieldSources", "manualOverrides",
    "missingFields", "aiSuggestions", "scrapeStatus", "scrapeError", "lastScrapedAt"
  ],
  studios: ["name", "website", "createdAt"],
  scenes: ["title", "sourceUrl", "releaseDate", "durationSeconds", "studioId", "director", "performerIds", "contentCategories", "genreTags", "notes", "createdAt"],
  sessions: [
    "sceneId", "viewedAt", "durationMinutes", "masturbated", "ejaculated",
    "satisfaction", "intentionality", "notes", "performanceRating",
    "dirtyTalkRating", "moaningRating", "expressionRating", "chemistryRating",
    "productionRating", "peakTimestamp", "highlights", "standoutNotes"
  ],
  ratings: ["sceneId", "overall", "performance", "production", "notes", "createdAt"]
};

function isRecord(value: unknown): value is DataRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function importRow(table: Exclude<TableName, "screenshots">, value: unknown): DataRecord {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim() || value.id.length > 200) {
    throw new Error(`The ${table} export contains a record without a valid ID.`);
  }
  const row: DataRecord = { id: value.id };
  for (const field of importFields[table]) {
    if (Object.hasOwn(value, field)) row[field] = value[field];
  }
  return row;
}

function decodeJpeg(value: unknown): Blob {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_SCREENSHOT_BYTES * 4 / 3) + 8) {
    throw new Error("An exported screenshot image exceeds the 800 KiB limit.");
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new Error("The export contains an invalid screenshot image.");
  }
  if (!binary.length || binary.length > MAX_SCREENSHOT_BYTES) {
    throw new Error("An exported screenshot image exceeds the 800 KiB limit.");
  }
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new Error("The export contains an image that is not a valid JPEG.");
  }
  return new Blob([bytes], { type: "image/jpeg" });
}

export async function importUserData(value: unknown): Promise<Record<TableName, { imported: number; skipped: number }>> {
  if (!isRecord(value)) throw new Error("Choose a valid Afterlog JSON export.");
  const client = requireSupabase();
  const userId = await currentUserId();
  const result: Record<TableName, { imported: number; skipped: number }> = {
    performers: { imported: 0, skipped: 0 },
    studios: { imported: 0, skipped: 0 },
    scenes: { imported: 0, skipped: 0 },
    sessions: { imported: 0, skipped: 0 },
    ratings: { imported: 0, skipped: 0 },
    screenshots: { imported: 0, skipped: 0 }
  };

  for (const table of ["performers", "studios", "scenes", "sessions", "ratings"] as const) {
    const rows = value[table];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) throw new Error(`The ${table} export must be a list.`);
    for (const record of rows) {
      const row = importRow(table, record);
      const { data: existing, error: lookupError } = await client
        .from(table)
        .select("id")
        .eq("id", String(row.id))
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (existing) {
        result[table].skipped += 1;
        continue;
      }
      const { error } = await client.from(table).insert({
        ...toDatabaseRecord(row),
        user_id: userId
      });
      if (error) throw new Error(`Could not import a ${table} record: ${error.message}`);
      result[table].imported += 1;
    }
  }

  const screenshotRows = value.screenshots;
  if (screenshotRows !== undefined) {
    if (!Array.isArray(screenshotRows)) throw new Error("The screenshots export must be a list.");
    for (const record of screenshotRows) {
      if (!isRecord(record) || typeof record.id !== "string" || !record.id.trim() || record.id.length > 200) {
        throw new Error("The screenshots export contains a record without a valid ID.");
      }
      const { data: existing, error: lookupError } = await client
        .from("screenshots")
        .select("id")
        .eq("id", record.id)
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (existing) {
        result.screenshots.skipped += 1;
        continue;
      }

      const sceneId = typeof record.sceneId === "string" ? record.sceneId : "";
      if (record.imageEncoding === "base64") {
        await uploadScreenshotBytes(
          decodeJpeg(record.imageBase64),
          sceneId,
          record.id,
          typeof record.createdAt === "string" ? record.createdAt : undefined
        );
      } else {
        const { error } = await client.from("screenshots").insert({
          id: record.id,
          user_id: userId,
          scene_id: sceneId,
          storage_path: typeof record.storagePath === "string" ? record.storagePath : "",
          storage_backend: "firebase",
          image_content_type: null,
          image_size_bytes: null,
          visible_people_count: null,
          description: "",
          confidence: "unknown",
          analysis_status: "disabled",
          ...(typeof record.createdAt === "string" ? { created_at: record.createdAt } : {})
        });
        if (error) throw new Error(`Could not import a legacy screenshot record: ${error.message}`);
      }
      result.screenshots.imported += 1;
    }

  }
  return result;
}
