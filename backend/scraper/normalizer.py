"""Normalization helpers for inconsistent performer profile formats.

Rules:
- Never fabricate missing values; return ``None`` when input is absent,
  unparseable, ambiguous, or outside realistic bounds.
- Preserve the raw published string alongside normalized numeric values.
- Keep categorical labels categorical (do not map labels to arbitrary numbers).
"""

from __future__ import annotations

import html as html_lib
import re
import unicodedata
from typing import Any
from urllib.parse import urlsplit, urlunsplit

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

CM_PER_INCH = 2.54
KG_PER_LB = 0.45359237
KG_PER_STONE = 6.35029318

_COLOR_SYNONYMS: dict[str, str] = {
    "blond": "blonde",
    "blonde": "blonde",
    "golden blonde": "blonde",
    "dirty blonde": "dirty blonde",
    "strawberry blonde": "strawberry blonde",
    "platinum blonde": "platinum blonde",
    "brunet": "brown",
    "brunette": "brown",
    "brown": "brown",
    "dark brown": "dark brown",
    "light brown": "light brown",
    "black": "black",
    "raven": "black",
    "red": "red",
    "redhead": "red",
    "auburn": "auburn",
    "ginger": "red",
    "grey": "gray",
    "gray": "gray",
    "hazel": "hazel",
    "blue": "blue",
    "green": "green",
    "amber": "amber",
    "other": "other",
}

CONTROLLED_SCENE_CATEGORIES: frozenset[str] = frozenset(
    {
        "vaginal",
        "anal",
        "double-penetration",
        "oral",
        "solo",
        "threesome",
        "gangbang",
        "group-scene",
        "pregnancy-roleplay",
    }
)

_UNKNOWN_TOKENS: frozenset[str] = frozenset(
    {"", "-", "—", "–", "n/a", "na", "none", "null", "unknown", "?", "tbd", "not available"}
)


