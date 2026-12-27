"""Loopback-only local HTTP bridge connecting the React UI to backend.scraper.

Binds strictly to 127.0.0.1:4175 with an origin allowlist and bearer token
generated on startup (matching the repo's local-importer security model).

Usage:
    python3 -m backend.scraper.api_server
"""

from __future__ import annotations

import hmac
import json
import os
import secrets
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

from .babepedia import BabepediaScraper, scrape_from_pasted_html, scrape_from_pasted_text
from .parser import parse_scene_text
from .performer_matcher import PerformerCache
from .search_index import LocalTextSearchIndex

HOST = "127.0.0.1"
PORT = int(os.environ.get("AFTERLOG_SCRAPER_PORT", "4175"))
MAX_BODY_BYTES = 2 * 1024 * 1024


def _allowed_origins() -> set[str]:
    raw = os.environ.get("AFTERLOG_ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
    return {item.strip() for item in raw.split(",") if item.strip()}


def create_scraper_dispatcher(
    token: str,
    cache: PerformerCache | None = None,
    search_index: LocalTextSearchIndex | None = None,
    scraper: BabepediaScraper | None = None,
):
    """Create a pure request dispatcher testable without opening sockets."""
    allowed_origins = _allowed_origins()
    index = search_index or LocalTextSearchIndex()
    active_scraper = scraper or BabepediaScraper(cache=cache, search_index=index)

    def dispatch(
        method: str,
        path: str,
        headers: dict[str, str],
        body: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, Any], str]:
        lower_headers = {k.lower(): v for k, v in headers.items()}
        origin = lower_headers.get("origin") or lower_headers.get("x-afterlog-app-origin") or ""
        valid_origin = origin if origin in allowed_origins else ""

        if method == "GET" and path == "/health":
            return (
                200,
                {
                    "status": "ok",
                    "cachedPerformers": len(cache.profiles) if cache else 0,
                    "indexedDocuments": len(index.documents),
                },
                valid_origin,
            )
        if method != "POST":
            return 404, {"error": "Not found."}, valid_origin
        if not valid_origin:
            return 403, {"error": "Origin not allowed. Set AFTERLOG_ALLOWED_ORIGINS."}, ""
        auth = lower_headers.get("authorization", "")
        supplied = auth[7:] if auth.startswith("Bearer ") else ""
        if not (bool(supplied) and hmac.compare_digest(supplied, token)):
            return 401, {"error": "Invalid or missing local scraper bearer token."}, valid_origin

        payload = body or {}
        perf_type = str(payload.get("performerType") or "unknown")
        if perf_type not in {"female", "male", "other", "unknown"}:
            perf_type = "unknown"

        if path == "/scrape-performer":
            query = str(payload.get("query") or "").strip()
            use_cache = bool(payload.get("useCache", True))
            res = active_scraper.fetch_profile(
                query,
                performer_type=perf_type,  # type: ignore[arg-type]
                use_cache=use_cache,
            )
            return 200, res.to_dict(), valid_origin
        if path == "/parse-performer-text":
            text = str(payload.get("text") or "")
            fmt = str(payload.get("format") or "text")
            source_url = payload.get("sourceUrl") or None
            if fmt == "html":
                res = scrape_from_pasted_html(
                    text,
                    source_url=source_url,
                    performer_type=perf_type,  # type: ignore[arg-type]
                    cache=cache,
                )
            else:
                res = scrape_from_pasted_text(
                    text,
                    source_url=source_url,
                    performer_type=perf_type,  # type: ignore[arg-type]
                    cache=cache,
                )
            return 200, res.to_dict(), valid_origin
        if path == "/parse-scene-text":
            text = str(payload.get("text") or "")
            source_url = payload.get("sourceUrl") or None
            record = parse_scene_text(text, source_url=source_url)
            return 200, {"scene": record.to_dict()}, valid_origin
        if path == "/index-document":
            title = str(payload.get("title") or "").strip()
            text = str(payload.get("text") or "")
            source_url = payload.get("sourceUrl") or None
            fmt = str(payload.get("format") or "text")
            try:
                doc = index.add_document(
                    title=title or "Untitled",
                    text=text,
                    source_name=str(payload.get("sourceName") or "local_index"),
                    source_url=source_url,
                    doc_format=fmt,
                    performer_type=perf_type,  # type: ignore[arg-type]
                )
                return 200, {"document": doc.to_dict()}, valid_origin
            except ValueError as exc:
                return 400, {"error": str(exc)}, valid_origin
        if path == "/search-index":
            query = str(payload.get("query") or "").strip()
            hits = index.search(query, top_k=int(payload.get("topK") or 5))
            profile, best_score = index.extract_profile(
                query,
                performer_type=perf_type,  # type: ignore[arg-type]
            )
            return (
                200,
                {
                    "hits": [{"score": h.score, "document": h.document.to_dict()} for h in hits],
                    "extractedProfile": profile.to_dict() if profile else None,
                    "bestScore": best_score,
                },
                valid_origin,
            )
        return 404, {"error": "Unknown route."}, valid_origin

    return dispatch


def create_scraper_server(
    token: str,
    cache_path: str | Path | None = None,
    index_path: str | Path | None = None,
    scraper: BabepediaScraper | None = None,
    port: int = PORT,
) -> HTTPServer:
    allowed_origins = _allowed_origins()
    cache = PerformerCache(cache_path) if cache_path else None
    search_index = LocalTextSearchIndex(index_path) if index_path else LocalTextSearchIndex()
    dispatch = create_scraper_dispatcher(token=token, cache=cache, search_index=search_index, scraper=scraper)

    class Handler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, payload: dict[str, Any], origin: str = "") -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            if origin:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length_raw = self.headers.get("Content-Length", "0")
            if not length_raw.isdigit():
                raise ValueError("Invalid Content-Length.")
            length = int(length_raw)
            if length > MAX_BODY_BYTES:
                raise ValueError("Request body exceeds 2 MiB limit.")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object.")
            return data

        def do_OPTIONS(self) -> None:  # noqa: N802
            origin = self.headers.get("Origin") or self.headers.get("X-Afterlog-App-Origin") or ""
            if not origin or origin not in allowed_origins:
                self._send_json(403, {"error": "Origin not allowed."})
                return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Afterlog-App-Origin")
            self.send_header("Access-Control-Max-Age", "300")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            status, payload, origin = dispatch("GET", self.path, dict(self.headers))
            self._send_json(status, payload, origin=origin)

        def do_POST(self) -> None:  # noqa: N802
            try:
                body = self._read_json()
            except Exception as exc:
                self._send_json(400, {"error": str(exc)})
                return
            status, payload, origin = dispatch("POST", self.path, dict(self.headers), body)
            self._send_json(status, payload, origin=origin)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return  # Keep sensitive journal/profile queries out of logs.

    return HTTPServer((HOST, port), Handler)


def main() -> None:
    token = os.environ.get("AFTERLOG_SCRAPER_TOKEN") or secrets.token_urlsafe(32)
    cache_path = os.environ.get("AFTERLOG_PERFORMER_CACHE", "backend/data/performers_cache.json")
    index_path = os.environ.get("AFTERLOG_SEARCH_INDEX", "backend/data/text_search_index.json")
    server = create_scraper_server(token=token, cache_path=cache_path, index_path=index_path)
    print(f"Afterlog Python scraper bridge listening on http://{HOST}:{PORT}")
    print(f"Allowed origins: {', '.join(sorted(_allowed_origins()))}")
    print(f"Access token (keep private): {token}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
