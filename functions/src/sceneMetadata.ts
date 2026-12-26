import { parse, type DefaultTreeAdapterTypes } from "parse5";

type JsonObject = Record<string, unknown>;
type HtmlNode = DefaultTreeAdapterTypes.Node;
type HtmlElement = DefaultTreeAdapterTypes.Element;
export type ImportedPerformer = { name: string; aliases: string; profileUrl: string };
export type ImportedStudio = { name: string; website: string };
export type ImportedSceneMetadata = {
  title: string;
  releaseDate: string;
  durationSeconds: number | null;
  studio: ImportedStudio | null;
  performers: ImportedPerformer[];
  tags: string[];
};

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textValue).find(Boolean) || "";
  if (isObject(value)) return textValue(value.name);
  return "";
}

function cleanText(value: string, limit: number): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

function collectObjects(value: unknown, objects: JsonObject[], depth = 0): void {
  if (depth > 8 || objects.length >= 500) return;
  if (Array.isArray(value)) {
    for (const item of value) collectObjects(item, objects, depth + 1);
    return;
  }
  if (!isObject(value)) return;
  objects.push(value);
  for (const item of Object.values(value)) collectObjects(item, objects, depth + 1);
}

function schemaType(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  return [];
}

function isElement(node: HtmlNode): node is HtmlElement {
  return "tagName" in node;
}

function attribute(element: HtmlElement, name: string): string {
  return element.attrs.find(item => item.name.toLowerCase() === name)?.value || "";
}

function nodeText(node: HtmlNode): string {
  if ("value" in node) return node.value;
  if ("childNodes" in node) return node.childNodes.map(nodeText).join("");
  return "";
}

function visit(node: HtmlNode, callback: (element: HtmlElement) => void): void {
  if (isElement(node)) callback(node);
  if ("childNodes" in node) {
    for (const child of node.childNodes) visit(child, callback);
  }
  if (node.nodeName === "template" && "content" in node) {
    for (const child of node.content.childNodes) visit(child, callback);
  }
}

function safeLink(value: unknown, baseUrl: string): string {
  const candidate = textValue(value);
  if (!candidate) return "";
  try {
    const url = new URL(candidate, baseUrl);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    return url.toString().slice(0, 2048);
  } catch {
    return "";
  }
}

function dateValue(value: string): string {
  const match = value.match(/(\d{4}-\d{2}-\d{2})/);
  if (!match) return "";
  const parsed = new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== match[1] ? "" : match[1];
}

function durationValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 0 && value <= 86400 ? Math.round(value) : null;
  }
  const raw = textValue(value);
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return seconds > 0 && seconds <= 86400 ? Math.round(seconds) : null;
  }
  const iso = raw.match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (iso) {
    const seconds = Number(iso[1] || 0) * 86400
      + Number(iso[2] || 0) * 3600
      + Number(iso[3] || 0) * 60
      + Number(iso[4] || 0);
    return seconds > 0 && seconds <= 86400 ? Math.round(seconds) : null;
  }
  const clock = raw.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (clock) {
    const seconds = Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    return seconds > 0 && seconds <= 86400 ? seconds : null;
  }
  return null;
}

function stringList(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.map(textValue).map(item => cleanText(item, 80)).filter(Boolean);
}

function performerList(value: unknown, baseUrl: string): ImportedPerformer[] {
  const values = Array.isArray(value) ? value : [value];
  const performers = new Map<string, ImportedPerformer>();
  for (const item of values) {
    const name = cleanText(textValue(item), 180);
    if (!name) continue;
    const profileUrl = isObject(item) ? safeLink(item.url, baseUrl) : "";
    const aliases = isObject(item) ? cleanText(stringList(item.alternateName).join(", "), 500) : "";
    const key = name.toLocaleLowerCase();
    if (!performers.has(key)) performers.set(key, { name, aliases, profileUrl });
    if (performers.size >= 40) break;
  }
  return [...performers.values()];
}

function studioValue(value: unknown, baseUrl: string): ImportedStudio | null {
  const name = cleanText(textValue(value), 180);
  if (!name) return null;
  return {
    name,
    website: isObject(value) ? safeLink(value.url, baseUrl) : ""
  };
}

export function extractSceneMetadata(html: string, pageUrl: string): ImportedSceneMetadata {
  const document = parse(html, { scriptingEnabled: false });
  const objects: JsonObject[] = [];
  const meta = new Map<string, string>();
  const scripts: string[] = [];
  let pageTitle = "";
  visit(document, element => {
    if (element.tagName === "script" && attribute(element, "type").toLowerCase() === "application/ld+json") {
      scripts.push(nodeText(element));
    } else if (element.tagName === "meta") {
      const key = (attribute(element, "property") || attribute(element, "name")).toLowerCase();
      const value = attribute(element, "content");
      if (key && value && !meta.has(key)) meta.set(key, value);
    } else if (element.tagName === "title" && !pageTitle) {
      pageTitle = nodeText(element);
    }
  });
  for (const source of scripts) {
    try {
      collectObjects(JSON.parse(source) as unknown, objects);
    } catch {
      // Invalid structured data is ignored; standard page metadata remains available.
    }
  }

  const video = objects.find(object => schemaType(object["@type"]).some(type => type === "VideoObject"));
  const structured = video || objects[0] || {};
  const title = cleanText(
    textValue(structured.name)
      || meta.get("og:title")
      || meta.get("twitter:title")
      || pageTitle,
    300
  );
  const releaseDate = dateValue(
    textValue(structured.uploadDate)
      || textValue(structured.datePublished)
      || meta.get("video:release_date")
      || meta.get("article:published_time")
      || ""
  );
  const durationSeconds = durationValue(
    structured.duration ?? meta.get("video:duration")
  );
  const studio = studioValue(
    structured.productionCompany ?? structured.publisher,
    pageUrl
  );
  const performers = performerList(structured.actor ?? structured.performer, pageUrl);
  const rawTags = structured.genre ?? meta.get("keywords");
  const tags = [...new Set(stringList(rawTags).flatMap(value => value.split(","))
    .map(tag => cleanText(tag, 60))
    .filter(Boolean))]
    .slice(0, 30);

  return { title, releaseDate, durationSeconds, studio, performers, tags };
}