def clean_text(raw: str | None, max_length: int = 500) -> str | None:
    """Decode HTML entities, collapse whitespace, and treat unknown tokens as None."""
    if raw is None:
        return None
    text = html_lib.unescape(str(raw))
    text = re.sub(r"[\x00-\x1f\x7f]", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if text.lower() in _UNKNOWN_TOKENS:
        return None
    return text[:max_length]


def normalize_match_key(value: str | None) -> str:
    """Return a folded key suitable for alias/name deduplication."""
    text = clean_text(value, max_length=250)
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFKD", text)
    ascii_folded = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    ascii_folded = ascii_folded.lower()
    ascii_folded = re.sub(r"[^a-z0-9]+", " ", ascii_folded)
    return re.sub(r"\s+", " ", ascii_folded).strip()


def normalize_url_key(url: str | None) -> str:
    """Normalize a profile URL for exact deduplication comparison."""
    text = clean_text(url, max_length=2048)
    if not text:
        return ""
    parts = urlsplit(text)
    if not parts.scheme or not parts.netloc:
        return ""
    scheme = parts.scheme.lower()
    netloc = parts.netloc.lower()
    if netloc.startswith("www."):
        netloc = netloc[4:]
    path = parts.path.rstrip("/")
    return urlunsplit((scheme, netloc, path, "", ""))


def normalize_aliases(
    raw: str | list[str] | tuple[str, ...] | None,
    canonical_name: str | None = None,
) -> list[str]:
    """Split, clean, and deduplicate aliases while excluding the canonical name."""
    if raw is None:
        return []
    if isinstance(raw, str):
        # Split on commas, semicolons, pipes, newlines, or explicit "a.k.a." markers.
        chunks = re.split(
            r"(?:[,;|\n]+|\b(?:a\.k\.a\.?|aka|also known as)(?=\s|$))",
            raw,
            flags=re.I,
        )
    else:
        chunks = []
        for item in raw:
            chunks.extend(
                re.split(
                    r"(?:[,;|\n]+|\b(?:a\.k\.a\.?|aka|also known as)(?=\s|$))",
                    str(item),
                    flags=re.I,
                )
            )

    canonical_key = normalize_match_key(canonical_name)
    seen: set[str] = set()
    aliases: list[str] = []
    for chunk in chunks:
        cleaned = clean_text(chunk, max_length=180)
        if not cleaned:
            continue
        cleaned = cleaned.strip(" \"'()[]")
        key = normalize_match_key(cleaned)
        if not key or key == canonical_key or key in seen:
            continue
        seen.add(key)
        aliases.append(cleaned)
        if len(aliases) >= 40:
            break
    return aliases


def normalize_height(raw: str | None) -> HeightMeasurement | None:
    """Parse metric or imperial height strings into HeightMeasurement."""
    text = clean_text(raw, max_length=120)
    if not text:
        return None

    normalized = (
        text.replace("′", "'")
        .replace("’", "'")
        .replace("″", '"')
        .replace("“", '"')
        .replace("”", '"')
    )

    cm_val: float | None = None
    in_val: float | None = None

    cm_match = re.search(r"(\d{3}(?:\.\d+)?)\s*cm\b", normalized, re.I)
    if cm_match:
        candidate = float(cm_match.group(1))
        if 100 <= candidate <= 250:
            cm_val = round(candidate, 1)

    m_match = re.search(r"\b(1\.\d{2}|2\.\d{2})\s*m\b", normalized, re.I)
    if cm_val is None and m_match:
        candidate = float(m_match.group(1)) * 100.0
        if 100 <= candidate <= 250:
            cm_val = round(candidate, 1)

    ft_in_match = re.search(
        r"\b([3-8])\s*(?:'|ft\.?|feet)\s*(\d{1,2}(?:\.\d+)?)\s*(?:\"|in\.?|inches)?\b",
        normalized,
        re.I,
    )
    if ft_in_match:
        feet = int(ft_in_match.group(1))
        inches_rem = float(ft_in_match.group(2))
        if 0 <= inches_rem < 12:
            candidate_in = feet * 12 + inches_rem
            if 40 <= candidate_in <= 98:
                in_val = round(candidate_in, 2)
    else:
        total_in_match = re.search(r"\b(\d{2}(?:\.\d+)?)\s*(?:in\.?|inches|\")\b", normalized, re.I)
        if total_in_match:
            candidate_in = float(total_in_match.group(1))
            if 40 <= candidate_in <= 98:
                in_val = round(candidate_in, 2)

    if cm_val is None and in_val is None:
        return None

    if cm_val is None and in_val is not None:
        cm_val = round(in_val * CM_PER_INCH, 1)
    elif in_val is None and cm_val is not None:
        in_val = round(cm_val / CM_PER_INCH, 2)

    feet_inches: str | None = None
    if in_val is not None:
        whole_feet = int(in_val // 12)
        rem_inches = round(in_val - whole_feet * 12, 1)
        if rem_inches >= 12:
            whole_feet += 1
            rem_inches = 0.0
        if rem_inches == int(rem_inches):
            feet_inches = f"{whole_feet}'{int(rem_inches)}\""
        else:
            feet_inches = f"{whole_feet}'{rem_inches}\""

    return HeightMeasurement(raw=text, cm=cm_val, inches=in_val, feet_inches=feet_inches)


def normalize_weight(raw: str | None) -> WeightMeasurement | None:
    """Parse kg, lb, or stone+lb weight strings into WeightMeasurement."""
    text = clean_text(raw, max_length=120)
    if not text:
        return None

    kg_val: float | None = None
    lbs_val: float | None = None

    kg_match = re.search(r"(\d{2,3}(?:\.\d+)?)\s*(?:kg|kgs|kilograms?)\b", text, re.I)
    if kg_match:
        candidate = float(kg_match.group(1))
        if 25 <= candidate <= 250:
            kg_val = round(candidate, 1)

    lb_match = re.search(r"(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)\b", text, re.I)
    if lb_match:
        candidate = float(lb_match.group(1))
        if 55 <= candidate <= 550:
            lbs_val = round(candidate, 1)

    if kg_val is None and lbs_val is None:
        st_match = re.search(
            r"(\d{1,2})\s*(?:stone|st\.?)\s*(?:(\d{1,2})\s*(?:lbs?|pounds?)?)?",
            text,
            re.I,
        )
        if st_match:
            stones = int(st_match.group(1))
            extra_lbs = int(st_match.group(2) or 0)
            if 0 <= extra_lbs < 14:
                candidate_kg = stones * KG_PER_STONE + extra_lbs * KG_PER_LB
                if 25 <= candidate_kg <= 250:
                    kg_val = round(candidate_kg, 1)

    if kg_val is None and lbs_val is None:
        return None

    if kg_val is None and lbs_val is not None:
        kg_val = round(lbs_val * KG_PER_LB, 1)
    elif lbs_val is None and kg_val is not None:
        lbs_val = round(kg_val / KG_PER_LB, 1)

    return WeightMeasurement(raw=text, kg=kg_val, lbs=lbs_val)


def normalize_cup_size(raw: str | None) -> CupSizeInfo | None:
    """Parse bra/cup size and optional explicit natural/enhanced note."""
    text = clean_text(raw, max_length=120)
    if not text:
        return None

    band: int | None = None
    cup: str | None = None
    breast_type: str | None = None
    size_category: str | None = None

    lowered = text.lower()
    if any(tok in lowered for tok in ("natural", "real")):
        breast_type = "natural"
    elif any(tok in lowered for tok in ("enhanced", "augmented", "fake", "implants", "silicone")):
        breast_type = "enhanced"

    for cat in ("petite", "small", "medium", "large", "very large", "huge"):
        if re.search(rf"\b{re.escape(cat)}\b", lowered):
            size_category = cat.title()
            break

    band_cup = re.search(r"\b(2[4-9]|3[0-9]|4[0-9]|5[0-4])\s*([A-Za-z]{1,4})\b", text)
    if band_cup:
        candidate_band = int(band_cup.group(1))
        candidate_cup = band_cup.group(2).upper()
        if candidate_cup not in {"CM", "IN", "KG", "LB", "LBS", "FT"}:
            band = candidate_band
            cup = candidate_cup
    else:
        cup_only = re.search(r"\b([A-Za-z]{1,4})\s*[-]?\s*cup\b", text, re.I)
        if cup_only:
            cup = cup_only.group(1).upper()
        elif re.fullmatch(r"(?:[A-Z]{1,4})", text.upper()):
            cup = text.upper()

    if band is None and cup is None and breast_type is None and size_category is None:
        return None

    return CupSizeInfo(
        raw=text,
        band=band,
        cup=cup,
        breast_type=breast_type,
        size_category=size_category,
    )


def normalize_body_measurements(
    raw: str | None,
) -> tuple[BodyMeasurements | None, CupSizeInfo | None]:
    """Parse bust-waist-hips strings (e.g. ``34B-24-36`` or ``86-61-91 cm``)."""
    text = clean_text(raw, max_length=120)
    if not text:
        return None, None

    match = re.search(
        r"\b(\d{2,3}(?:\.\d+)?)\s*([A-Za-z]{1,4})?\s*[-/x×]\s*"
        r"(\d{2,3}(?:\.\d+)?)\s*[-/x×]\s*"
        r"(\d{2,3}(?:\.\d+)?)(?:\s*(cm|in|inch|inches|\"))?",
        text,
        re.I,
    )
    if not match:
        return None, None

    v1 = float(match.group(1))
    embedded_cup = match.group(2)
    v2 = float(match.group(3))
    v3 = float(match.group(4))
    unit = (match.group(5) or "").lower()

    if embedded_cup and embedded_cup.upper() in {"CM", "IN", "LB", "KG"}:
        embedded_cup = None

    is_cm = unit == "cm"
    is_in = unit in {"in", "inch", "inches", '"'}
    if not is_cm and not is_in:
        if max(v1, v2, v3) <= 60 and min(v1, v2, v3) >= 12:
            is_in = True
        elif v1 >= 65 and v3 >= 65 and v2 >= 40:
            is_cm = True

    bust_in = waist_in = hips_in = None
    bust_cm = waist_cm = hips_cm = None

    if is_in and 20 <= v1 <= 65 and 15 <= v2 <= 60 and 20 <= v3 <= 70:
        bust_in, waist_in, hips_in = round(v1, 1), round(v2, 1), round(v3, 1)
        bust_cm = round(v1 * CM_PER_INCH, 1)
        waist_cm = round(v2 * CM_PER_INCH, 1)
        hips_cm = round(v3 * CM_PER_INCH, 1)
    elif is_cm and 50 <= v1 <= 165 and 40 <= v2 <= 150 and 50 <= v3 <= 180:
        bust_cm, waist_cm, hips_cm = round(v1, 1), round(v2, 1), round(v3, 1)
        bust_in = round(v1 / CM_PER_INCH, 1)
        waist_in = round(v2 / CM_PER_INCH, 1)
        hips_in = round(v3 / CM_PER_INCH, 1)

    measurements = BodyMeasurements(
        raw=text,
        bust_inches=bust_in,
        waist_inches=waist_in,
        hips_inches=hips_in,
        bust_cm=bust_cm,
        waist_cm=waist_cm,
        hips_cm=hips_cm,
    )

    cup_info: CupSizeInfo | None = None
    if embedded_cup and is_in:
        cup_info = CupSizeInfo(
            raw=f"{match.group(1)}{embedded_cup.upper()}",
            band=int(round(v1)),
            cup=embedded_cup.upper(),
        )

    return measurements, cup_info


def normalize_length(raw: str | None) -> LengthMeasurement | None:
    """Parse an explicitly published length measurement (e.g., '7.5 in / 19 cm')."""
    text = clean_text(raw, max_length=120)
    if not text:
        return None

    in_val: float | None = None
    cm_val: float | None = None

    cm_match = re.search(r"(\d{1,2}(?:\.\d+)?)\s*(?:cm|centimeters?)\b", text, re.I)
    if cm_match:
        candidate = float(cm_match.group(1))
        if 5 <= candidate <= 40:
            cm_val = round(candidate, 1)

    in_match = re.search(r"(\d{1,2}(?:\.\d+)?)\s*(?:in\.?|inches|\")\b", text, re.I)
    if in_match:
        candidate = float(in_match.group(1))
        if 2 <= candidate <= 16:
            in_val = round(candidate, 2)

    if cm_val is None and in_val is None:
        return None

    if cm_val is None and in_val is not None:
        cm_val = round(in_val * CM_PER_INCH, 1)
    elif in_val is None and cm_val is not None:
        in_val = round(cm_val / CM_PER_INCH, 2)

    return LengthMeasurement(raw=text, inches=in_val, cm=cm_val)


def normalize_color(raw: str | None) -> str | None:
    """Normalize common hair/eye color labels while keeping unknowns intact."""
    text = clean_text(raw, max_length=80)
    if not text:
        return None
    lowered = text.lower()
    if lowered in _COLOR_SYNONYMS:
        return _COLOR_SYNONYMS[lowered]
    return lowered


def normalize_nationality(raw: str | None) -> str | None:
    text = clean_text(raw, max_length=120)
    if not text:
        return None
    return text.strip(" ,;|")


def normalize_ethnicity(raw: str | None) -> str | None:
    text = clean_text(raw, max_length=120)
    if not text:
        return None
    return text.strip(" ,;|")


def normalize_tags(raw: str | list[str] | tuple[str, ...] | None, max_tags: int = 40) -> list[str]:
    """Split, clean, and deduplicate tags preserving order."""
    if raw is None:
        return []
    if isinstance(raw, str):
        items = re.split(r"[,;|\n]+", raw)
    else:
        items = []
        for item in raw:
            items.extend(re.split(r"[,;|\n]+", str(item)))
    seen: set[str] = set()
    tags: list[str] = []
    for item in items:
        cleaned = clean_text(item, max_length=80)
        if not cleaned:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        tags.append(cleaned)
        if len(tags) >= max_tags:
            break
    return tags


def normalize_scene_categories(raw: str | list[str] | None) -> list[str]:
    """Filter scene categories to the controlled vocabulary."""
    if raw is None:
        return []
    if isinstance(raw, str):
        items = re.split(r"[,;|\n]+", raw)
    else:
        items = []
        for item in raw:
            items.extend(re.split(r"[,;|\n]+", str(item)))
    seen: set[str] = set()
    categories: list[str] = []
    for item in items:
        slug = re.sub(r"[\s_]+", "-", item.strip().lower())
        if slug in CONTROLLED_SCENE_CATEGORIES and slug not in seen:
            seen.add(slug)
            categories.append(slug)
    return categories


def apply_manual_overrides(
    profile: PerformerProfile,
    overrides: dict[str, Any],
    timestamp: str | None = None,
) -> PerformerProfile:
    """Apply user-supplied manual corrections with 'manual' source attribution."""
    ts = timestamp or utc_now_iso()
    for key, value in overrides.items():
        if key == "height":
            profile.height = normalize_height(value) if isinstance(value, str) else value
        elif key == "weight":
            profile.weight = normalize_weight(value) if isinstance(value, str) else value
        elif key == "body_measurements":
            if isinstance(value, str):
                meas, _ = normalize_body_measurements(value)
                profile.body_measurements = meas
            else:
                profile.body_measurements = value
        elif key == "cup_size":
            profile.cup_size = normalize_cup_size(value) if isinstance(value, str) else value
        elif key == "penis_size":
            profile.penis_size = normalize_length(value) if isinstance(value, str) else value
        elif key == "hair_color":
            profile.hair_color = normalize_color(value)
        elif key == "eye_color":
            profile.eye_color = normalize_color(value)
        elif key == "nationality":
            profile.nationality = normalize_nationality(value)
        elif key == "ethnicity":
            profile.ethnicity = normalize_ethnicity(value)
        elif key == "aliases":
            profile.aliases = normalize_aliases(value, profile.name)
        elif key == "tags":
            profile.tags = normalize_tags(value)
        elif key == "name":
            profile.name = clean_text(value, max_length=180)
        elif key == "profile_url":
            profile.profile_url = clean_text(value, max_length=2048)
        else:
            continue

        profile.manual_overrides[key] = value
        profile.field_sources[key] = FieldAttribution(
            source_name="manual",
            source_url=None,
            retrieved_at=ts,
            raw_value=None if value is None else str(value),
            method="manual",
            confidence="high",
        )
    profile.compute_missing_fields()
    return profile
