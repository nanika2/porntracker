import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { createClient } from "@supabase/supabase-js";
import ipaddr from "ipaddr.js";
import robotsParser from "robots-parser";
import type { VercelRequest, VercelResponse } from "@vercel/node";

const USER_AGENT = "AfterlogMetadataBot/1.0 (+public-text-metadata-only)";
const PAGE_LIMIT = 2 * 1024 * 1024;
const ROBOTS_LIMIT = 512 * 1024;

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

type ImportedPerformer = { name: string; aliases: string; profileUrl: string; performerType?: "female" | "male" | "other" | "unknown" };
type ImportedStudio = { name: string; website: string };
type ImportedSceneMetadata = {
  title: string;
  releaseDate: string;
  durationSeconds: number | null;
  director: string;
  studio: ImportedStudio | null;
  performers: ImportedPerformer[];
  tags: string[];
};

function reply(response: VercelResponse, status: number, body: Record<string, unknown>) {
  response.setHeader("Cache-Control", "no-store");
  response.status(status).json(body);
}

function validatePublicHttpsUrl(raw: unknown): URL {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) {
    throw new RequestError("Enter a valid public HTTPS URL (max 2048 characters).", 400);
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new RequestError("Enter a valid public HTTPS URL.", 400);
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || (url.port && url.port !== "443")
    || !hostname.includes(".")
    || isIP(hostname.replace(/^\[|\]$/g, ""))
    || hostname === "localhost"
    || [".localhost", ".local", ".internal", ".test", ".invalid"].some(s => hostname.endsWith(s))
  ) {
    throw new RequestError("Only public HTTPS URLs without credentials or custom ports are supported.", 400);
  }
  url.hash = "";
  return url;
}

async function resolvePublicHost(hostname: string) {
  let addresses;
  try {
    addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new RequestError("The website host could not be resolved.", 502);
  }
  if (!addresses.length || addresses.some(item => ipaddr.parse(item.address).range() !== "unicast")) {
    throw new RequestError("Only public website addresses are permitted.", 400);
  }
  return addresses[0];
}

async function requestPublicHttps(url: URL, byteLimit: number, accept = "text/html,application/xhtml+xml,text/plain;q=0.8") {
  const pinned = await resolvePublicHost(url.hostname);
  return new Promise<{ status: number; contentType: string; location: string; body: Buffer }>((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = httpsRequest(url, {
      method: "GET",
      agent: false,
      lookup: (_hostname, options, callback) => {
        if (typeof options === "object" && options.all) {
          callback(null, [pinned]);
          return;
        }
        callback(null, pinned.address, pinned.family);
      },
      headers: {
        "User-Agent": USER_AGENT,
        Accept: accept,
        "Accept-Encoding": "identity",
      },
    }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      const contentLength = Number(res.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > byteLimit) {
        req.destroy(new RequestError("The remote page exceeds the 2 MiB size limit.", 413));
        return;
      }
      res.on("data", chunk => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > byteLimit) {
          req.destroy(new RequestError("The remote page exceeds the 2 MiB size limit.", 413));
          return;
        }
        chunks.push(bytes);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        resolve({
          status: res.statusCode || 0,
          contentType: String(res.headers["content-type"] || ""),
          location: String(res.headers.location || ""),
          body: Buffer.concat(chunks, size),
        });
      });
      res.on("error", fail);
    });
    req.setTimeout(12000, () => req.destroy(new RequestError("The remote website timed out.", 504)));
    req.on("error", fail);
    req.end();
  });
}

