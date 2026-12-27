"""Tests for backend.scraper.performer_matcher."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from backend.scraper.normalizer import apply_manual_overrides, normalize_height
from backend.scraper.performer_matcher import PerformerCache, match_performer, merge_performer_records
from backend.scraper.schemas import FieldAttribution, PerformerProfile


class PerformerMatcherTests(unittest.TestCase):
    def test_matches_by_url_name_and_alias_without_duplicates(self) -> None:
        existing = PerformerProfile(
            canonical_id="perf-1",
            name="Example One",
            aliases=["Ex One", "E. One"],
            profile_url="https://www.babepedia.com/babe/Example_One",
        )

        # URL match
        res_url = match_performer(
            PerformerProfile(name="Different Spelling", profile_url="https://babepedia.com/babe/Example_One/"),
            [existing],
        )
        self.assertEqual(res_url.match_type, "url")
        self.assertEqual(res_url.matched_profile, existing)

        # Alias match
        res_alias = match_performer(PerformerProfile(name="Ex One"), [existing])
        self.assertEqual(res_alias.match_type, "alias")
        self.assertEqual(res_alias.matched_profile, existing)

        # Candidate alias matches existing canonical name
        res_rev = match_performer(
            PerformerProfile(name="Stage Two", aliases=["Example One"]),
            [existing],
        )
        self.assertEqual(res_rev.match_type, "alias")
        self.assertEqual(res_rev.matched_profile, existing)

        # Distinct person does not match
        res_none = match_performer(PerformerProfile(name="Completely Different"), [existing])
        self.assertEqual(res_none.match_type, "none")

    def test_fuzzy_match_flags_candidate_without_auto_merge(self) -> None:
        existing = PerformerProfile(canonical_id="perf-1", name="Samantha Rose")
        res = match_performer(PerformerProfile(name="Samantha Ros"), [existing])
        self.assertEqual(res.match_type, "fuzzy_candidate")
        self.assertGreaterEqual(res.score, 0.92)

    def test_merge_preserves_manual_overrides(self) -> None:
        existing = PerformerProfile(
            canonical_id="perf-1",
            name="Example One",
            aliases=["Alt A"],
            hair_color="brown",
            height=None,
            field_sources={
                "hair_color": FieldAttribution("manual", None, "2026-01-01T00:00:00Z", "brown", "manual", "high")
            },
        )
        apply_manual_overrides(existing, {"hair_color": "black"})

        incoming = PerformerProfile(
            name="Alt A",
            aliases=["Alt B"],
            hair_color="blonde",
            height=normalize_height("165 cm"),
            eye_color="green",
        )
        merged = merge_performer_records(existing, incoming)
        self.assertEqual(merged.canonical_id, "perf-1")
        self.assertEqual(merged.hair_color, "black")  # Manual edit preserved
        self.assertEqual(merged.field_sources["hair_color"].source_name, "manual")
        assert merged.height is not None
        self.assertEqual(merged.height.cm, 165.0)  # Null field filled
        self.assertEqual(merged.eye_color, "green")
        self.assertIn("Alt A", merged.aliases)
        self.assertIn("Alt B", merged.aliases)

    def test_cache_persists_and_reuses_performer(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            cache_path = Path(tmpdir) / "performers.json"
            cache = PerformerCache(cache_path)
            saved, match = cache.upsert(
                PerformerProfile(
                    name="Cached Star",
                    aliases=["C. Star"],
                    height=normalize_height("160 cm"),
                )
            )
            self.assertEqual(match.match_type, "none")
            self.assertIsNotNone(saved.canonical_id)

            reloaded = PerformerCache(cache_path)
            found = reloaded.find("c. star")
            self.assertEqual(found.match_type, "alias")
            assert found.matched_profile is not None
            self.assertEqual(found.matched_profile.canonical_id, saved.canonical_id)
            assert found.matched_profile.height is not None
            self.assertEqual(found.matched_profile.height.cm, 160.0)


if __name__ == "__main__":
    unittest.main()
