import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import test from "node:test";
import {
  extractPerformerMetadata,
  searchWeb,
  robotsAllowsPage,
  createLocalImporterServer,
  validatePublicHttpsUrl
} from "./server.mjs";

test("public page validation requires HTTPS and rejects local or credentialed URLs", () => {
  assert.equal(
    validatePublicHttpsUrl("https://catalog.example/scene/1#details").href,
    "https://catalog.example/scene/1"
  );
  for (const url of [
    "http://catalog.example/scene/1",
    "https://user:password@catalog.example/scene/1",
    "https://localhost/scene/1",
    "https://127.0.0.1/scene/1"
  ]) {
    assert.throws(() => validatePublicHttpsUrl(url));
  }
});

test("robots policy rejects Data18 search and AVN blocked query paths", () => {
  const data18Robots = "User-agent: *\nDisallow: /search/\nDisallow: /*search=\n";
  assert.equal(
    robotsAllowsPage("https://data18.com/robots.txt", "https://data18.com/search/title", data18Robots),
    false
  );
  assert.equal(
    robotsAllowsPage("https://data18.com/robots.txt", "https://data18.com/scene/example", data18Robots),
    true
  );
  const avnRobots = "User-Agent: *\nAllow: /\nDisallow: /movies?genre=\n";
  assert.equal(
    robotsAllowsPage("https://avn.com/robots.txt", "https://avn.com/movies?genre=drama", avnRobots),
    false
  );
});

test("LangSearch sends the query with a server-only bearer key and returns only public HTTPS links", async () => {
  let request;
  const results = await searchWeb("Performer One", "local-test-key", async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({
      data: {
        webPages: {
          value: [
            { name: "Profile", url: "https://profiles.example/person", snippet: "Not imported" },
            { name: "Unsafe", url: "http://localhost/private", snippet: "Not included" }
          ]
        }
      }
    }), { status: 200 });
  });
  assert.equal(request.url, "https://api.langsearch.com/v1/web-search");
  assert.equal(request.options.headers.Authorization, "Bearer local-test-key");
  assert.deepEqual(JSON.parse(request.options.body), { query: "Performer One", count: 8 });
  assert.deepEqual(results, [{
    title: "Profile",
    url: "https://profiles.example/person"
  }]);
});

test("LangSearch fails clearly when the local API key is missing", async () => {
  await assert.rejects(
    searchWeb("Performer One", ""),
    /Set LANGSEARCH_KEY in the local scraper environment/
  );
});

test("LangSearch can restrict results to a requested site", async () => {
  let searchBody;
  await searchWeb("Performer One profile", "local-test-key", async (_url, options) => {
    searchBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ data: { webPages: { value: [] } } }), { status: 200 });
  }, ["naughtyblog.st"]);
  assert.deepEqual(searchBody.includeDomains, ["naughtyblog.st"]);
});

test("performer import only extracts matching names and structured aliases", () => {
  assert.deepEqual(extractPerformerMetadata(
    `<html><head><title>Performer One</title>
      <script type="application/ld+json">{"@type":"Person","name":"Performer One","alternateName":["Alias One"],"description":"not imported"}</script>
    </head><body><h1>Performer One</h1><p>Other page content</p></body></html>`,
    "https://profiles.example/person",
    "Performer One"
  ), {
    name: "Performer One",
    aliases: "Alias One",
    profileUrl: "https://profiles.example/person",
    notes: "Public profile checked: profiles.example/person. Aliases are taken only from structured profile metadata."
  });
  assert.throws(() => extractPerformerMetadata(
    "<html><title>Some other person</title><body>Unrelated</body></html>",
    "https://profiles.example/person",
    "Performer One"
  ), /did not contain the searched performer name/);
});

test("local helper requires an allowed origin and its temporary bearer token", async () => {
  const previousOrigins = process.env.AFTERLOG_ALLOWED_ORIGINS;
  process.env.AFTERLOG_ALLOWED_ORIGINS = "http://localhost:5173";
  const server = createLocalImporterServer({ token: "temporary-test-token", langSearchKey: "" });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const headers = {
      "Content-Type": "application/json",
      Host: "127.0.0.1:4174",
      Origin: "http://localhost:5173",
      "Content-Length": "2"
    };
    const post = (extraHeaders = {}) => new Promise((resolve, reject) => {
      const request = httpRequest(`${endpoint}/missing`, {
        method: "POST",
        headers: { ...headers, ...extraHeaders }
      }, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { body += chunk; });
        response.on("end", () => resolve({ status: response.statusCode, body }));
      });
      request.on("error", reject);
      request.end("{}");
    });
    assert.equal((await post()).status, 401);

    const denied = await post({ Origin: "http://untrusted.example" });
    assert.equal(denied.status, 403);
    assert.match(denied.body, /http:\/\/untrusted\.example/);
    assert.match(denied.body, /AFTERLOG_ALLOWED_ORIGINS/);

    assert.equal((await post({
      Origin: "",
      "X-Afterlog-App-Origin": "http://localhost:5173"
    })).status, 401);

    assert.equal((await post({ Authorization: "Bearer temporary-test-token" })).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (previousOrigins === undefined) delete process.env.AFTERLOG_ALLOWED_ORIGINS;
    else process.env.AFTERLOG_ALLOWED_ORIGINS = previousOrigins;
  }
});

test("scene and performer searches use their configured source sites", async () => {
  const previousOrigins = process.env.AFTERLOG_ALLOWED_ORIGINS;
  const previousFetch = globalThis.fetch;
  process.env.AFTERLOG_ALLOWED_ORIGINS = "http://localhost:5173";
  const searchRequests = [];
  globalThis.fetch = async (_url, options) => {
    searchRequests.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ data: { webPages: { value: [] } } }), { status: 200 });
  };
  const server = createLocalImporterServer({ token: "temporary-test-token", langSearchKey: "local-test-key" });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const post = (route, body) => new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const request = httpRequest(`${endpoint}${route}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
          Host: "127.0.0.1:4174",
          Origin: "http://localhost:5173",
          Authorization: "Bearer temporary-test-token"
        }
      }, response => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { text += chunk; });
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
      });
      request.on("error", reject);
      request.end(payload);
    });

    assert.equal((await post("/search-web", { query: "Scene title" })).status, 200);
    assert.equal((await post("/search-performer", { name: "Performer One" })).status, 200);
    assert.deepEqual(searchRequests.map(request => request.includeDomains), [
      ["naughtyblog.st"],
      ["babepedia.com"]
    ]);
  } finally {
    await new Promise(resolve => server.close(resolve));
    globalThis.fetch = previousFetch;
    if (previousOrigins === undefined) delete process.env.AFTERLOG_ALLOWED_ORIGINS;
    else process.env.AFTERLOG_ALLOWED_ORIGINS = previousOrigins;
  }
});
