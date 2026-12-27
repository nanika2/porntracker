import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";

const MAX_SCREENSHOT_BYTES = 800 * 1024;
const SCREENSHOT_BUCKET = "afterlog-screenshots";

export const config = { api: { bodyParser: false } };

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function readImage(request: VercelRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_SCREENSHOT_BYTES) {
      throw new RequestError("Screenshot must be no larger than 800 KiB.", 413);
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

function reply(response: VercelResponse, status: number, body: Record<string, unknown>) {
  response.setHeader("Cache-Control", "no-store");
  response.status(status).json(body);
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    reply(response, 405, { error: "Method not allowed." });
    return;
  }

  const authorization = request.headers.authorization;
  const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  if (!token) {
    reply(response, 401, { error: "Sign in before uploading a screenshot." });
    return;
  }

  const contentType = request.headers["content-type"];
  if (typeof contentType !== "string" || contentType.split(";")[0].trim().toLowerCase() !== "image/jpeg") {
    reply(response, 415, { error: "Only JPEG screenshots are accepted." });
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    reply(response, 500, { error: "Screenshot upload is not configured on the server." });
    return;
  }

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } }
    });
    const { data: authData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !authData.user) {
      reply(response, 401, { error: "Your sign-in has expired. Sign in again and retry." });
      return;
    }

    const sceneIdHeader = request.headers["x-afterlog-scene-id"];
    if (sceneIdHeader !== undefined && typeof sceneIdHeader !== "string") {
      throw new RequestError("The selected scene ID is invalid.", 400);
    }
    const sceneId = typeof sceneIdHeader === "string" ? sceneIdHeader : "";
    if (sceneId) {
      const { data: scene, error: sceneError } = await userClient
        .from("scenes")
        .select("id")
        .eq("id", sceneId)
        .maybeSingle();
      if (sceneError) throw sceneError;
      if (!scene) throw new RequestError("The selected scene is not in your account.", 400);
    }

    const performerIdHeader = request.headers["x-afterlog-performer-id"];
    const performerId = typeof performerIdHeader === "string" ? performerIdHeader : "";
    if (performerId) {
      const { data: perf, error: perfError } = await userClient
        .from("performers")
        .select("id")
        .eq("id", performerId)
        .maybeSingle();
      if (perfError) throw perfError;
      if (!perf) throw new RequestError("The selected performer is not in your account.", 400);
    }

    const ratingHeader = request.headers["x-afterlog-image-rating"];
    const imageRating = ratingHeader === "nude" ? "nude" : "sfw";

    const slotHeader = request.headers["x-afterlog-image-slot"];
    const allowedSlots = new Set(["", "full_body", "face", "tits", "ass", "pussy", "asshole"]);
    const imageSlot = typeof slotHeader === "string" && allowedSlots.has(slotHeader) ? slotHeader : "";

    const sessionIdHeader = request.headers["x-afterlog-session-id"];
    const sessionId = typeof sessionIdHeader === "string" ? sessionIdHeader.slice(0, 200) : "";

    const cummedHeader = request.headers["x-afterlog-cummed"];
    const cummed = cummedHeader === "true";

    const frameNoteHeader = request.headers["x-afterlog-frame-note"];
    let frameNote = "";
    if (typeof frameNoteHeader === "string") {
      try {
        frameNote = decodeURIComponent(frameNoteHeader).slice(0, 300);
      } catch {
        frameNote = frameNoteHeader.slice(0, 300);
      }
    }

    const image = await readImage(request);
    if (image.length < 3 || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) {
      throw new RequestError("The uploaded file is not a valid JPEG image.", 415);
    }

    const idHeader = request.headers["x-afterlog-screenshot-id"];
    const id = typeof idHeader === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(idHeader)
      ? idHeader
      : idHeader === undefined ? randomUUID() : "";
    if (!id) throw new RequestError("The screenshot ID is invalid.", 400);

    const createdAtHeader = request.headers["x-afterlog-created-at"];
    if (createdAtHeader !== undefined
      && (typeof createdAtHeader !== "string" || Number.isNaN(Date.parse(createdAtHeader)))) {
      throw new RequestError("The screenshot date is invalid.", 400);
    }
    const createdAt = typeof createdAtHeader === "string"
      ? new Date(createdAtHeader).toISOString()
      : undefined;
    const storagePath = `${authData.user.id}/${randomUUID()}.jpg`;
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { error: uploadError } = await admin.storage.from(SCREENSHOT_BUCKET).upload(storagePath, image, {
      contentType: "image/jpeg",
      upsert: false
    });
    if (uploadError) throw uploadError;

    const { data: screenshot, error: insertError } = await admin.from("screenshots").insert({
      id,
      user_id: authData.user.id,
      scene_id: sceneId,
      session_id: sessionId,
      frame_note: frameNote,
      cummed,
      performer_id: performerId,
      image_rating: imageRating,
      image_slot: imageSlot,
      storage_path: storagePath,
      storage_backend: "supabase",
      image_content_type: "image/jpeg",
      image_size_bytes: image.length,
      visible_people_count: null,
      description: "",
      confidence: "unknown",
      analysis_status: "disabled",
      ...(createdAt ? { created_at: createdAt } : {})
    }).select("*").single();

    if (insertError) {
      const { error: cleanupError } = await admin.storage.from(SCREENSHOT_BUCKET).remove([storagePath]);
      if (cleanupError) {
        throw new Error(`Screenshot record creation failed and its uploaded image could not be removed: ${cleanupError.message}`);
      }
      throw insertError;
    }

    reply(response, 201, { screenshot });
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Screenshot upload failed.";
    reply(response, status, { error: message });
  }
}
