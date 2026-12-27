"""Structured data schemas for Afterlog's public metadata scraper.

All missing values serialize as JSON ``null`` (Python ``None``). No explicit
images or video URLs are stored here. Future AI-assisted missing-data hooks
are modeled in ``AISuggestionHook`` and ``PerformerProfile.ai_suggestions``
without implementing AI estimation in the MVP.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal

PerformerType = Literal["female", "male", "other", "unknown"]
ScrapeStatus = Literal["ok", "partial", "blocked", "not_found", "error", "manual"]
ExtractionMethod = Literal[
    "html_structured",
    "json_ld",
    "meta_tag",
    "labeled_text",
    "manual",
]
ConfidenceLevel = Literal["high", "medium", "low"]

FEMALE_CORE_FIELDS: tuple[str, ...] = (
    "name",
    "height",
    "weight",
    "body_measurements",
    "cup_size",
    "hair_color",
    "eye_color",
    "nationality",
    "ethnicity",
)

MALE_CORE_FIELDS: tuple[str, ...] = (
    "name",
    "ethnicity",
    "penis_size",
)

DEFAULT_CORE_FIELDS: tuple[str, ...] = (
    "name",
    "height",
    "weight",
    "body_measurements",
    "cup_size",
    "hair_color",
    "eye_color",
    "nationality",
    "ethnicity",
)


def utc_now_iso() -> str:
    """Return current UTC timestamp as an ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass
class FieldAttribution:
    """Provenance metadata recorded for each retrieved or manually set field."""

    source_name: str
    source_url: str | None
    retrieved_at: str
    raw_value: str | None
    method: ExtractionMethod
    confidence: ConfidenceLevel | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class HeightMeasurement:
    raw: str
    cm: float | None = None
    inches: float | None = None
    feet_inches: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class WeightMeasurement:
    raw: str
    kg: float | None = None
    lbs: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class BodyMeasurements:
    raw: str
    bust_inches: float | None = None
    waist_inches: float | None = None
    hips_inches: float | None = None
    bust_cm: float | None = None
    waist_cm: float | None = None
    hips_cm: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class CupSizeInfo:
    """Published bra/cup metadata.

    Categorization is kept non-numeric so dashboards do not average labels
    like 'Small', 'Medium', or 'Large' as arbitrary numbers.
    """

    raw: str
    band: int | None = None
    cup: str | None = None
    breast_type: str | None = None  # e.g., "natural" or "enhanced" if explicitly stated
    size_category: str | None = None  # Only populated if explicitly stated on source

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class LengthMeasurement:
    """Normalized length metadata (e.g., explicitly published male performer size)."""

    raw: str
    inches: float | None = None
    cm: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class AISuggestionHook:
    """Schema-only placeholder for future attributable missing-data suggestions.

    Not populated in the MVP. AI must never estimate body measurements from
    photographs or fabricate missing values.
    """

    field: str
    suggested_value: Any
    source_name: str
    source_url: str | None
    confidence: ConfidenceLevel | None = None
    verified_by_user: bool = False
    notes: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class PerformerProfile:
    """Canonical structured performer metadata record (text-only)."""

    name: str | None = None
    aliases: list[str] = field(default_factory=list)
    profile_url: str | None = None
    performer_type: PerformerType = "unknown"
    height: HeightMeasurement | None = None
    weight: WeightMeasurement | None = None
    body_measurements: BodyMeasurements | None = None
    cup_size: CupSizeInfo | None = None
    hair_color: str | None = None
    eye_color: str | None = None
    nationality: str | None = None
    ethnicity: str | None = None
    penis_size: LengthMeasurement | None = None
    bio_attributes: dict[str, str | None] = field(default_factory=dict)
    tags: list[str] = field(default_factory=list)
    source: str = "babepedia"
    retrieved_at: str = field(default_factory=utc_now_iso)
    scrape_status: ScrapeStatus = "partial"
    scrape_error: str | None = None
    canonical_id: str | None = None
    field_sources: dict[str, FieldAttribution] = field(default_factory=dict)
    manual_overrides: dict[str, Any] = field(default_factory=dict)
    missing_fields: list[str] = field(default_factory=list)
    ai_suggestions: list[AISuggestionHook] = field(default_factory=list)

    def compute_missing_fields(self) -> list[str]:
        """Identify core profile fields that are currently null."""
        if self.performer_type == "male":
            core = MALE_CORE_FIELDS
        elif self.performer_type == "female":
            core = FEMALE_CORE_FIELDS
        else:
            core = DEFAULT_CORE_FIELDS
        missing: list[str] = []
        for field_name in core:
            value = getattr(self, field_name)
            if value is None or (isinstance(value, str) and not value.strip()):
                missing.append(field_name)
        self.missing_fields = missing
        return missing

    def to_dict(self) -> dict[str, Any]:
        self.compute_missing_fields()
        return asdict(self)


@dataclass
class SceneMetadataRecord:
    """Structured scene metadata & tags extracted from public text (no media)."""

    title: str | None = None
    source_url: str | None = None
    studio: str | None = None
    performers: list[str] = field(default_factory=list)
    release_date: str | None = None
    duration_seconds: int | None = None
    tags: list[str] = field(default_factory=list)
    content_categories: list[str] = field(default_factory=list)
    source: str = "paste"
    retrieved_at: str = field(default_factory=utc_now_iso)
    field_sources: dict[str, FieldAttribution] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ScrapeResult:
    """Outcome wrapper returned by scraper entrypoints."""

    status: ScrapeStatus
    profile: PerformerProfile | None = None
    error: str | None = None
    http_status: int | None = None
    fallback_instructions: str | None = None
    matched_existing_id: str | None = None
    match_reason: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "profile": self.profile.to_dict() if self.profile else None,
            "error": self.error,
            "http_status": self.http_status,
            "fallback_instructions": self.fallback_instructions,
            "matched_existing_id": self.matched_existing_id,
            "match_reason": self.match_reason,
        }
