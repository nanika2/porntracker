import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";
import ipaddr from "ipaddr.js";
import robotsParser from "robots-parser";

const HOST = "127.0.0.1";
const PORT = 4174;
const USER_AGENT = "AfterlogLocalImporter/1.0";
const PAGE_LIMIT = 2 * 1024 * 1024;
const ROBOTS_LIMIT = 512 * 1024;
const SCENE_SEARCH_DOMAINS = ["naughtyblog.st"];
const PERFORMER_SEARCH_DOMAINS = ["babepedia.com"];

export class ImportFailure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function validatePublicHttpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048) {
    throw new ImportFailure(400, "Enter a URL no longer than 2048 characters.");
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ImportFailure(400, "Enter a valid public HTTPS URL.");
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
    || [".localhost", ".local", ".internal", ".test", ".invalid"].some(suffix => hostname.endsWith(suffix))
  ) {
    throw new ImportFailure(400, "Only public HTTPS pages without credentials or custom ports can be imported.");
  }
  url.hash = "";
  return url;
}

export function robotsAllowsPage(robotsUrl, pageUrl, robotsText) {
  return robotsParser(robotsUrl, robotsText).isAllowed(pageUrl, USER_AGENT) !== false;
}

function cleanHtmlText(value, limit = 500) {
  return String(value)
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function escapedPattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function resolvePublicHost(hostname) {
  let addresses;
  try {
    addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ImportFailure(502, "The website host could not be resolved.");
  }
  if (!addresses.length || addresses.some(item => ipaddr.parse(item.address).range() !== "unicast")) {
    throw new ImportFailure(400, "The importer only connects to public website addresses.");
  }
  return addresses[0];
}

async function requestPublicHttps(url, byteLimit, headers = {}) {
  const pinned = await resolvePublicHost(url.hostname);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const request = httpsRequest(url, {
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
        Accept: "text/html,application/xhtml+xml,text/plain,application/json",
        "Accept-Encoding": "identity",
        ...headers
      }
    }, response => {
      const chunks = [];
      let size = 0;
      const contentLength = Number(response.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > byteLimit) {
        request.destroy(new ImportFailure(413, "The remote response exceeds the importer size limit."));
        return;
      }
      response.on("data", chunk => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > byteLimit) {
          request.destroy(new ImportFailure(413, "The remote response exceeds the importer size limit."));
          return;
        }
        chunks.push(bytes);
      });
      response.on("end", () => {
        if (settled) return;
        settled = true;
        resolve({
          status: response.statusCode || 0,
          contentType: String(response.headers["content-type"] || ""),
          location: String(response.headers.location || ""),
          body: Buffer.concat(chunks, size)
        });
      });
      response.on("error", fail);
    });
    request.setTimeout(15000, () => request.destroy(new ImportFailure(504, "The remote website timed out.")));
    request.on("error", fail);
    request.end();
  });
}

async function fetchRobots(url) {
  const robotsUrl = new URL("/robots.txt", url.origin);
  const response = await requestPublicHttps(robotsUrl, ROBOTS_LIMIT, { Accept: "text/plain" });
  if ([404, 410].includes(response.status)) return "";
  if (response.status !== 200) {
    throw new ImportFailure(502, "The website's robots.txt could not be verified; import stopped.");
  }
  return response.body.toString("utf8");
}

async function requireRobotsPermission(url) {
  const robotsUrl = new URL("/robots.txt", url.origin);
  const robotsText = await fetchRobots(url);
  if (!robotsAllowsPage(robotsUrl.href, url.href, robotsText)) {
    throw new ImportFailure(403, "This URL is disallowed by the website's robots.txt.");
  }
}

async function fetchPublicHtml(value) {
  const url = validatePublicHttpsUrl(value);
  await requireRobotsPermission(url);
  const response = await requestPublicHttps(url, PAGE_LIMIT);
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    throw new ImportFailure(403, "The page redirected. Use its final public HTTPS URL instead.");
  }
  if ([401, 403].includes(response.status)) {
    throw new ImportFailure(403, "This page is not publicly accessible; sign-in and access blocks are not bypassed.");
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ImportFailure(502, "The website did not return an accessible public page.");
  }
  if (!/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(response.contentType)) {
    throw new ImportFailure(415, "The URL must point to a public HTML page.");
  }
  return { html: response.body.toString("utf8"), pageUrl: url.href };
}

export async function importPublicPage(value) {
  return fetchPublicHtml(value);
}

