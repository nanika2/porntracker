import { lookup as dnsLookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { onRequest } from "firebase-functions/v2/https";
import { getAuth } from "firebase-admin/auth";
import { extractSceneMetadata } from "./sceneMetadata.js";
import { isPageAllowedByRobots } from "./robotsPolicy.js";

const USER_AGENT = "AfterlogMetadataImporter/1.0";
const PAGE_LIMIT = 2 * 1024 * 1024;
const ROBOTS_LIMIT = 512 * 1024;
const MAX_REDIRECTS = 3;

class ImportFailure extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type HttpResult = {
  statusCode: number;
  contentType: string;
  location: string;
  body: Buffer;
};

function validateUrl(value: URL): URL {
  if (value.protocol !== "https:" || value.username || value.password || (value.port && value.port !== "443")) {
    throw new ImportFailure(400, "Use a public HTTPS page URL without sign-in credentials.");
  }
  const hostname = value.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname
    || isIP(hostname)
    || hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname.endsWith(".local")
    || hostname.endsWith(".internal")
    || hostname.endsWith(".test")
    || hostname.endsWith(".invalid")
  ) {
    throw new ImportFailure(400, "That address is not a supported public website.");
  }
  value.hash = "";
  return value;
}

async function resolvePublicHost(hostname: string): Promise<LookupAddress[]> {
  let addresses: LookupAddress[];
  try {
    addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ImportFailure(502, "The website host could not be resolved.");
  }
  if (!addresses.length || addresses.some(item => ipaddr.parse(item.address).range() !== "unicast")) {
    throw new ImportFailure(400, "The importer only connects to public website addresses.");
  }
  return addresses;
}

async function requestPublicHttps(url: URL, byteLimit: number): Promise<HttpResult> {
  const addresses = await resolvePublicHost(url.hostname);
  const pinned = addresses[0];
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (typeof options === "object" && options.all) {
      callback(null, [pinned]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };

  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, {
      method: "GET",
      agent: false,
      lookup,
      headers: {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.8",
        "Accept-Encoding": "identity"
      }
    }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > byteLimit) {
          request.destroy(new ImportFailure(413, "The public page is larger than the importer limit."));
          return;
        }
        chunks.push(buffer);
      });
      response.on("end", () => resolve({
        statusCode: response.statusCode || 0,
        contentType: response.headers["content-type"] || "",
        location: response.headers.location || "",
        body: Buffer.concat(chunks, size)
      }));
      response.on("error", reject);
    });
    request.setTimeout(10000, () => request.destroy(new ImportFailure(504, "The website took too long to respond.")));
    request.on("error", reject);
    request.end();
  });
}

async function getRobotsPolicy(pageUrl: URL): Promise<string | null> {
  let robotsUrl = new URL("/robots.txt", pageUrl.origin);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const result = await requestPublicHttps(robotsUrl, ROBOTS_LIMIT);
    if ([301, 302, 303, 307, 308].includes(result.statusCode) && result.location) {
      if (redirect === MAX_REDIRECTS) {
        throw new ImportFailure(502, "The website robots policy redirected too many times.");
      }
      robotsUrl = validateUrl(new URL(result.location, robotsUrl));
      continue;
    }
    if (result.statusCode === 404) return null;
    if (result.statusCode !== 200) {
      throw new ImportFailure(502, "The website robots policy could not be checked.");
    }
    return result.body.toString("utf8");
  }
  throw new ImportFailure(502, "The website robots policy could not be checked.");
}

async function fetchPage(url: URL): Promise<{ html: string; finalUrl: string }> {
  let currentUrl = validateUrl(url);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const robotsText = await getRobotsPolicy(currentUrl);
    if (robotsText !== null) {
      if (!isPageAllowedByRobots(new URL("/robots.txt", currentUrl.origin).toString(), currentUrl.toString(), robotsText)) {
        throw new ImportFailure(403, "This website’s robots policy does not allow importing this page.");
      }
    }

    const response = await requestPublicHttps(currentUrl, PAGE_LIMIT);
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.location) {
      if (redirect === MAX_REDIRECTS) {
        throw new ImportFailure(502, "The page redirected too many times.");
      }
      currentUrl = validateUrl(new URL(response.location, currentUrl));
      continue;
    }
    if (response.statusCode === 401 || response.statusCode === 403) {
      throw new ImportFailure(403, "This page is not publicly accessible.");
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ImportFailure(502, "The website did not return a public page.");
    }
    if (!/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(response.contentType)) {
      throw new ImportFailure(415, "The URL must point to a public HTML page.");
    }
    return { html: response.body.toString("utf8"), finalUrl: currentUrl.toString() };
  }
  throw new ImportFailure(502, "The page could not be loaded.");
}

export const importSceneMetadata = onRequest(
  { region: "asia-south1", timeoutSeconds: 45, memory: "512MiB", maxInstances: 5, cors: false },
  async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.status(status).set("Content-Type", "application/json").send(JSON.stringify(body));
    };
    if (req.method !== "POST") return send(405, { error: "POST required." });
    try {
      const authHeader = req.headers.authorization || "";
      if (!authHeader.startsWith("Bearer ")) return send(401, { error: "Authentication required." });
      try {
        await getAuth().verifyIdToken(authHeader.slice(7));
      } catch {
        return send(401, { error: "Authentication expired. Sign in again and retry." });
      }

      const page = req.body && typeof req.body === "object" ? req.body.url : null;
      if (typeof page !== "string" || page.length > 2048) {
        return send(400, { error: "Provide a public HTTPS page URL (maximum 2048 characters)." });
      }

      const { html, finalUrl } = await fetchPage(validateUrl(new URL(page)));
      const metadata = extractSceneMetadata(html, finalUrl);
      if (!metadata.title) return send(422, { error: "No scene title was found in the public page metadata." });
      return send(200, metadata);
    } catch (error) {
      if (error instanceof ImportFailure) return send(error.status, { error: error.message });
      if (error instanceof TypeError) return send(400, { error: "Enter a valid public HTTPS page URL." });
      return send(502, { error: "The public page could not be imported." });
    }
  }
);
