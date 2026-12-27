"""Tests for backend.scraper.search_index and api_server routing."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from backend.scraper.api_server import create_scraper_dispatcher
from backend.scraper.babepedia import BabepediaScraper, HttpResponse
from backend.scraper.search_index import LocalTextSearchIndex


class SearchIndexTests(unittest.TestCase):
    def test_indexes_searches_and_extracts_profile_from_text(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            idx_path = Path(tmpdir) / "index.json"
            index = LocalTextSearchIndex(idx_path)
            index.add_document(
                title="Example Alpha",
                text=(
                    "Name: Example Alpha\n"
                    "Aliases: Alpha Star, Ex Alpha\n"
                    "Height: 5'5\" (165 cm)\n"
                    "Hair Color: Blonde\n"
                    "Eye Color: Blue\n"
                ),
                source_url="https://www.babepedia.com/babe/Example_Alpha",
                performer_type="female",
            )
            index.add_document(
                title="Other Beta",
                text="Name: Other Beta\nHeight: 5'9\"\nHair Color: Black\n",
                performer_type="female",
            )

            reloaded = LocalTextSearchIndex(idx_path)
            hits = reloaded.search("alpha star blonde")
            self.assertGreaterEqual(len(hits), 1)
            self.assertEqual(hits[0].document.title, "Example Alpha")

            profile, score = reloaded.extract_profile("alpha star")
            assert profile is not None
            self.assertGreater(score, 0.15)
            self.assertEqual(profile.name, "Example Alpha")
            self.assertEqual(profile.hair_color, "blonde")
            self.assertEqual(profile.field_sources["__index_match__"].source_name, "local_search_index")
            self.assertIsNone(profile.weight)

    def test_scraper_falls_back_to_local_search_index_when_blocked(self) -> None:
        index = LocalTextSearchIndex()
        index.add_document(
            title="Blocked Performer",
            text="Name: Blocked Performer\nNationality: Japanese\nHair Color: Black\n",
            source_url="https://www.babepedia.com/babe/Blocked_Performer",
            performer_type="female",
        )

        def blocked_fetcher(url: str, max_bytes: int, headers: dict[str, str], timeout: float) -> HttpResponse:
            return HttpResponse(status=403, content_type="text/html", body=b"Forbidden", url=url)

        scraper = BabepediaScraper(fetcher=blocked_fetcher, min_delay_seconds=0, search_index=index)
        result = scraper.fetch_profile("Blocked Performer", performer_type="female")
        self.assertEqual(result.status, "partial")
        assert result.profile is not None
        self.assertEqual(result.profile.name, "Blocked Performer")
        self.assertEqual(result.profile.nationality, "Japanese")
        self.assertIn("local text search index", result.match_reason or "")

    def test_api_dispatcher_auth_origin_and_index_routes(self) -> None:
        dispatch = create_scraper_dispatcher(token="secret-test-token")

        # Missing/bad origin rejected
        s_origin, _, _ = dispatch("POST", "/search-index", {"Origin": "http://evil.example"}, {"query": "x"})
        self.assertEqual(s_origin, 403)

        # Missing bearer rejected
        s_unauth, _, _ = dispatch("POST", "/search-index", {"Origin": "http://localhost:5173"}, {"query": "x"})
        self.assertEqual(s_unauth, 401)

        auth_headers = {"Origin": "http://localhost:5173", "Authorization": "Bearer secret-test-token"}
        s_add, add_payload, _ = dispatch(
            "POST",
            "/index-document",
            auth_headers,
            {
                "title": "Bridge Test",
                "text": "Name: Bridge Test\nEthnicity: Asian\nHeight: 162 cm\n",
                "performerType": "female",
            },
        )
        self.assertEqual(s_add, 200)
        self.assertEqual(add_payload["document"]["title"], "Bridge Test")

        s_search, payload, _ = dispatch("POST", "/search-index", auth_headers, {"query": "bridge test"})
        self.assertEqual(s_search, 200)
        self.assertEqual(payload["extractedProfile"]["name"], "Bridge Test")
        self.assertEqual(payload["extractedProfile"]["height"]["cm"], 162.0)

        s_health, health, _ = dispatch("GET", "/health", {"Origin": "http://localhost:5173"})
        self.assertEqual(s_health, 200)
        self.assertEqual(health["indexedDocuments"], 1)


if __name__ == "__main__":
    unittest.main()
