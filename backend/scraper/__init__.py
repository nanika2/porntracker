"""Afterlog public performer & scene metadata scraper (text-only, no media)."""

from .babepedia import (
    BabepediaScraper,
    ScraperError,
    build_babepedia_slug_url,
    scrape_from_pasted_html,
    scrape_from_pasted_text,
    validate_public_https_url,
)
from .parser import parse_performer_html, parse_performer_text, parse_scene_text
from .performer_matcher import (
    MatchResult,
    PerformerCache,
    match_performer,
    merge_performer_records,
)
from .search_index import IndexedDocument, LocalTextSearchIndex, SearchHit
from .schemas import (
    AISuggestionHook,
    BodyMeasurements,
    CupSizeInfo,
    FieldAttribution,
    HeightMeasurement,
    LengthMeasurement,
    PerformerProfile,
    SceneMetadataRecord,
    ScrapeResult,
    WeightMeasurement,
)

__all__ = [
    "AISuggestionHook",
    "BabepediaScraper",
    "BodyMeasurements",
    "CupSizeInfo",
    "FieldAttribution",
    "HeightMeasurement",
    "IndexedDocument",
    "LengthMeasurement",
    "LocalTextSearchIndex",
    "MatchResult",
    "PerformerCache",
    "PerformerProfile",
    "SceneMetadataRecord",
    "ScrapeResult",
    "ScraperError",
    "SearchHit",
    "WeightMeasurement",
    "build_babepedia_slug_url",
    "match_performer",
    "merge_performer_records",
    "parse_performer_html",
    "parse_performer_text",
    "parse_scene_text",
    "scrape_from_pasted_html",
    "scrape_from_pasted_text",
    "validate_public_https_url",
]
