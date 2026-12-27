"""HTML and labeled-text parsers for public performer & scene metadata.

Explicitly ignores images, videos, audio, iframes, and scripts (except
``application/ld+json`` structured metadata). Only non-explicit published
text fields are extracted.
"""

from __future__ import annotations

import json
import re
from html.parser import HTMLParser
from typing import Any

from .normalizer import (
    clean_text,
    normalize_aliases,
    normalize_body_measurements,
    normalize_color,
    normalize_cup_size,
    normalize_ethnicity,
    normalize_height,
    normalize_length,
    normalize_nationality,
    normalize_scene_categories,
    normalize_tags,
    normalize_weight,
)
from .schemas import (
    ExtractionMethod,
    FieldAttribution,
    PerformerProfile,
    PerformerType,
    SceneMetadataRecord,
    utc_now_iso,
)

# Tags whose contents are ignored when extracting visible text.
_SKIP_TAGS = frozenset({"script", "style", "noscript", "svg", "video", "audio", "iframe"})
# Void media tags have no closing tag and must not alter skip depth.
_VOID_MEDIA_TAGS = frozenset({"img", "source", "track", "embed"})

_LABEL_TO_FIELD: dict[str, str] = {
    "name": "name",
    "stage name": "name",
    "performer": "name",
    "babe": "name",
    "alias": "aliases",
    "aliases": "aliases",
    "aka": "aliases",
    "a.k.a.": "aliases",
    "also known as": "aliases",
    "height": "height",
    "weight": "weight",
    "measurements": "body_measurements",
    "body measurements": "body_measurements",
    "stats": "body_measurements",
    "bra size": "cup_size",
    "bra/cup size": "cup_size",
    "cup size": "cup_size",
    "boobs": "cup_size",
    "breast size": "cup_size",
    "breasts": "breast_type_note",
    "breast type": "breast_type_note",
    "hair color": "hair_color",
    "hair colour": "hair_color",
    "hair": "hair_color",
    "eye color": "eye_color",
    "eye colour": "eye_color",
    "eyes": "eye_color",
    "nationality": "nationality",
    "country": "nationality",
    "ethnicity": "ethnicity",
    "race": "ethnicity",
    "origin": "ethnicity",
    "penis size": "penis_size",
    "dick size": "penis_size",
    "cock size": "penis_size",
    "member size": "penis_size",
    "length": "penis_size",
    "size": "penis_size",
    "tags": "tags",
    "categories": "tags",
    "genres": "tags",
    "birthplace": "bio:birth_place",
    "birth place": "bio:birth_place",
    "born": "bio:born",
    "profession": "bio:profession",
    "years active": "bio:years_active",
    "body type": "bio:body_type",
    "tattoos": "bio:tattoos",
    "piercings": "bio:piercings",
    "profile url": "profile_url",
    "url": "profile_url",
    "link": "profile_url",
    "source url": "profile_url",
}

_SCENE_LABEL_MAP: dict[str, str] = {
    "title": "title",
    "scene title": "title",
    "scene": "title",
    "name": "title",
    "studio": "studio",
    "site": "studio",
    "producer": "studio",
    "performers": "performers",
    "performer": "performers",
    "actors": "performers",
    "models": "performers",
    "cast": "performers",
    "starring": "performers",
    "release date": "release_date",
    "released": "release_date",
    "date published": "release_date",
    "date": "release_date",
    "duration": "duration_seconds",
    "runtime": "duration_seconds",
    "run time": "duration_seconds",
    "length": "duration_seconds",
    "tags": "tags",
    "genres": "tags",
    "genre": "tags",
    "categories": "content_categories",
    "scene categories": "content_categories",
    "source url": "source_url",
    "url": "source_url",
}