function cleanText(value: unknown, limit = 300): string {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function textValue(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(textValue).find(Boolean) || "";
  if (isObject(v)) return textValue(v.name);
  return "";
}

function collectObjects(value: unknown, out: Record<string, unknown>[], depth = 0) {
  if (depth > 8 || out.length >= 300) return;
  if (Array.isArray(value)) {
    for (const item of value) collectObjects(item, out, depth + 1);
  } else if (isObject(value)) {
    out.push(value);
    for (const item of Object.values(value)) collectObjects(item, out, depth + 1);
  }
}

function parseDate(raw: string): string {
  const match = raw.match(/(\d{4}-\d{2}-\d{2})/);
  if (!match) return "";
  const d = new Date(`${match[1]}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === match[1] ? match[1] : "";
}

function parseDuration(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 0 && raw <= 86400 ? Math.round(raw) : null;
  }
  const text = textValue(raw);
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const s = Number(text);
    return s > 0 && s <= 86400 ? Math.round(s) : null;
  }
  const iso = text.match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (iso) {
    const s = Number(iso[1] || 0) * 86400 + Number(iso[2] || 0) * 3600 + Number(iso[3] || 0) * 60 + Number(iso[4] || 0);
    return s > 0 && s <= 86400 ? Math.round(s) : null;
  }
  const clock = text.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (clock) {
    const s = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    return s > 0 && s <= 86400 ? s : null;
  }
  return null;
}

function safeLink(raw: unknown, baseUrl: string): string {
  const candidate = textValue(raw);
  if (!candidate) return "";
  try {
    const u = new URL(candidate, baseUrl);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password) return "";
    return u.toString().slice(0, 2048);
  } catch {
    return "";
  }
}

function inferHintFromUrl(pageUrl: string): { title: string; studio: ImportedStudio | null } {
  try {
    const u = new URL(pageUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const knownStudios: Record<string, string> = {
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
    const studioName = knownStudios[host] || "";
    const segments = u.pathname.split("/").filter(Boolean);
    const lastSeg = segments[segments.length - 1] || "";
    const cleanSlug = lastSeg
      .replace(/\.(html?|php|aspx)$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, c => c.toUpperCase())
      .trim();
    const title = cleanSlug.length >= 2 && !/^\d+$/.test(cleanSlug) ? cleanSlug : "";
    return {
      title,
      studio: studioName ? { name: studioName, website: u.origin } : null,
    };
  } catch {
    return { title: "", studio: null };
  }
}

function genderToType(raw: unknown): "female" | "male" | "other" | "unknown" {
  const s = textValue(raw).toLowerCase();
  if (s === "male" || s === "m" || s.endsWith("/male")) return "male";
  if (s === "female" || s === "f" || s.endsWith("/female")) return "female";
  return "unknown";
}

function extractSceneMetadata(html: string, pageUrl: string): ImportedSceneMetadata {
  const meta = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const prop = tag.match(/\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const content = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const key = (prop?.[1] ?? prop?.[2] ?? "").toLowerCase();
    const val = cleanText(content?.[1] ?? content?.[2] ?? "", 500);
    if (key && val && !meta.has(key)) meta.set(key, val);
  }

  const titleTag = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] || "";
  const objects: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {
      collectObjects(JSON.parse(m[1]), objects);
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }
  // Also scan Next.js __NEXT_DATA__ JSON for sites like Deeper/Vixen/Tushy/Blacked
  const nextDataMatch = html.match(/<script\b[^>]*id\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script\s*>/i);
  if (nextDataMatch?.[1]) {
    try {
      collectObjects(JSON.parse(nextDataMatch[1]), objects);
    } catch {
      // Ignore invalid __NEXT_DATA__
    }
  }

  const video = objects.find(obj => {
    const t = obj["@type"];
    const list = Array.isArray(t) ? t : [t];
    return list.some(item => typeof item === "string" && ["VideoObject", "Movie", "CreativeWork"].includes(item));
  });
  const nextVideo = objects.find(obj =>
    typeof obj.title === "string" && (Array.isArray(obj.models) || Array.isArray(obj.modelsSlugged) || typeof obj.releaseDate === "string")
  );
  const structured = video || nextVideo || objects[0] || {};
  const urlHint = inferHintFromUrl(pageUrl);

  const rawTitle = cleanText(
    textValue(structured.name)
      || textValue(structured.title)
      || meta.get("og:title")
      || meta.get("twitter:title")
      || titleTag
      || urlHint.title,
    300
  );
  const title = rawTitle.replace(/\s*[-|–—]\s*(?:Deeper|Vixen|Blacked(?:\s*Raw)?|Tushy(?:\s*Raw)?|Slayed|NaughtyBlog|Data18|SxyPrn).*$/i, "").trim() || rawTitle;

  const releaseDate = parseDate(
    textValue(structured.uploadDate)
      || textValue(structured.datePublished)
      || textValue(structured.releaseDate)
      || meta.get("video:release_date")
      || meta.get("article:published_time")
      || ""
  );
  const durationSeconds = parseDuration(
    structured.duration ?? structured.runLength ?? meta.get("video:duration")
  );

  const rawDirector = structured.director ?? structured.directors;
  const directorMatch = html.match(/Director\s*[:\-–]\s*(?:<[^>]+>\s*)*([A-Za-z][A-Za-z .'-]{1,80})/i);
  const director = cleanText(textValue(rawDirector) || directorMatch?.[1] || "", 180);

  const studioObj = structured.productionCompany ?? structured.publisher ?? structured.site;
  const studioName = cleanText(textValue(studioObj) || meta.get("og:site_name") || urlHint.studio?.name || "", 180);
  const studio: ImportedStudio | null = studioName
    ? { name: studioName, website: isObject(studioObj) ? safeLink(studioObj.url, pageUrl) || new URL(pageUrl).origin : new URL(pageUrl).origin }
    : urlHint.studio;

  const rawActors = structured.actor ?? structured.performer ?? structured.models ?? structured.modelsSlugged;
  const actorList = Array.isArray(rawActors) ? rawActors : rawActors ? [rawActors] : [];
  const performersMap = new Map<string, ImportedPerformer>();
  for (const item of actorList) {
    const name = cleanText(textValue(item), 180);
    if (!name) continue;
    const key = name.toLowerCase();
    if (!performersMap.has(key)) {
      const altRaw = isObject(item) ? item.alternateName : undefined;
      const aliases = Array.isArray(altRaw)
        ? altRaw.map(a => cleanText(a, 80)).filter(Boolean).join(", ")
        : cleanText(altRaw, 200);
      const performerType = isObject(item) ? genderToType(item.gender ?? item.sex) : "unknown";
      performersMap.set(key, {
        name,
        aliases,
        profileUrl: isObject(item) ? safeLink(item.url, pageUrl) : "",
        performerType,
      });
    }
    if (performersMap.size >= 40) break;
  }

  const rawTags = structured.genre ?? structured.keywords ?? structured.categories ?? structured.tags ?? meta.get("keywords") ?? "";
  const tagItems = Array.isArray(rawTags) ? rawTags.map(textValue) : textValue(rawTags).split(",");
  const tags = [...new Set(tagItems.map(t => cleanText(t, 60)).filter(Boolean))].slice(0, 30);

  return {
    title,
    releaseDate,
    durationSeconds,
    director,
    studio,
    performers: [...performersMap.values()],
    tags,
  };
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    reply(response, 405, { error: "Method not allowed." });
    return;
  }

  const authHeader = request.headers.authorization;
  const token = typeof authHeader === "string" && authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token) {
    reply(response, 401, { error: "Sign in before fetching scene metadata." });
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    reply(response, 500, { error: "Supabase is not configured on the server." });
    return;
  }

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: authData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !authData.user) {
      reply(response, 401, { error: "Your sign-in has expired. Sign in again and retry." });
      return;
    }

    const body = isObject(request.body) ? request.body : {};
    const url = validatePublicHttpsUrl(body.url);

    // Check robots.txt politely
    const robotsUrl = new URL("/robots.txt", url.origin);
    const robotsRes = await requestPublicHttps(robotsUrl, ROBOTS_LIMIT, "text/plain");
    if (robotsRes.status === 200) {
      const allowed = robotsParser(robotsUrl.href, robotsRes.body.toString("utf8")).isAllowed(url.href, USER_AGENT) !== false;
      if (!allowed) {
        throw new RequestError("This URL is disallowed by the website's robots.txt. Paste the details manually below instead.", 403);
      }
    }

    const pageRes = await requestPublicHttps(url, PAGE_LIMIT);
    if ([401, 403, 429, 503].includes(pageRes.status)) {
      throw new RequestError(`The website blocked automated fetching (HTTP ${pageRes.status}). Copy & paste the scene details below instead.`, 403);
    }
    if (pageRes.status < 200 || pageRes.status >= 300) {
      throw new RequestError(`The website returned HTTP ${pageRes.status}.`, 502);
    }
    if (!/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(pageRes.contentType)) {
      throw new RequestError("The URL must point to a public HTML page.", 415);
    }

    const html = pageRes.body.toString("utf8");
    if (/cf-browser-verification|cf-chl-|just a moment\.\.\.|verify you are human/i.test(html.slice(0, 32768))) {
      throw new RequestError("The website presented a bot check. Copy & paste the scene details below instead.", 403);
    }

    const metadata = extractSceneMetadata(html, url.href);
    if (!metadata.title) {
      throw new RequestError("No scene title was found in the page's public metadata.", 422);
    }

    reply(response, 200, metadata);
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 502;
    const message = error instanceof Error ? error.message : "Could not fetch scene metadata.";
    reply(response, status, { error: message });
  }
}
