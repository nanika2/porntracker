import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getStorage } from "firebase-admin/storage";
export { importSceneMetadata } from "./sceneImporter.js";

initializeApp();
const visionApiKey = defineSecret("VISION_API_KEY");

function send(res: any, status: number, body: unknown) {
  res.status(status).set("Content-Type", "application/json").send(JSON.stringify(body));
}

export const analyzeScreenshot = onRequest(
  { region: "asia-south1", secrets: [visionApiKey], cors: false, timeoutSeconds: 60, memory: "512MiB" },
  async (req, res) => {
    if (req.method !== "POST") return send(res, 405, { error: "POST required" });
    try {
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) return send(res, 401, { error: "Authentication required" });
      const token = authHeader.slice(7);
      const decoded = await getAuth().verifyIdToken(token);
      const { storagePath, contentType } = req.body || {};
      if (typeof storagePath !== "string" || !storagePath.startsWith(`users/${decoded.uid}/screenshots/`)) {
        return send(res, 403, { error: "Invalid screenshot path" });
      }
      if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        return send(res, 400, { error: "Unsupported image type" });
      }
      const bucket = getStorage().bucket();
      const file = bucket.file(storagePath);
      const [exists] = await file.exists();
      if (!exists) return send(res, 404, { error: "Image not found" });
      const [metadata] = await file.getMetadata();
      if (Number(metadata.size || 0) > 12 * 1024 * 1024) return send(res, 413, { error: "Image too large" });
      if (metadata.contentType !== contentType) return send(res, 400, { error: "Image content type mismatch" });
      const [bytes] = await file.download();
      const base64 = bytes.toString("base64");
      const key = visionApiKey.value();
      if (!key) return send(res, 503, { error: "Vision API is not configured" });

      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [{
            role: "user",
            content: [
              {
                type: "text",
                text: "Return JSON with visible_people_count (integer or null), broad_non_explicit_visual_description (brief neutral description of setting, clothing, framing and composition), visible_text (array), confidence (low/medium/high). Do not identify people, infer identity or age, estimate body measurements, or describe explicit sexual acts or intimate anatomy. If uncertain, return null."
              },
              { type: "image_url", image_url: { url: `data:${contentType};base64,${base64}` } }
            ]
          }]
        })
      });
      if (!response.ok) {
        const detail = await response.text();
        console.error("Vision provider error", response.status, detail.slice(0, 500));
        return send(res, 502, { error: "Vision provider request failed" });
      }
      const result: any = await response.json();
      const content = result.choices?.[0]?.message?.content;
      if (typeof content !== "string") return send(res, 502, { error: "Invalid vision response" });
      let parsed: any;
      try { parsed = JSON.parse(content); } catch { return send(res, 502, { error: "Could not parse vision response" }); }
      return send(res, 200, {
        visiblePeopleCount: Number.isInteger(parsed.visible_people_count) ? parsed.visible_people_count : null,
        description: String(parsed.broad_non_explicit_visual_description || "").slice(0, 1200),
        visibleText: Array.isArray(parsed.visible_text) ? parsed.visible_text.slice(0, 20).map((x: unknown) => String(x).slice(0, 200)) : [],
        confidence: ["low", "medium", "high"].includes(parsed.confidence) ? parsed.confidence : "low"
      });
    } catch (error) {
      console.error("Screenshot analysis failed", error);
      return send(res, 500, { error: "Screenshot analysis failed" });
    }
  }
);
