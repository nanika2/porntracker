"""Lightweight local TF-IDF vector search index for text-only fallback retrieval.

Stores user-supplied or previously fetched non-explicit profile text snippets
in a local JSON file and ranks matches using cosine similarity over word +
character n-gram TF-IDF vectors. Zero external dependencies.

This does NOT bypass site controls or scrape unauthorized pages — it lets
Afterlog retrieve and parse performer metadata from text documents you have
already saved or indexed locally when a direct fetch is unavailable.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections import Counter
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .normalizer import normalize_match_key
from .parser import parse_performer_html, parse_performer_text
from .schemas import FieldAttribution, PerformerProfile, PerformerType, utc_now_iso


@dataclass
class IndexedDocument:
    doc_id: str
    title: str
    text: str
    source_name: str = "local_index"
    source_url: str | None = None
    doc_format: str = "text"  # "text" | "html"
    performer_type: PerformerType = "unknown"
    indexed_at: str = field(default_factory=utc_now_iso)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SearchHit:
    document: IndexedDocument
    score: float


def _tokenize(text: str) -> list[str]:
    """Produce word tokens and 3-char n-grams for robust alias/typo recall."""
    folded = normalize_match_key(text)
    if not folded:
        return []
    words = [w for w in folded.split() if w]
    tokens: list[str] = []
    for w in words:
        tokens.append(f"w:{w}")
        if len(w) >= 3:
            for i in range(len(w) - 2):
                tokens.append(f"c:{w[i:i+3]}")
    return tokens


def _doc_id_for(title: str, text: str, source_url: str | None) -> str:
    digest = hashlib.sha256(f"{title}\n{source_url or ''}\n{text[:4000]}".encode("utf-8")).hexdigest()[:16]
    return f"doc_{digest}"


class LocalTextSearchIndex:
    """Persistent TF-IDF cosine-similarity search index (pure stdlib)."""

    def __init__(self, path: str | Path | None = None) -> None:
        self.path = Path(path) if path is not None else None
        self.documents: dict[str, IndexedDocument] = {}
        self._tf: dict[str, Counter[str]] = {}
        self._df: Counter[str] = Counter()
        if self.path and self.path.exists():
            self.load()

    def _rebuild_stats(self) -> None:
        self._tf = {}
        self._df = Counter()
        for doc_id, doc in self.documents.items():
            combined = f"{doc.title} {doc.title} {doc.text}"
            counts = Counter(_tokenize(combined))
            self._tf[doc_id] = counts
            for tok in counts:
                self._df[tok] += 1

    def add_document(
        self,
        title: str,
        text: str,
        source_name: str = "local_index",
        source_url: str | None = None,
        doc_format: str = "text",
        performer_type: PerformerType = "unknown",
    ) -> IndexedDocument:
        cleaned_text = text.strip()[:200_000]
        cleaned_title = re.sub(r"\s+", " ", title.strip())[:240]
        if not cleaned_text:
            raise ValueError("Cannot index an empty text document.")
        doc_id = _doc_id_for(cleaned_title, cleaned_text, source_url)
        doc = IndexedDocument(
            doc_id=doc_id,
            title=cleaned_title or "Untitled",
            text=cleaned_text,
            source_name=source_name,
            source_url=source_url,
            doc_format="html" if doc_format == "html" else "text",
            performer_type=performer_type,
        )
        self.documents[doc_id] = doc
        self._rebuild_stats()
        if self.path:
            self.save()
        return doc

    def search(self, query: str, top_k: int = 5, min_score: float = 0.08) -> list[SearchHit]:
        if not self.documents:
            return []
        q_tokens = Counter(_tokenize(query))
        if not q_tokens:
            return []

        n_docs = len(self.documents)
        q_weights: dict[str, float] = {}
        q_norm_sq = 0.0
        for tok, count in q_tokens.items():
            df = self._df.get(tok, 0)
            if df == 0:
                continue
            idf = math.log((n_docs + 1) / (df + 1)) + 1.0
            w = (1.0 + math.log(count)) * idf
            q_weights[tok] = w
            q_norm_sq += w * w

        if q_norm_sq == 0.0:
            return []
        q_norm = math.sqrt(q_norm_sq)

        hits: list[SearchHit] = []
        for doc_id, doc in self.documents.items():
            doc_tf = self._tf.get(doc_id)
            if not doc_tf:
                continue
            dot = 0.0
            d_norm_sq = 0.0
            for tok, count in doc_tf.items():
                idf = math.log((n_docs + 1) / (self._df[tok] + 1)) + 1.0
                dw = (1.0 + math.log(count)) * idf
                d_norm_sq += dw * dw
                if tok in q_weights:
                    dot += dw * q_weights[tok]
            if d_norm_sq == 0.0 or dot == 0.0:
                continue
            score = dot / (math.sqrt(d_norm_sq) * q_norm)
            if score >= min_score:
                hits.append(SearchHit(document=doc, score=round(score, 4)))

        hits.sort(key=lambda h: h.score, reverse=True)
        return hits[: max(1, top_k)]

    def extract_profile(
        self,
        query: str,
        performer_type: PerformerType = "unknown",
        min_score: float = 0.12,
    ) -> tuple[PerformerProfile | None, float]:
        """Find best matching indexed text document and extract structured metadata."""
        hits = self.search(query, top_k=1, min_score=min_score)
        if not hits:
            return None, 0.0
        best = hits[0]
        doc = best.document
        effective_type = performer_type if performer_type != "unknown" else doc.performer_type
        if doc.doc_format == "html":
            profile = parse_performer_html(
                doc.text,
                source_url=doc.source_url,
                requested_name=query if not query.startswith("http") else None,
                performer_type=effective_type,
                source_name="local_search_index",
            )
        else:
            profile = parse_performer_text(
                doc.text,
                source_url=doc.source_url,
                performer_type=effective_type,
                source_name="local_search_index",
            )
        # Annotate provenance with retrieval score.
        profile.field_sources["__index_match__"] = FieldAttribution(
            source_name="local_search_index",
            source_url=doc.source_url,
            retrieved_at=utc_now_iso(),
            raw_value=f"doc_id={doc.doc_id}; score={best.score:.4f}",
            method="labeled_text" if doc.doc_format == "text" else "html_structured",
            confidence="high" if best.score >= 0.45 else "medium" if best.score >= 0.25 else "low",
        )
        return profile, best.score

    def save(self) -> None:
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": 1,
            "updated_at": utc_now_iso(),
            "documents": [doc.to_dict() for doc in self.documents.values()],
        }
        self.path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    def load(self) -> None:
        if not self.path or not self.path.exists():
            return
        raw = json.loads(self.path.read_text(encoding="utf-8"))
        docs = raw.get("documents", []) if isinstance(raw, dict) else raw
        self.documents = {}
        for item in docs:
            if isinstance(item, dict) and item.get("doc_id") and item.get("text"):
                doc = IndexedDocument(**item)
                self.documents[doc.doc_id] = doc
        self._rebuild_stats()