class _BabepediaHtmlCollector(HTMLParser):
    """Lightweight stdlib HTML collector for text-only profile metadata."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}
        self.json_ld_blocks: list[str] = []
        self.title_parts: list[str] = []
        self.h1_parts: list[str] = []
        self.babename_parts: list[str] = []
        self.aka_items: list[str] = []
        self.raw_pairs: list[tuple[str, str]] = []
        self.tag_items: list[str] = []

        self._skip_depth = 0
        self._in_json_ld = False
        self._json_ld_buf: list[str] = []
        self._in_title = False
        self._in_h1 = False
        self._in_babename = False

        self._in_biolist = 0
        self._in_aka_container = 0
        self._in_tags_container = 0
        self._in_li = False
        self._li_buf: list[str] = []
        self._in_label_span = False
        self._label_buf: list[str] = []

        self._in_tr = False
        self._current_row: list[str] = []
        self._in_cell = False
        self._cell_buf: list[str] = []

        self._in_dt = False
        self._dt_buf: list[str] = []
        self._in_dd = False
        self._dd_buf: list[str] = []
        self._last_dt: str | None = None

        self._in_a = False
        self._a_buf: list[str] = []
        self._a_href: str = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        elem_id = attr_map.get("id", "").lower()
        elem_class = attr_map.get("class", "").lower()

        if t == "meta":
            key = (attr_map.get("property") or attr_map.get("name") or "").lower()
            content = attr_map.get("content", "").strip()
            if key and content and key not in self.meta:
                self.meta[key] = content
            return

        if t == "script":
            if "application/ld+json" in attr_map.get("type", "").lower():
                self._in_json_ld = True
                self._json_ld_buf = []
            else:
                self._skip_depth += 1
            return

        if t in _VOID_MEDIA_TAGS:
            return

        if t in _SKIP_TAGS:
            self._skip_depth += 1
            return

        if self._skip_depth > 0:
            return

        if t == "title":
            self._in_title = True
        elif t == "h1":
            self._in_h1 = True
        if elem_id == "babename" or "babename" in elem_class.split():
            self._in_babename = True

        if elem_id in {"biolist", "bio", "info"} or "biolist" in elem_class.split():
            self._in_biolist += 1
        if elem_id in {"aka", "aliases"} or "aka" in elem_class.split():
            self._in_aka_container += 1
        if elem_id in {"tags", "categories", "taglist"} or "taglist" in elem_class.split():
            self._in_tags_container += 1

        if t == "li":
            self._in_li = True
            self._li_buf = []
        elif t in {"span", "strong", "b"} and self._in_li and (
            "label" in elem_class.split() or not self._li_buf
        ):
            self._in_label_span = True
            self._label_buf = []
        elif t == "tr":
            self._in_tr = True
            self._current_row = []
        elif t in {"th", "td"} and self._in_tr:
            self._in_cell = True
            self._cell_buf = []
        elif t == "dt":
            self._in_dt = True
            self._dt_buf = []
        elif t == "dd":
            self._in_dd = True
            self._dd_buf = []
        elif t == "a":
            self._in_a = True
            self._a_buf = []
            self._a_href = attr_map.get("href", "")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "script":
            if self._in_json_ld:
                self.json_ld_blocks.append("".join(self._json_ld_buf))
                self._in_json_ld = False
                self._json_ld_buf = []
            elif self._skip_depth > 0:
                self._skip_depth -= 1
            return

        if t in _SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
            return

        if self._skip_depth > 0:
            return

        if t == "title":
            self._in_title = False
        elif t == "h1":
            self._in_h1 = False
            self._in_babename = False
        elif t in {"span", "strong", "b"} and self._in_label_span:
            self._in_label_span = False
            if self._in_babename and t == "span":
                self._in_babename = False
        elif t == "li" and self._in_li:
            line = " ".join("".join(self._li_buf).split())
            label_text = " ".join("".join(self._label_buf).split()).rstrip(":").strip()
            if self._in_aka_container > 0 and line:
                self.aka_items.append(line)
            elif self._in_tags_container > 0 and line:
                self.tag_items.append(line)
            elif label_text and line.lower().startswith(label_text.lower()):
                val = line[len(label_text) :].lstrip(":–- ").strip()
                if val:
                    self.raw_pairs.append((label_text, val))
            elif ":" in line:
                k, v = line.split(":", 1)
                if k.strip() and v.strip():
                    self.raw_pairs.append((k.strip(), v.strip()))
            self._in_li = False
            self._li_buf = []
            self._label_buf = []
        elif t in {"th", "td"} and self._in_cell:
            self._current_row.append(" ".join("".join(self._cell_buf).split()))
            self._in_cell = False
            self._cell_buf = []
        elif t == "tr" and self._in_tr:
            if len(self._current_row) >= 2 and self._current_row[0] and self._current_row[1]:
                self.raw_pairs.append((self._current_row[0].rstrip(":"), self._current_row[1]))
            self._in_tr = False
            self._current_row = []
        elif t == "dt" and self._in_dt:
            self._last_dt = " ".join("".join(self._dt_buf).split()).rstrip(":")
            self._in_dt = False
            self._dt_buf = []
        elif t == "dd" and self._in_dd:
            val = " ".join("".join(self._dd_buf).split())
            if self._last_dt and val:
                self.raw_pairs.append((self._last_dt, val))
            self._last_dt = None
            self._in_dd = False
            self._dd_buf = []
        elif t == "a" and self._in_a:
            link_text = " ".join("".join(self._a_buf).split())
            if self._in_tags_container > 0 and link_text:
                self.tag_items.append(link_text)
            elif "/tag/" in self._a_href.lower() and link_text:
                self.tag_items.append(link_text)
            self._in_a = False
            self._a_buf = []
            self._a_href = ""
        elif t in {"ul", "ol", "div"}:
            if self._in_biolist > 0:
                self._in_biolist -= 1
            if self._in_aka_container > 0:
                self._in_aka_container -= 1
            if self._in_tags_container > 0:
                self._in_tags_container -= 1

    def handle_data(self, data: str) -> None:
        if self._in_json_ld:
            self._json_ld_buf.append(data)
            return
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        if self._in_h1:
            self.h1_parts.append(data)
        if self._in_babename:
            self.babename_parts.append(data)
        if self._in_li:
            self._li_buf.append(data)
        if self._in_label_span:
            self._label_buf.append(data)
        if self._in_cell:
            self._cell_buf.append(data)
        if self._in_dt:
            self._dt_buf.append(data)
        if self._in_dd:
            self._dd_buf.append(data)
        if self._in_a:
            self._a_buf.append(data)


def _collect_json_ld_objects(value: Any, out: list[dict[str, Any]], depth: int = 0) -> None:
    if depth > 8 or len(out) >= 200:
        return
    if isinstance(value, list):
        for item in value:
            _collect_json_ld_objects(item, out, depth + 1)
    elif isinstance(value, dict):
        out.append(value)
        for item in value.values():
            _collect_json_ld_objects(item, out, depth + 1)


def _record_field(
    profile: PerformerProfile,
    field_name: str,
    raw_value: str | None,
    source_name: str,
    source_url: str | None,
    retrieved_at: str,
    method: ExtractionMethod,
    confidence: str | None = "medium",
) -> None:
    profile.field_sources[field_name] = FieldAttribution(
        source_name=source_name,
        source_url=source_url,
        retrieved_at=retrieved_at,
        raw_value=raw_value,
        method=method,
        confidence=confidence,  # type: ignore[arg-type]
    )


def _apply_raw_pair(
    profile: PerformerProfile,
    label: str,
    raw_value: str,
    source_name: str,
    source_url: str | None,
    retrieved_at: str,
    method: ExtractionMethod,
    male_limited: bool,
) -> None:
    key = _LABEL_TO_FIELD.get(label.strip().lower())
    if not key:
        return
    cleaned = clean_text(raw_value, max_length=500)
    if not cleaned:
        return

    if male_limited and key not in {
        "name",
        "aliases",
        "ethnicity",
        "nationality",
        "penis_size",
        "profile_url",
        "tags",
    }:
        return

    if key == "name" and not profile.name:
        profile.name = cleaned[:180]
        _record_field(profile, "name", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "aliases":
        merged = normalize_aliases(list(profile.aliases) + [cleaned], profile.name)
        if merged != profile.aliases:
            profile.aliases = merged
            _record_field(profile, "aliases", cleaned, source_name, source_url, retrieved_at, method, "medium")
    elif key == "profile_url" and not profile.profile_url:
        if re.match(r"^https?://", cleaned, re.I):
            profile.profile_url = cleaned[:2048]
            _record_field(profile, "profile_url", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "height" and profile.height is None:
        parsed = normalize_height(cleaned)
        if parsed:
            profile.height = parsed
            _record_field(profile, "height", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "weight" and profile.weight is None:
        parsed = normalize_weight(cleaned)
        if parsed:
            profile.weight = parsed
            _record_field(profile, "weight", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "body_measurements" and profile.body_measurements is None:
        meas, embedded_cup = normalize_body_measurements(cleaned)
        if meas:
            profile.body_measurements = meas
            _record_field(
                profile,
                "body_measurements",
                cleaned,
                source_name,
                source_url,
                retrieved_at,
                method,
                "high",
            )
        if embedded_cup and profile.cup_size is None:
            profile.cup_size = embedded_cup
            _record_field(
                profile,
                "cup_size",
                embedded_cup.raw,
                source_name,
                source_url,
                retrieved_at,
                method,
                "high",
            )
    elif key == "cup_size":
        parsed = normalize_cup_size(cleaned)
        if parsed:
            if profile.cup_size is None:
                profile.cup_size = parsed
                _record_field(profile, "cup_size", cleaned, source_name, source_url, retrieved_at, method, "high")
            else:
                updated = False
                if profile.cup_size.band is None and parsed.band is not None:
                    profile.cup_size.band = parsed.band
                    updated = True
                if profile.cup_size.cup is None and parsed.cup is not None:
                    profile.cup_size.cup = parsed.cup
                    updated = True
                if profile.cup_size.breast_type is None and parsed.breast_type is not None:
                    profile.cup_size.breast_type = parsed.breast_type
                    updated = True
                if profile.cup_size.size_category is None and parsed.size_category is not None:
                    profile.cup_size.size_category = parsed.size_category
                    updated = True
                if updated:
                    profile.cup_size.raw = parsed.raw
                    _record_field(profile, "cup_size", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "breast_type_note":
        parsed = normalize_cup_size(cleaned)
        if parsed and parsed.breast_type:
            if profile.cup_size is None:
                profile.cup_size = parsed
                _record_field(profile, "cup_size", cleaned, source_name, source_url, retrieved_at, method, "medium")
            elif profile.cup_size.breast_type is None:
                profile.cup_size.breast_type = parsed.breast_type
    elif key == "hair_color" and profile.hair_color is None:
        parsed = normalize_color(cleaned)
        if parsed:
            profile.hair_color = parsed
            _record_field(profile, "hair_color", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "eye_color" and profile.eye_color is None:
        parsed = normalize_color(cleaned)
        if parsed:
            profile.eye_color = parsed
            _record_field(profile, "eye_color", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "nationality" and profile.nationality is None:
        parsed = normalize_nationality(cleaned)
        if parsed:
            profile.nationality = parsed
            _record_field(profile, "nationality", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "ethnicity" and profile.ethnicity is None:
        parsed = normalize_ethnicity(cleaned)
        if parsed:
            profile.ethnicity = parsed
            _record_field(profile, "ethnicity", cleaned, source_name, source_url, retrieved_at, method, "high")
    elif key == "penis_size" and profile.penis_size is None:
        parsed = normalize_length(cleaned)
        if parsed:
            profile.penis_size = parsed
            _record_field(profile, "penis_size", cleaned, source_name, source_url, retrieved_at, method, "medium")
    elif key == "tags":
        merged_tags = normalize_tags(list(profile.tags) + [cleaned])
        if merged_tags != profile.tags:
            profile.tags = merged_tags
            _record_field(profile, "tags", cleaned, source_name, source_url, retrieved_at, method, "medium")
    elif key.startswith("bio:"):
        bio_key = key.split(":", 1)[1]
        if bio_key not in profile.bio_attributes:
            profile.bio_attributes[bio_key] = cleaned
            _record_field(profile, key, cleaned, source_name, source_url, retrieved_at, method, "medium")


def _clean_page_title(raw_title: str | None) -> str | None:
    text = clean_text(raw_title, max_length=200)
    if not text:
        return None
    # Strip common site suffixes like " - Babepedia" or " | Babepedia".
    text = re.sub(r"\s*[-|–]\s*Babepedia.*$", "", text, flags=re.I).strip()
    return text or None


def _finalize_status(profile: PerformerProfile) -> PerformerProfile:
    missing = profile.compute_missing_fields()
    if not profile.name:
        profile.scrape_status = "error"
        profile.scrape_error = profile.scrape_error or "Could not extract performer name."
    elif len(missing) == 0:
        profile.scrape_status = "ok"
    else:
        profile.scrape_status = "partial"
    return profile


def parse_performer_html(
    html: str,
    source_url: str | None = None,
    requested_name: str | None = None,
    performer_type: PerformerType = "unknown",
    source_name: str = "babepedia",
    retrieved_at: str | None = None,
) -> PerformerProfile:
    """Parse structured text-only performer metadata from HTML."""
    ts = retrieved_at or utc_now_iso()
    male_limited = performer_type == "male"
    collector = _BabepediaHtmlCollector()
    collector.feed(html)
    collector.close()

    profile = PerformerProfile(
        profile_url=source_url,
        performer_type=performer_type,
        source=source_name,
        retrieved_at=ts,
    )
    if source_url:
        _record_field(profile, "profile_url", source_url, source_name, source_url, ts, "html_structured", "high")

    # 1. JSON-LD Person objects (highest structural reliability)
    ld_objects: list[dict[str, Any]] = []
    for block in collector.json_ld_blocks:
        try:
            _collect_json_ld_objects(json.loads(block), ld_objects)
        except json.JSONDecodeError:
            continue

    for obj in ld_objects:
        obj_type = obj.get("@type")
        types = obj_type if isinstance(obj_type, list) else [obj_type]
        if not any(isinstance(t, str) and t.lower() == "person" for t in types):
            continue
        ld_name = clean_text(str(obj.get("name", ""))) if isinstance(obj.get("name"), str) else None
        if ld_name and not profile.name:
            profile.name = ld_name[:180]
            _record_field(profile, "name", ld_name, source_name, source_url, ts, "json_ld", "high")
        alt = obj.get("alternateName")
        if alt:
            alt_list = alt if isinstance(alt, list) else [alt]
            merged = normalize_aliases(list(profile.aliases) + [str(a) for a in alt_list], profile.name)
            if merged != profile.aliases:
                profile.aliases = merged
                _record_field(
                    profile,
                    "aliases",
                    ", ".join(str(a) for a in alt_list),
                    source_name,
                    source_url,
                    ts,
                    "json_ld",
                    "high",
                )
        nat = obj.get("nationality")
        if nat and not profile.nationality:
            nat_str = nat.get("name") if isinstance(nat, dict) else str(nat)
            parsed_nat = normalize_nationality(nat_str)
            if parsed_nat:
                profile.nationality = parsed_nat
                _record_field(profile, "nationality", str(nat_str), source_name, source_url, ts, "json_ld", "high")
        if not male_limited:
            for field_key in ("height", "weight"):
                raw_ld_val = obj.get(field_key)
                if raw_ld_val is not None:
                    val_str = raw_ld_val.get("value") if isinstance(raw_ld_val, dict) else str(raw_ld_val)
                    _apply_raw_pair(profile, field_key, str(val_str), source_name, source_url, ts, "json_ld", False)

    # 2. Heading / babename / meta title fallback for performer name
    if not profile.name:
        candidates: list[tuple[str | None, ExtractionMethod]] = [
            (clean_text("".join(collector.babename_parts), 180), "html_structured"),
            (clean_text("".join(collector.h1_parts), 180), "html_structured"),
            (_clean_page_title(collector.meta.get("og:title")), "meta_tag"),
            (_clean_page_title("".join(collector.title_parts)), "meta_tag"),
        ]
        for cand, method in candidates:
            if cand:
                profile.name = cand
                _record_field(profile, "name", cand, source_name, source_url, ts, method, "high")
                break
    if not profile.name and requested_name:
        cleaned_req = clean_text(requested_name, 180)
        if cleaned_req:
            profile.name = cleaned_req
            _record_field(profile, "name", cleaned_req, "user_input", source_url, ts, "manual", "medium")

    # 3. Structured bio pairs (<li>, <tr>, <dt>/<dd>)
    for label, value in collector.raw_pairs:
        _apply_raw_pair(profile, label, value, source_name, source_url, ts, "html_structured", male_limited)

    # 4. AKA list container
    if collector.aka_items:
        merged = normalize_aliases(list(profile.aliases) + collector.aka_items, profile.name)
        if merged != profile.aliases:
            profile.aliases = merged
            _record_field(
                profile,
                "aliases",
                ", ".join(collector.aka_items),
                source_name,
                source_url,
                ts,
                "html_structured",
                "high",
            )

    # 5. Non-explicit tags container
    if collector.tag_items:
        merged_tags = normalize_tags(list(profile.tags) + collector.tag_items)
        if merged_tags != profile.tags:
            profile.tags = merged_tags
            _record_field(
                profile,
                "tags",
                ", ".join(collector.tag_items),
                source_name,
                source_url,
                ts,
                "html_structured",
                "medium",
            )

    return _finalize_status(profile)


def parse_performer_text(
    text: str,
    source_url: str | None = None,
    performer_type: PerformerType = "unknown",
    source_name: str = "manual_paste",
    retrieved_at: str | None = None,
) -> PerformerProfile:
    """Parse pasted labeled profile text safely in offline/fallback mode."""
    ts = retrieved_at or utc_now_iso()
    male_limited = performer_type == "male"
    profile = PerformerProfile(
        profile_url=source_url,
        performer_type=performer_type,
        source=source_name,
        retrieved_at=ts,
    )
    if source_url:
        _record_field(profile, "profile_url", source_url, source_name, source_url, ts, "labeled_text", "medium")

    lines = [line.strip() for line in text.splitlines() if line.strip()]
    index = 0
    while index < len(lines):
        line = lines[index]
        match = re.match(r"^([A-Za-z][A-Za-z0-9 /\-.]{0,35})\s*[:\-–]\s*(.+)$", line)
        if match:
            label, value = match.group(1).strip(), match.group(2).strip()
            _apply_raw_pair(profile, label, value, source_name, source_url, ts, "labeled_text", male_limited)
        else:
            bare_label = line.rstrip(":：").strip().lower()
            if bare_label in _LABEL_TO_FIELD and index + 1 < len(lines):
                next_line = lines[index + 1]
                _apply_raw_pair(
                    profile,
                    bare_label,
                    next_line,
                    source_name,
                    source_url,
                    ts,
                    "labeled_text",
                    male_limited,
                )
                index += 1
        index += 1

    # Detect bare URL in pasted text if Profile URL label was omitted.
    if not profile.profile_url:
        url_match = re.search(r"https?://[^\s<>\"']+", text)
        if url_match:
            candidate_url = url_match.group(0).rstrip(".,);]")
            profile.profile_url = candidate_url[:2048]
            _record_field(profile, "profile_url", candidate_url, source_name, candidate_url, ts, "labeled_text", "medium")

    return _finalize_status(profile)


def _parse_duration_seconds(raw: str) -> int | None:
    clock = re.search(r"(?:(\d{1,2}):)?(\d{1,2}):(\d{2})", raw)
    if clock:
        secs = int(clock.group(1) or 0) * 3600 + int(clock.group(2)) * 60 + int(clock.group(3))
        return secs if 0 < secs <= 86400 else None
    hours = float(m.group(1)) if (m := re.search(r"(\d+(?:\.\d+)?)\s*h(?:ours?)?", raw, re.I)) else 0.0
    mins = float(m.group(1)) if (m := re.search(r"(\d+(?:\.\d+)?)\s*m(?:in(?:utes?)?)?", raw, re.I)) else 0.0
    secs = float(m.group(1)) if (m := re.search(r"(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?", raw, re.I)) else 0.0
    total = int(round(hours * 3600 + mins * 60 + secs))
    return total if 0 < total <= 86400 else None


def parse_scene_text(
    text: str,
    source_url: str | None = None,
    source_name: str = "scene_paste",
    retrieved_at: str | None = None,
) -> SceneMetadataRecord:
    """Parse structured scene metadata and tags from pasted text."""
    ts = retrieved_at or utc_now_iso()
    record = SceneMetadataRecord(
        source_url=source_url,
        source=source_name,
        retrieved_at=ts,
    )
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        match = re.match(r"^([A-Za-z][A-Za-z0-9 /\-.]{0,35})\s*[:\-–]\s*(.+)$", stripped)
        if not match:
            continue
        label = match.group(1).strip().lower()
        raw_val = match.group(2).strip()
        field_key = _SCENE_LABEL_MAP.get(label)
        if not field_key:
            continue
        cleaned = clean_text(raw_val, max_length=1000)
        if not cleaned:
            continue

        if field_key == "title":
            record.title = cleaned[:300]
        elif field_key == "studio":
            record.studio = cleaned[:180]
        elif field_key == "performers":
            record.performers = normalize_tags(cleaned, max_tags=40)
        elif field_key == "release_date":
            iso = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", cleaned)
            if iso:
                record.release_date = iso.group(1)
        elif field_key == "duration_seconds":
            record.duration_seconds = _parse_duration_seconds(cleaned)
        elif field_key == "tags":
            record.tags = normalize_tags(list(record.tags) + [cleaned], max_tags=40)
        elif field_key == "content_categories":
            record.content_categories = normalize_scene_categories(cleaned)
        elif field_key == "source_url" and re.match(r"^https?://", cleaned, re.I):
            record.source_url = cleaned[:2048]

        record.field_sources[field_key] = FieldAttribution(
            source_name=source_name,
            source_url=record.source_url,
            retrieved_at=ts,
            raw_value=cleaned,
            method="labeled_text",
            confidence="medium",
        )
    return record
