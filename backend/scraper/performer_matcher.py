"""Canonical performer deduplication, alias matching, and reusable JSON cache."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Literal

from .normalizer import apply_manual_overrides, normalize_aliases, normalize_match_key, normalize_tags, normalize_url_key
from .schemas import (
    BodyMeasurements,
    CupSizeInfo,
    FieldAttribution,
    HeightMeasurement,
    LengthMeasurement,
    PerformerProfile,
    WeightMeasurement,
    utc_now_iso,
)

MatchType = Literal["url", "exact_name", "alias", "fuzzy_candidate", "none"]


@dataclass
class MatchResult:
    """Result of matching a candidate performer against existing records."""

    match_type: MatchType
    matched_profile: PerformerProfile | None = None
    score: float = 0.0
    reason: str | None = None


def _all_keys(profile: PerformerProfile) -> tuple[str, set[str]]:
    name_key = normalize_match_key(profile.name)
    alias_keys = {k for alias in profile.aliases if (k := normalize_match_key(alias))}
    if name_key:
        alias_keys.discard(name_key)
    return name_key, alias_keys


def match_performer(
    candidate: PerformerProfile | str,
    existing_profiles: list[PerformerProfile],
    fuzzy_threshold: float = 0.92,
) -> MatchResult:
    """Match a performer by profile URL, canonical name, or alias.

    Fuzzy matches are returned as ``fuzzy_candidate`` so callers can ask the
    user to confirm rather than silently merging distinct people.
    """
    if isinstance(candidate, str):
        cand_profile = PerformerProfile(name=candidate)
    else:
        cand_profile = candidate

    cand_url = normalize_url_key(cand_profile.profile_url)
    cand_name_key, cand_alias_keys = _all_keys(cand_profile)
    cand_all_keys = ({cand_name_key} if cand_name_key else set()) | cand_alias_keys

    # 1. Exact normalized profile URL
    if cand_url:
        for existing in existing_profiles:
            if normalize_url_key(existing.profile_url) == cand_url:
                return MatchResult(
                    match_type="url",
                    matched_profile=existing,
                    score=1.0,
                    reason=f"Matched normalized profile URL: {cand_url}",
                )

    # 2. Exact normalized canonical name
    if cand_name_key:
        for existing in existing_profiles:
            ex_name_key, _ = _all_keys(existing)
            if ex_name_key and ex_name_key == cand_name_key:
                return MatchResult(
                    match_type="exact_name",
                    matched_profile=existing,
                    score=1.0,
                    reason=f"Matched canonical name: '{existing.name}'",
                )

    # 3. Cross-match aliases (candidate name in existing aliases, or vice versa, or shared alias)
    if cand_all_keys:
        for existing in existing_profiles:
            ex_name_key, ex_alias_keys = _all_keys(existing)
            ex_all_keys = ({ex_name_key} if ex_name_key else set()) | ex_alias_keys
            overlap = cand_all_keys & ex_all_keys
            if overlap:
                shared = sorted(overlap)[0]
                return MatchResult(
                    match_type="alias",
                    matched_profile=existing,
                    score=0.98,
                    reason=f"Matched alias/name key '{shared}' on '{existing.name}'",
                )

    # 4. High-similarity fuzzy candidate (never auto-merged)
    if cand_name_key:
        best_profile: PerformerProfile | None = None
        best_score = 0.0
        for existing in existing_profiles:
            ex_name_key, ex_alias_keys = _all_keys(existing)
            for key in ([ex_name_key] if ex_name_key else []) + sorted(ex_alias_keys):
                score = SequenceMatcher(None, cand_name_key, key).ratio()
                if score > best_score:
                    best_score = score
                    best_profile = existing
        if best_profile is not None and best_score >= fuzzy_threshold:
            return MatchResult(
                match_type="fuzzy_candidate",
                matched_profile=best_profile,
                score=round(best_score, 3),
                reason=f"Possible match with '{best_profile.name}' (similarity {best_score:.2f}); confirm manually.",
            )

    return MatchResult(match_type="none", matched_profile=None, score=0.0, reason=None)


def merge_performer_records(
    existing: PerformerProfile,
    incoming: PerformerProfile,
) -> PerformerProfile:
    """Merge newly scraped metadata into an existing canonical record.

    - Preserves ``existing.canonical_id`` and ``existing.manual_overrides``.
    - Never overwrites fields that were manually corrected by the user.
    - Combines unique aliases and tags.
    - Updates null fields with incoming verified values and preserves provenance.
    """
    manual_locked = set(existing.manual_overrides.keys()) | {
        k for k, src in existing.field_sources.items() if src.source_name == "manual"
    }

    canonical_id = existing.canonical_id or incoming.canonical_id or str(uuid.uuid4())
    merged = PerformerProfile(
        canonical_id=canonical_id,
        name=existing.name or incoming.name,
        profile_url=existing.profile_url or incoming.profile_url,
        performer_type=(
            existing.performer_type
            if existing.performer_type != "unknown"
            else incoming.performer_type
        ),
        aliases=normalize_aliases(
            list(existing.aliases) + list(incoming.aliases) + ([incoming.name] if incoming.name else []),
            existing.name or incoming.name,
        ),
        height=existing.height,
        weight=existing.weight,
        body_measurements=existing.body_measurements,
        cup_size=existing.cup_size,
        hair_color=existing.hair_color,
        eye_color=existing.eye_color,
        nationality=existing.nationality,
        ethnicity=existing.ethnicity,
        penis_size=existing.penis_size,
        bio_attributes=dict(existing.bio_attributes),
        tags=normalize_tags(list(existing.tags) + list(incoming.tags)),
        source=existing.source if existing.source == "manual" else incoming.source,
        retrieved_at=incoming.retrieved_at or existing.retrieved_at,
        scrape_status=incoming.scrape_status,
        scrape_error=incoming.scrape_error,
        field_sources=dict(existing.field_sources),
        manual_overrides=dict(existing.manual_overrides),
        ai_suggestions=list(existing.ai_suggestions),
    )

    fillable_fields = (
        "height",
        "weight",
        "body_measurements",
        "cup_size",
        "hair_color",
        "eye_color",
        "nationality",
        "ethnicity",
        "penis_size",
        "profile_url",
    )
    for field_name in fillable_fields:
        if field_name in manual_locked:
            continue
        inc_val = getattr(incoming, field_name)
        cur_val = getattr(merged, field_name)
        if inc_val is not None and (cur_val is None or field_name == "profile_url" and not cur_val):
            setattr(merged, field_name, inc_val)
            if field_name in incoming.field_sources:
                merged.field_sources[field_name] = incoming.field_sources[field_name]

    for bio_key, bio_val in incoming.bio_attributes.items():
        if bio_key not in merged.bio_attributes and bio_val is not None:
            merged.bio_attributes[bio_key] = bio_val
            src_key = f"bio:{bio_key}"
            if src_key in incoming.field_sources:
                merged.field_sources[src_key] = incoming.field_sources[src_key]

    if "aliases" in incoming.field_sources and "aliases" not in manual_locked:
        merged.field_sources.setdefault("aliases", incoming.field_sources["aliases"])
    if "tags" in incoming.field_sources and "tags" not in manual_locked:
        merged.field_sources.setdefault("tags", incoming.field_sources["tags"])

    # Re-apply manual overrides defensively to guarantee precedence.
    if existing.manual_overrides:
        apply_manual_overrides(merged, existing.manual_overrides, timestamp=utc_now_iso())

    merged.compute_missing_fields()
    return merged


def _profile_from_dict(data: dict[str, Any]) -> PerformerProfile:
    field_sources: dict[str, FieldAttribution] = {}
    for k, v in (data.get("field_sources") or {}).items():
        if isinstance(v, dict):
            field_sources[k] = FieldAttribution(**v)

    return PerformerProfile(
        canonical_id=data.get("canonical_id"),
        name=data.get("name"),
        aliases=list(data.get("aliases") or []),
        profile_url=data.get("profile_url"),
        performer_type=data.get("performer_type") or "unknown",
        height=HeightMeasurement(**data["height"]) if isinstance(data.get("height"), dict) else None,
        weight=WeightMeasurement(**data["weight"]) if isinstance(data.get("weight"), dict) else None,
        body_measurements=(
            BodyMeasurements(**data["body_measurements"])
            if isinstance(data.get("body_measurements"), dict)
            else None
        ),
        cup_size=CupSizeInfo(**data["cup_size"]) if isinstance(data.get("cup_size"), dict) else None,
        hair_color=data.get("hair_color"),
        eye_color=data.get("eye_color"),
        nationality=data.get("nationality"),
        ethnicity=data.get("ethnicity"),
        penis_size=LengthMeasurement(**data["penis_size"]) if isinstance(data.get("penis_size"), dict) else None,
        bio_attributes=dict(data.get("bio_attributes") or {}),
        tags=list(data.get("tags") or []),
        source=data.get("source") or "babepedia",
        retrieved_at=data.get("retrieved_at") or utc_now_iso(),
        scrape_status=data.get("scrape_status") or "partial",
        scrape_error=data.get("scrape_error"),
        field_sources=field_sources,
        manual_overrides=dict(data.get("manual_overrides") or {}),
        missing_fields=list(data.get("missing_fields") or []),
        ai_suggestions=[],
    )


class PerformerCache:
    """Reusable local JSON store so previously scraped performers are looked up instantly."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.profiles: list[PerformerProfile] = []
        if self.path.exists():
            self.load()

    def load(self) -> list[PerformerProfile]:
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        items = raw.get("performers", raw) if isinstance(raw, dict) else raw
        self.profiles = [_profile_from_dict(item) for item in items if isinstance(item, dict)]
        return self.profiles

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "updated_at": utc_now_iso(),
            "performers": [p.to_dict() for p in self.profiles],
        }
        self.path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    def find(self, candidate: PerformerProfile | str) -> MatchResult:
        return match_performer(candidate, self.profiles)

    def upsert(self, incoming: PerformerProfile) -> tuple[PerformerProfile, MatchResult]:
        match = match_performer(incoming, self.profiles)
        if match.match_type in {"url", "exact_name", "alias"} and match.matched_profile is not None:
            merged = merge_performer_records(match.matched_profile, incoming)
            idx = self.profiles.index(match.matched_profile)
            self.profiles[idx] = merged
            self.save()
            return merged, match
        if not incoming.canonical_id:
            incoming.canonical_id = str(uuid.uuid4())
        incoming.compute_missing_fields()
        self.profiles.append(incoming)
        self.save()
        return incoming, match