export async function searchWeb(
  query,
  apiKey = process.env.LANGSEARCH_KEY,
  fetcher = fetch,
  includeDomains = []
) {
  if (typeof query !== "string" || !query.trim() || query.length > 200) {
    throw new ImportFailure(400, "Enter a web search up to 200 characters.");
  }
  if (!apiKey || !apiKey.trim()) {
    throw new ImportFailure(503, "Set LANGSEARCH_KEY in the local scraper environment to enable web search.");
  }
  let response;
  try {
    const searchBody = { query: query.trim(), count: 8 };
    if (includeDomains.length) searchBody.includeDomains = includeDomains;
    response = await fetcher("https://api.langsearch.com/v1/web-search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(searchBody),
      signal: AbortSignal.timeout(30000)
    });
  } catch {
    throw new ImportFailure(502, "LangSearch could not be reached.");
  }
  if (response.status === 401 || response.status === 403) {
    throw new ImportFailure(502, "LangSearch rejected the API key. Check LANGSEARCH_KEY.");
  }
  if (response.status === 429) {
    throw new ImportFailure(429, "LangSearch request limit reached. Try again later.");
  }
  if (!response.ok) {
    throw new ImportFailure(502, `LangSearch returned HTTP ${response.status}.`);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new ImportFailure(502, "LangSearch returned invalid JSON.");
  }
  const values = body?.data?.webPages?.value;
  if (!Array.isArray(values)) {
    throw new ImportFailure(502, "LangSearch returned an invalid results shape.");
  }
  const results = [];
  const seenUrls = new Set();
  for (const value of values) {
    if (!value || typeof value !== "object" || typeof value.url !== "string") continue;
    let url;
    try {
      url = validatePublicHttpsUrl(value.url);
    } catch {
      continue;
    }
    if (seenUrls.has(url.href)) continue;
    seenUrls.add(url.href);
    results.push({
      title: cleanHtmlText(typeof value.name === "string" ? value.name : "", 300),
      url: url.href
    });
  }
  return results;
}

function htmlAttribute(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return cleanHtmlText(match?.[1] ?? match?.[2] ?? match?.[3] ?? "", 1000);
}

function htmlText(html, tag) {
  const match = html.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, "i"));
  return cleanHtmlText(match?.[1] || "", 300);
}

function collectStructuredObjects(value, objects, depth = 0) {
  if (depth > 8 || objects.length >= 500) return;
  if (Array.isArray(value)) {
    for (const item of value) collectStructuredObjects(item, objects, depth + 1);
    return;
  }
  if (!value || typeof value !== "object") return;
  objects.push(value);
  for (const item of Object.values(value)) collectStructuredObjects(item, objects, depth + 1);
}

export function extractPerformerMetadata(html, pageUrl, requestedName) {
  const metadata = new Map();
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (htmlAttribute(match[0], "property") || htmlAttribute(match[0], "name")).toLowerCase();
    const content = htmlAttribute(match[0], "content");
    if (key && content && !metadata.has(key)) metadata.set(key, content);
  }
  const title = metadata.get("og:title") || metadata.get("twitter:title") || htmlText(html, "title");
  const heading = htmlText(html, "h1");
  const pageText = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .slice(0, 500000);
  const namePattern = new RegExp(escapedPattern(requestedName), "i");
  if (!namePattern.test(title) && !namePattern.test(heading) && !namePattern.test(pageText)) {
    throw new ImportFailure(422, "The selected page did not contain the searched performer name.");
  }

  const objects = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    try {
      collectStructuredObjects(JSON.parse(match[1]), objects);
    } catch {
      // Invalid structured data is ignored; page title and headings remain usable.
    }
  }
  const requested = requestedName.trim().toLocaleLowerCase();
  const aliases = new Set();
  for (const object of objects) {
    if (typeof object.name !== "string" || object.name.trim().toLocaleLowerCase() !== requested) continue;
    const alternatives = Array.isArray(object.alternateName) ? object.alternateName : [object.alternateName];
    for (const alternative of alternatives) {
      if (typeof alternative === "string" && alternative.trim()
        && alternative.trim().toLocaleLowerCase() !== requested) {
        aliases.add(cleanHtmlText(alternative, 180));
      }
    }
  }
  const url = validatePublicHttpsUrl(pageUrl);
  return {
    name: requestedName.trim().slice(0, 180),
    aliases: [...aliases].slice(0, 20).join(", "),
    profileUrl: url.href,
    notes: `Public profile checked: ${url.hostname}${url.pathname}. Aliases are taken only from structured profile metadata.`
  };
}

