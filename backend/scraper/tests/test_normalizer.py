"""Tests for backend.scraper.normalizer."""

from __future__ import annotations

import unittest

from backend.scraper.normalizer import (
    apply_manual_overrides,
    normalize_aliases,
    normalize_body_measurements,
    normalize_color,
    normalize_cup_size,
    normalize_height,
    normalize_length,
    normalize_match_key,
    normalize_scene_categories,
    normalize_tags,
    normalize_url_key,
    normalize_weight,
)
from backend.scraper.schemas import PerformerProfile


class NormalizerTests(unittest.TestCase):
    def test_height_formats(self) -> None:
        h1 = normalize_height('5\'5" (165 cm)')
        assert h1 is not None
        self.assertEqual(h1.cm, 165.0)
        self.assertEqual(h1.feet_inches, "5'5\"")

        h2 = normalize_height("5 ft 4 in")
        assert h2 is not None
        self.assertAlmostEqual(h2.inches or 0, 64.0, places=1)
        self.assertAlmostEqual(h2.cm or 0, 162.6, places=1)

        h3 = normalize_height("1.70 m")
        assert h3 is not None
        self.assertEqual(h3.cm, 170.0)

        h4 = normalize_height("5′6″")
        assert h4 is not None
        self.assertEqual(h4.feet_inches, "5'6\"")

        self.assertIsNone(normalize_height("N/A"))
        self.assertIsNone(normalize_height("unknown"))
        self.assertIsNone(normalize_height("12 cm"))  # out of sane bounds

    def test_weight_formats(self) -> None:
        w1 = normalize_weight("115 lbs (52 kg)")
        assert w1 is not None
        self.assertEqual(w1.kg, 52.0)
        self.assertEqual(w1.lbs, 115.0)

        w2 = normalize_weight("55 kg")
        assert w2 is not None
        self.assertEqual(w2.kg, 55.0)
        self.assertAlmostEqual(w2.lbs or 0, 121.3, places=1)

        w3 = normalize_weight("8 stone 3 lbs")
        assert w3 is not None
        self.assertAlmostEqual(w3.kg or 0, 52.2, places=1)

        self.assertIsNone(normalize_weight("-"))
        self.assertIsNone(normalize_weight("5 kg"))

    def test_body_measurements_and_embedded_cup(self) -> None:
        meas, cup = normalize_body_measurements("34B-24-36")
        assert meas is not None and cup is not None
        self.assertEqual((meas.bust_inches, meas.waist_inches, meas.hips_inches), (34.0, 24.0, 36.0))
        self.assertAlmostEqual(meas.bust_cm or 0, 86.4, places=1)
        self.assertEqual((cup.band, cup.cup), (34, "B"))

        metric, metric_cup = normalize_body_measurements("86-61-91 cm")
        assert metric is not None
        self.assertIsNone(metric_cup)
        self.assertEqual((metric.bust_cm, metric.waist_cm, metric.hips_cm), (86.0, 61.0, 91.0))

        # Unparseable returns None rather than fabricated values
        bad, bad_cup = normalize_body_measurements("curvy")
        self.assertIsNone(bad)
        self.assertIsNone(bad_cup)

    def test_cup_size_keeps_categories_non_numeric(self) -> None:
        cup = normalize_cup_size("32DD (Natural)")
        assert cup is not None
        self.assertEqual(cup.band, 32)
        self.assertEqual(cup.cup, "DD")
        self.assertEqual(cup.breast_type, "natural")
        self.assertIsNone(cup.size_category)

        cup2 = normalize_cup_size("36C - Enhanced, Medium")
        assert cup2 is not None
        self.assertEqual(cup2.breast_type, "enhanced")
        self.assertEqual(cup2.size_category, "Medium")

        self.assertIsNone(normalize_cup_size("N/A"))

    def test_length_normalization(self) -> None:
        l1 = normalize_length('7.5 in (19 cm)')
        assert l1 is not None
        self.assertEqual(l1.inches, 7.5)
        self.assertEqual(l1.cm, 19.0)

        l2 = normalize_length("18 cm")
        assert l2 is not None
        self.assertEqual(l2.cm, 18.0)
        self.assertAlmostEqual(l2.inches or 0, 7.09, places=1)

        self.assertIsNone(normalize_length("average"))

    def test_aliases_colors_match_keys_and_urls(self) -> None:
        aliases = normalize_aliases("Lulu  Chu, Alias One; alias one | a.k.a. Second Name", "Lulu Chu")
        self.assertEqual(aliases, ["Alias One", "Second Name"])

        self.assertEqual(normalize_color("Blond"), "blonde")
        self.assertEqual(normalize_color("Brunette"), "brown")
        self.assertEqual(normalize_color("Grey"), "gray")
        self.assertIsNone(normalize_color("?"))

        self.assertEqual(normalize_match_key("  Lúlu-Chu! "), "lulu chu")
        self.assertEqual(
            normalize_url_key("https://www.Babepedia.com/babe/Example_One/#bio"),
            "https://babepedia.com/babe/Example_One",
        )

    def test_tags_and_controlled_scene_categories(self) -> None:
        self.assertEqual(normalize_tags("Brunette, Petite; brunette | Solo"), ["Brunette", "Petite", "Solo"])
        self.assertEqual(
            normalize_scene_categories("double penetration, anal, unknown-tag, DP, vaginal"),
            ["double-penetration", "anal", "vaginal"],
        )

    def test_manual_overrides_record_provenance(self) -> None:
        profile = PerformerProfile(name="Example Name", hair_color="brown")
        apply_manual_overrides(profile, {"hair_color": "black", "height": "5'6\""}, timestamp="2026-12-27T00:00:00Z")
        self.assertEqual(profile.hair_color, "black")
        assert profile.height is not None
        self.assertEqual(profile.height.feet_inches, "5'6\"")
        self.assertEqual(profile.field_sources["hair_color"].source_name, "manual")
        self.assertEqual(profile.field_sources["hair_color"].method, "manual")
        self.assertEqual(profile.manual_overrides["hair_color"], "black")


if __name__ == "__main__":
    unittest.main()
