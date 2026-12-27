"""Tests for backend.scraper.babepedia (mocked transport, zero live requests)."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from backend.scraper.babepedia import (
    BabepediaScraper,
    HttpResponse,
    ScraperError,
    build_babepedia_slug_url,
    scrape_from_pasted_text,
    validate_public_https_url,
)
from backend.scraper.performer_matcher import PerformerCache


def _make_mock_fetcher(routes: dict[str, HttpResponse]):
    calls: list[str] = []

    def fetcher(url: str, max_bytes: int, headers: dict[str, str], timeout: float) -> HttpResponse:
        calls.append(url)
        if url in routes:
            return routes[url]
        return HttpResponse(status=404, content_type="text/html", body=b"Not Found", url=url)

    return fetcher, calls


class BabepediaScraperTests(unittest.TestCase):
    def test_url_validation_blocks_unsafe_or_disallowed_targets(self) -> None:
        self.assertEqual(
            validate_public_https_url("https://www.Babepedia.com/babe/Example_One#section"),
            "https://www.babepedia.com/babe/Example_One",
        )
        for bad_url in (
            "http://www.babepedia.com/babe/Example_One",
            "https://user:pass@www.babepedia.com/babe/Example_One",
            "https://localhost/babe/Example_One",
            "https://127.0.0.1/babe/Example_One",
            "https://evil.example/babe/Example_One",
            "https://www.babepedia.com:8443/babe/Example_One",
        ):
            with self.assertRaises(ScraperError):
                validate_public_https_url(bad_url)

    def test_slug_url_builder(self) -> None:
        self.assertEqual(
            build_babepedia_slug_url("Example Performer"),
            "https://www.babepedia.com/babe/Example_Performer",
        )

    def test_respects_robots_txt_disallow(self) -> None:
        fetcher, calls = _make_mock_fetcher(
            {
                "https://www.babepedia.com/robots.txt": HttpResponse(
                    status=200,
                    content_type="text/plain",
                    body=b"User-agent: *\nDisallow: /babe/\n",
                    url="https://www.babepedia.com/robots.txt",
                )
            }
        )
        scraper = BabepediaScraper(fetcher=fetcher, min_delay_seconds=0)
        result = scraper.fetch_profile("Example Performer")
        self.assertEqual(result.status, "blocked")
        self.assertIsNone(result.profile)
        self.assertIsNotNone(result.fallback_instructions)
        self.assertEqual(calls, ["https://www.babepedia.com/robots.txt"])

    def test_blocks_cloudflare_or_captcha_without_fabricating_data(self) -> None:
        target = "https://www.babepedia.com/babe/Example_Blocked"
        fetcher, _ = _make_mock_fetcher(
            {
                "https://www.babepedia.com/robots.txt": HttpResponse(
                    status=200, content_type="text/plain", body=b"User-agent: *\nAllow: /\n", url=""
                ),
                target: HttpResponse(
                    status=200,
                    content_type="text/html",
                    body=b"<html><title>Just a moment...</title><body>cf-chl-bypass</body></html>",
                    url=target,
                ),
            }
        )
        scraper = BabepediaScraper(fetcher=fetcher, min_delay_seconds=0)
        result = scraper.fetch_profile(target)
        self.assertEqual(result.status, "blocked")
        self.assertIsNone(result.profile)
        self.assertIn("CAPTCHA", result.error or "")
        self.assertIsNotNone(result.fallback_instructions)

    def test_http_403_and_429_stop_immediately(self) -> None:
        target = "https://www.babepedia.com/babe/Rate_Limited"
        fetcher, _ = _make_mock_fetcher(
            {
                "https://www.babepedia.com/robots.txt": HttpResponse(
                    status=404, content_type="text/plain", body=b"", url=""
                ),
                target: HttpResponse(status=429, content_type="text/html", body=b"Too Many Requests", url=target),
            }
        )
        scraper = BabepediaScraper(fetcher=fetcher, min_delay_seconds=0)
        result = scraper.fetch_profile(target)
        self.assertEqual(result.status, "blocked")
        self.assertEqual(result.http_status, 429)
        self.assertIsNone(result.profile)

    def test_fetches_normalizes_and_caches_for_reuse(self) -> None:
        target = "https://www.babepedia.com/babe/Sample_Performer"
        html = (
            "<html><body><h1>Sample Performer</h1>"
            "<ul id='aka'><li>Sample Alias</li></ul>"
            "<ul id='biolist'>"
            "<li>Height: 5'5\" (165 cm)</li>"
            "<li>Hair Color: Blonde</li>"
            "<li>Eye Color: Blue</li>"
            "</ul></body></html>"
        ).encode("utf-8")
        fetcher, calls = _make_mock_fetcher(
            {
                "https://www.babepedia.com/robots.txt": HttpResponse(
                    status=200, content_type="text/plain", body=b"User-agent: *\nAllow: /\n", url=""
                ),
                target: HttpResponse(status=200, content_type="text/html; charset=utf-8", body=html, url=target),
            }
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            cache = PerformerCache(Path(tmpdir) / "cache.json")
            scraper = BabepediaScraper(fetcher=fetcher, min_delay_seconds=0, cache=cache)

            first = scraper.fetch_profile("Sample Performer", performer_type="female")
            self.assertEqual(first.status, "partial")
            assert first.profile is not None
            self.assertEqual(first.profile.name, "Sample Performer")
            assert first.profile.height is not None
            self.assertEqual(first.profile.height.cm, 165.0)
            self.assertIsNone(first.profile.weight)
            self.assertEqual(len(calls), 2)  # robots.txt + profile

            # Second lookup by alias hits cache with zero extra HTTP requests
            second = scraper.fetch_profile("Sample Alias", performer_type="female")
            self.assertEqual(len(calls), 2)
            assert second.profile is not None
            self.assertEqual(second.profile.canonical_id, first.profile.canonical_id)
            self.assertIn("Reused cached profile", second.match_reason or "")

    def test_paste_fallback_updates_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            cache = PerformerCache(Path(tmpdir) / "cache.json")
            res = scrape_from_pasted_text(
                "Name: Paste Performer\nEthnicity: Latina\nPenis Size: 8 in\n",
                performer_type="male",
                cache=cache,
            )
            self.assertEqual(res.status, "ok")
            assert res.profile is not None
            self.assertEqual(res.profile.ethnicity, "Latina")
            assert res.profile.penis_size is not None
            self.assertEqual(res.profile.penis_size.inches, 8.0)


if __name__ == "__main__":
    unittest.main()