export async function importPerformerProfile(name, pageUrl) {
  if (typeof name !== "string" || !name.trim() || name.length > 180) {
    throw new ImportFailure(400, "Enter a performer name up to 180 characters.");
  }
  const page = await fetchPublicHtml(pageUrl);
  return extractPerformerMetadata(page.html, page.pageUrl, name.trim());
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) throw new ImportFailure(413, "The local scraper request is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ImportFailure(400, "The local scraper received invalid JSON.");
  }
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

function allowedOrigins() {
  const configured = process.env.AFTERLOG_ALLOWED_ORIGINS
    || "http://localhost:5173,http://127.0.0.1:5173";
  return new Set(configured.split(",").map(origin => origin.trim()).filter(Boolean));
}

export function createLocalImporterServer({ token, langSearchKey = process.env.LANGSEARCH_KEY } = {}) {
  if (!token || typeof token !== "string") throw new Error("A local importer access token is required.");
  const origins = allowedOrigins();
  return createServer(async (request, response) => {
    try {
      if (!["127.0.0.1:4174", "localhost:4174"].includes(request.headers.host || "")) {
        sendJson(response, 421, { error: "The local scraper only accepts loopback requests." });
        return;
      }
      const origin = request.headers.origin || "";
      const appOrigin = origin || request.headers["x-afterlog-app-origin"] || "";
      if (!appOrigin || !origins.has(appOrigin)) {
        const displayOrigin = appOrigin.slice(0, 256) || "(missing Origin header and X-Afterlog-App-Origin)";
        sendJson(response, 403, {
          error: `App origin ${displayOrigin} is not allowed. Add that exact origin to AFTERLOG_ALLOWED_ORIGINS and restart the local scraper.`
        });
        return;
      }
      response.setHeader("Access-Control-Allow-Origin", appOrigin);
      response.setHeader("Vary", "Origin");
      if (request.headers["access-control-request-private-network"] === "true") {
        response.setHeader("Access-Control-Allow-Private-Network", "true");
      }
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Afterlog-App-Origin",
          "Access-Control-Max-Age": "300"
        });
        response.end();
        return;
      }
      if (request.method !== "POST") {
        sendJson(response, 405, { error: "POST required." });
        return;
      }
      const authorization = request.headers.authorization || "";
      const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      const supplied = Buffer.from(suppliedToken);
      const expected = Buffer.from(token);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        sendJson(response, 401, { error: "Enter the current local scraper access token." });
        return;
      }
      const body = await readJsonBody(request);
      const route = new URL(request.url || "/", "http://127.0.0.1").pathname;
      if (route === "/import-page") {
        sendJson(response, 200, await importPublicPage(body.url));
      } else if (route === "/search-web") {
        sendJson(response, 200, {
          results: await searchWeb(body.query, langSearchKey, fetch, SCENE_SEARCH_DOMAINS)
        });
      } else if (route === "/search-performer") {
        if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 180) {
          throw new ImportFailure(400, "Enter a performer name up to 180 characters.");
        }
        sendJson(response, 200, {
          results: await searchWeb(
            `${body.name.trim()} performer profile`,
            langSearchKey,
            fetch,
            PERFORMER_SEARCH_DOMAINS
          )
        });
      } else if (route === "/import-performer") {
        sendJson(response, 200, await importPerformerProfile(body.name, body.url));
      } else {
        sendJson(response, 404, { error: "Unknown local scraper route." });
      }
    } catch (error) {
      const status = error instanceof ImportFailure ? error.status : 502;
      const message = error instanceof Error ? error.message : "The local scraper request failed.";
      sendJson(response, status, { error: message });
    }
  });
}

export function startLocalImporter() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const token = randomBytes(32).toString("base64url");
  const server = createLocalImporterServer({ token });
  server.listen(PORT, HOST, () => {
    const origins = [...allowedOrigins()];
    console.log(`Afterlog local scraper listening at http://${HOST}:${PORT}`);
    console.log(`Allowed app origins: ${origins.join(", ")}`);
    console.log(`Local access token (keep private): ${token}`);
    if (!process.env.LANGSEARCH_KEY) {
      console.log("Web search is disabled until LANGSEARCH_KEY is set in the local .env or process environment.");
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startLocalImporter();
}
