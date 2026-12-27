"""Tests for backend.scraper.parser (text-only metadata, no images/videos)."""

from __future__ import annotations

import json
import unittest

from backend.scraper.parser import parse_performer_html, parse_performer_text, parse_scene_text


SAMPLE_HTML = """<!doctype html>
<html>
<head>
  <title>Example Performer - Babepedia</title>
  <meta property="og:title" content="Example Performer">
  <script type="application/ld+json">
    {"@context":"https://schema.org","@type":"Person","name":"Example Performer","alternateName":["Alias Alpha","Alias Beta"]}
  </script>
</head>
<body>
  <img src="https://cdn.example/private-photo.jpg" alt="must be ignored">
  <video src="https://cdn.example/clip.mp4"></video>
  <h1><span id="babename">Example Performer</span></h1>
  <ul id="aka">
    <li>Alias Gamma</li>
  </ul>
  <ul id="biolist">
    <li><span class="label">Height:</span> 5'4" (or 163 cm)</li>
    <li><span class="label">Weight:</span> 110 lbs (50 kg)</li>
    <li><span class="label">Measurements:</span> 32C-23-35</li>
    <li><span class="label">Bra/Cup Size:</span> 32C (Natural)</li>
    <li><span class="label">Hair Color:</span> Brunette</li>
    <li><span class="label">Eye Color:</span> Hazel</li>
    <li><span class="label">Nationality:</span> American</li>
    <li><span class="label">Ethnicity:</span> Asian</li>
    <li><span class="label">Years Active:</span> 2020-present</li>
  </ul>
  <div id="tags">
    <a href="/tag/petite">Petite</a>
    <a href="/tag/brunette">Brunette</a>
  </div>
</body>
</html>
"""


class ParserTests(unittest.TestCase):
    def test_parses_structured_babepedia_html_and_ignores_media(self) -> None:
        profile = parse_performer_html(
            SAMPLE_HTML,
            source_url="https://www.babepedia.com/babe/Example_Performer",
            performer_type="female",
            retrieved_at="2026-12-27T10:00:00Z",
        )
        data = profile.to_dict()
        serialized = json.dumps(data)

        self.assertEqual(profile.name, "Example Performer")
        self.assertEqual(profile.aliases, ["Alias Alpha", "Alias Beta", "Alias Gamma"])
        assert profile.height and profile.weight and profile.body_measurements and profile.cup_size
        self.assertEqual(profile.height.cm, 163.0)
        self.assertEqual(profile.weight.kg, 50.0)
        self.assertEqual(profile.body_measurements.waist_inches, 23.0)
        self.assertEqual(profile.cup_size.cup, "C")
        self.assertEqual(profile.cup_size.breast_type, "natural")
        self.assertEqual(profile.hair_color, "brown")
        self.assertEqual(profile.eye_color, "hazel")
        self.assertEqual(profile.nationality, "American")
        self.assertEqual(profile.ethnicity, "Asian")
        self.assertEqual(profile.tags, ["Petite", "Brunette"])
        self.assertEqual(profile.scrape_status, "ok")
        self.assertEqual(profile.missing_fields, [])
        self.assertEqual(profile.ai_suggestions, [])

        # Field-level provenance recorded
        self.assertEqual(profile.field_sources["height"].source_name, "babepedia")
        self.assertEqual(profile.field_sources["height"].retrieved_at, "2026-12-27T10:00:00Z")
        self.assertEqual(profile.field_sources["name"].method, "json_ld")

        # Never stores image or video URLs
        self.assertNotIn("private-photo.jpg", serialized)
        self.assertNotIn("clip.mp4", serialized)

    def test_missing_fields_remain_null(self) -> None:
        html = "<html><body><h1>Minimal Profile</h1><ul id='biolist'><li>Hair Color: Black</li><li>Weight: N/A</li></ul></body></html>"
        profile = parse_performer_html(html, performer_type="female")
        self.assertEqual(profile.name, "Minimal Profile")
        self.assertEqual(profile.hair_color, "black")
        self.assertIsNone(profile.weight)
        self.assertIsNone(profile.height)
        self.assertIsNone(profile.body_measurements)
        self.assertIsNone(profile.cup_size)
        self.assertEqual(profile.scrape_status, "partial")
        self.assertIn("height", profile.missing_fields)
        self.assertIn("weight", profile.missing_fields)
        # Ensure JSON serializes missing values as null
        self.assertIsNone(profile.to_dict()["height"])

    def test_male_performer_extracts_limited_subset(self) -> None:
        html = """<html><body>
          <h1>Male Example</h1>
          <table>
            <tr><th>Ethnicity</th><td>Caucasian</td></tr>
            <tr><th>Penis Size</th><td>7.5 in (19 cm)</td></tr>
            <tr><th>Hair Color</th><td>Brown</td></tr>
            <tr><th>Eye Color</th><td>Blue</td></tr>
            <tr><th>Height</th><td>6'0"</td></tr>
          </table>
        </body></html>"""
        profile = parse_performer_html(html, performer_type="male")
        self.assertEqual(profile.name, "Male Example")
        self.assertEqual(profile.ethnicity, "Caucasian")
        assert profile.penis_size is not None
        self.assertEqual(profile.penis_size.inches, 7.5)
        self.assertEqual(profile.penis_size.cm, 19.0)
        # Limited subset intentionally omits non-requested traits
        self.assertIsNone(profile.hair_color)
        self.assertIsNone(profile.eye_color)
        self.assertIsNone(profile.height)
        self.assertEqual(profile.scrape_status, "ok")

    def test_plain_text_paste_fallback(self) -> None:
        pasted = """
        Name: Pasted Example
        Aliases: Alt One, Alt Two
        Height: 5'3"
        Weight: 105 lbs
        Measurements: 32B-22-34
        Hair Color: Black
        Eye Color: Brown
        Nationality: Canadian
        https://www.babepedia.com/babe/Pasted_Example
        """
        profile = parse_performer_text(pasted, performer_type="female")
        self.assertEqual(profile.name, "Pasted Example")
        self.assertEqual(profile.aliases, ["Alt One", "Alt Two"])
        assert profile.height and profile.weight and profile.cup_size
        self.assertEqual(profile.height.feet_inches, "5'3\"")
        self.assertEqual(profile.weight.lbs, 105.0)
        self.assertEqual(profile.cup_size.cup, "B")
        self.assertEqual(profile.profile_url, "https://www.babepedia.com/babe/Pasted_Example")
        self.assertEqual(profile.field_sources["height"].method, "labeled_text")

    def test_scene_paste_extracts_tags_and_categories(self) -> None:
        text = """
        Title: Demo Scene
        Studio: Demo Studio
        Performers: Performer A, Performer B
        Release date: 2025-05-10
        Duration: 42:15
        Tags: brunette, petite, studio-lit
        Categories: double-penetration, anal, invalid-category
        Source URL: https://example.org/scene/demo
        """
        record = parse_scene_text(text)
        self.assertEqual(record.title, "Demo Scene")
        self.assertEqual(record.studio, "Demo Studio")
        self.assertEqual(record.performers, ["Performer A", "Performer B"])
        self.assertEqual(record.release_date, "2025-05-10")
        self.assertEqual(record.duration_seconds, 42 * 60 + 15)
        self.assertEqual(record.tags, ["brunette", "petite", "studio-lit"])
        self.assertEqual(record.content_categories, ["double-penetration", "anal"])


if __name__ == "__main__":
    unittest.main()
