import assert from "node:assert/strict";
import test from "node:test";
import { extractSceneMetadata } from "../lib/sceneMetadata.js";
import { isPageAllowedByRobots } from "../lib/robotsPolicy.js";

test("extracts standard video metadata without importing images or physical traits", () => {
  const html = `<html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: "A catalogued scene",
    uploadDate: "2025-02-03T00:00:00Z",
    duration: "PT1H2M3S",
    productionCompany: { name: "Example Studio", url: "https://studio.example/" },
    actor: [{ name: "Performer One", alternateName: ["Alias One"], url: "/performers/one" }],
    genre: ["Drama", "Comedy"],
    image: "https://studio.example/poster.jpg",
    height: "not imported"
  })}</script></head><body></body></html>`;

  assert.deepEqual(extractSceneMetadata(html, "https://studio.example/video/123"), {
    title: "A catalogued scene",
    releaseDate: "2025-02-03",
    durationSeconds: 3723,
    studio: { name: "Example Studio", website: "https://studio.example/" },
    performers: [{
      name: "Performer One",
      aliases: "Alias One",
      profileUrl: "https://studio.example/performers/one"
    }],
    tags: ["Drama", "Comedy"]
  });
});

test("uses Open Graph metadata when structured video data is absent", () => {
  const html = `<html><head>
    <meta property="og:title" content="Another scene">
    <meta property="video:release_date" content="2024-06-07">
    <meta property="video:duration" content="125">
    <meta name="keywords" content="tag one, tag two">
  </head></html>`;

  assert.deepEqual(extractSceneMetadata(html, "https://studio.example/scene"), {
    title: "Another scene",
    releaseDate: "2024-06-07",
    durationSeconds: 125,
    studio: null,
    performers: [],
    tags: ["tag one", "tag two"]
  });
});

test("robots policy blocks disallowed pages but permits allowed ones", () => {
  const robotsUrl = "https://catalog.example/robots.txt";
  const rules = "User-agent: *\nDisallow: /search\nAllow: /video/\n";
  assert.equal(isPageAllowedByRobots(robotsUrl, "https://catalog.example/search?q=scene", rules), false);
  assert.equal(isPageAllowedByRobots(robotsUrl, "https://catalog.example/video/123", rules), true);
});
