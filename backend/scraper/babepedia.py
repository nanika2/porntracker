"""Polite, SSRF-safe, robots-respecting Babepedia metadata scraper.

This module retrieves ONLY publicly accessible structured text metadata — never
adult photographs or videos, and never bypassing authentication, CAPTCHAs,
Cloudflare/bot checks, paywalls, or rate limits.

When a remote page cannot be fetched or is blocked, it returns a structured
``ScrapeResult`` with the exact limitation and safe fallback instructions for
supplying copied page text or saved HTML locally.
"""

from __future__ import annotations

import ipaddress
import logging
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from dataclasses import dataclass
from typing import TYPE_CHECKING, Callable

from .parser import parse_performer_html, parse_performer_text
from .performer_matcher import PerformerCache
from .schemas import PerformerType, ScrapeResult, utc_now_iso

if TYPE_CHECKING:
    from .search_index import LocalTextSearchIndex

logger = logging.getLogger(__name__)

USER_AGENT = "AfterlogMetadataBot/1.0 (+public-text-metadata-only)"
ALLOWED_HOSTS: frozenset[str] = frozenset({"babepedia.com", "www.babepedia.com"})
MAX_PAGE_BYTES = 2 * 1024 * 1024
MAX_ROBOTS_BYTES = 512 * 1024
DEFAULT_TIMEOUT_SECONDS = 15.0
DEFAULT_MIN_DELAY_SECONDS = 2.0

FALLBACK_INSTRUCTIONS = (
    "Automated access was not permitted or could not complete. Open the public "
    "Babepedia profile page in your browser yourself, copy the non-explicit text "
    "metadata (name, aliases, height, weight, measurements, cup size, hair/eye "
    "colour, nationality, ethnicity), and supply it via "
    "`scrape_from_pasted_text()` or `scrape_from_pasted_html()` (or the app's "
    "paste-import form). Do not bypass site protections."
)

_BLOCK_SIGNATURES: tuple[str, ...] = (
    "cf-browser-verification",
    "cf-chl-",
    "just a moment...",
    "attention required! | cloudflare",
    "enable javascript and cookies to continue",
    "recaptcha",
    "hcaptcha",
    "verify you are human",
    "access denied",
)


class ScraperError(Exception):
    """Structured error raised for invalid URLs or disallowed targets."""

    def __init__(self, message: str, status: str = "error", http_status: int | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.http_status = http_status


@dataclass
class HttpResponse:
    status: int
    content_type: str
    body: bytes
    url: str


Fetcher = Callable[[str, int, dict[str, str], float], HttpResponse]


def validate_public_https_url(
    url: str,
    allowed_hosts: frozenset[str] | None = ALLOWED_HOSTS,
) -> str:
    """Validate that ``url`` is a safe public HTTPS URL with no credentials or private host."""
    if not isinstance(url, str) or not url.strip() or len(url) > 2048:
        raise ScraperError("Provide a valid public HTTPS URL (max 2048 characters).")

    parts = urllib.parse.urlsplit(url.strip())
    hostname = (parts.hostname or "").lower().rstrip(".")
    if parts.scheme.lower() != "https":
        raise ScraperError("Only HTTPS URLs are permitted.")
    if parts.username or parts.password:
        raise ScraperError("URLs containing credentials are not permitted.")
    if parts.port not in (None, 443):
        raise ScraperError("Custom ports are not permitted.")
    if not hostname or "." not in hostname:
        raise ScraperError("Only public domain names are permitted.")
    if hostname == "localhost" or any(
        hostname.endswith(suffix) for suffix in (".localhost", ".local", ".internal", ".test", ".invalid")
    ):
        raise ScraperError("Local or internal hostnames are not permitted.")

    try:
        ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        raise ScraperError("Direct IP addresses are not permitted.")

    if allowed_hosts is not None and hostname not in allowed_hosts:
        allowed_list = ", ".join(sorted(allowed_hosts))
        raise ScraperError(f"Host '{hostname}' is not in the allowed list ({allowed_list}).")

    # Strip fragment cleanly.
    return urllib.parse.urlunsplit((parts.scheme.lower(), hostname, parts.path, parts.query, ""))


def build_babepedia_slug_url(performer_name: str) -> str:
    """Construct the canonical Babepedia profile URL from a performer name."""
    cleaned = re.sub(r"\s+", " ", performer_name.strip())
    if not cleaned:
        raise ScraperError("Performer name cannot be empty.")
    slug = urllib.parse.quote(cleaned.replace(" ", "_"), safe="_-()")
    return f"https://www.babepedia.com/babe/{slug}"


def _verify_public_dns(hostname: str) -> None:
    """Ensure DNS resolves strictly to public global unicast IP addresses."""
    try:
        infos = socket.getaddrinfo(hostname, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ScraperError(f"Could not resolve host '{hostname}': {exc}", status="error") from exc
    if not infos:
        raise ScraperError(f"Host '{hostname}' returned no DNS records.", status="error")
    for info in infos:
        addr = info[4][0]
        ip = ipaddress.ip_address(addr)
        if not ip.is_global:
            raise ScraperError(
                f"Blocked non-public address resolved for '{hostname}'.",
                status="blocked",
            )


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        return None


def default_http_fetch(
    url: str,
    max_bytes: int,
    headers: dict[str, str],
    timeout: float,
) -> HttpResponse:
    """Perform a single SSRF-guarded HTTPS GET without following redirects."""
    hostname = (urllib.parse.urlsplit(url).hostname or "").lower()
    _verify_public_dns(hostname)

    req_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.8",
        "Accept-Encoding": "identity",
        **headers,
    }
    request = urllib.request.Request(url, headers=req_headers, method="GET")
    opener = urllib.request.build_opener(_NoRedirectHandler())
    try:
        with opener.open(request, timeout=timeout) as resp:
            content_length = resp.headers.get("Content-Length")
            if content_length and content_length.isdigit() and int(content_length) > max_bytes:
                raise ScraperError(
                    f"Remote response exceeds size limit ({max_bytes} bytes).",
                    status="error",
                )
            data = resp.read(max_bytes + 1)
            if len(data) > max_bytes:
                raise ScraperError(
                    f"Remote response exceeds size limit ({max_bytes} bytes).",
                    status="error",
                )
            return HttpResponse(
                status=int(getattr(resp, "status", 200)),
                content_type=str(resp.headers.get("Content-Type", "")),
                body=data,
                url=url,
            )
    except urllib.error.HTTPError as err:
        body = b""
        try:
            body = err.read(min(max_bytes, 65536))
        except Exception:
            pass
        return HttpResponse(
            status=int(err.code),
            content_type=str(err.headers.get("Content-Type", "")) if err.headers else "",
            body=body,
            url=url,
        )
    except urllib.error.URLError as err:
        raise ScraperError(f"Network error contacting '{hostname}': {err.reason}", status="error") from err


def _looks_like_challenge_page(html: str) -> bool:
    lowered = html[:32768].lower()
    return any(sig in lowered for sig in _BLOCK_SIGNATURES)


def _decode_body(body: bytes, content_type: str) -> str:
    charset_match = re.search(r"charset=([A-Za-z0-9._-]+)", content_type, re.I)
    encoding = charset_match.group(1) if charset_match else "utf-8"
    try:
        return body.decode(encoding, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


class BabepediaScraper:
    """Polite public metadata scraper for Babepedia profiles."""

    def __init__(
        self,
        fetcher: Fetcher | None = None,
        min_delay_seconds: float = DEFAULT_MIN_DELAY_SECONDS,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        allowed_hosts: frozenset[str] | None = ALLOWED_HOSTS,
        cache: PerformerCache | None = None,
        search_index: LocalTextSearchIndex | None = None,
    ) -> None:
        self._fetcher = fetcher or default_http_fetch
        self._min_delay = max(0.0, min_delay_seconds)
        self._timeout = timeout_seconds
        self._allowed_hosts = allowed_hosts
        self._cache = cache
        self._search_index = search_index
        self._last_request_at: dict[str, float] = {}
        self._robots_cache: dict[str, urllib.robotparser.RobotFileParser] = {}

    def _try_search_index_fallback(
        self,
        query: str,
        performer_type: PerformerType,
        reason: str,
        http_status: int | None = None,
    ) -> ScrapeResult | None:
        if self._search_index is None:
            return None
        profile, score = self._search_index.extract_profile(query, performer_type=performer_type)
        if profile is None or not profile.name:
            return None
        matched_id: str | None = None
        if self._cache is not None:
            saved, match = self._cache.upsert(profile)
            profile = saved
            matched_id = match.matched_profile.canonical_id if match.matched_profile else None
        return ScrapeResult(
            status=profile.scrape_status,
            profile=profile,
            error=None,
            http_status=http_status,
            matched_existing_id=matched_id,
            match_reason=f"Direct fetch unavailable ({reason}); retrieved from local text search index (score {score:.2f}).",
        )

    def _rate_limit(self, origin: str) -> None:
        if self._min_delay <= 0:
            return
        last = self._last_request_at.get(origin)
        if last is not None:
            elapsed = time.monotonic() - last
            if elapsed < self._min_delay:
                time.sleep(self._min_delay - elapsed)
        self._last_request_at[origin] = time.monotonic()

    def _check_robots(self, url: str) -> tuple[bool, str | None]:
        parts = urllib.parse.urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}"
        parser = self._robots_cache.get(origin)
        if parser is None:
            robots_url = f"{origin}/robots.txt"
            self._rate_limit(origin)
            try:
                resp = self._fetcher(robots_url, MAX_ROBOTS_BYTES, {"Accept": "text/plain"}, self._timeout)
            except ScraperError as exc:
                return False, f"Could not verify robots.txt ({exc}); stopping politely."
            if resp.status in (404, 410):
                parser = urllib.robotparser.RobotFileParser()
                parser.parse([])
            elif resp.status == 200:
                parser = urllib.robotparser.RobotFileParser()
                parser.set_url(robots_url)
                parser.parse(_decode_body(resp.body, resp.content_type).splitlines())
            else:
                return False, f"robots.txt returned HTTP {resp.status}; stopping politely."
            self._robots_cache[origin] = parser

        if not parser.can_fetch(USER_AGENT, url):
            return False, f"Disallowed by {origin}/robots.txt."
        return True, None

    def fetch_profile(
        self,
        name_or_url: str,
        performer_type: PerformerType = "unknown",
        use_cache: bool = True,
    ) -> ScrapeResult:
        """Fetch and normalize a performer profile by name or public HTTPS URL."""
        raw = name_or_url.strip()
        if not raw:
            return ScrapeResult(status="error", error="Provide a performer name or public Babepedia URL.")

        is_url = raw.lower().startswith(("http://", "https://"))
        requested_name: str | None = None if is_url else raw

        # Check local reusable cache first so previously scraped performers are reused.
        if use_cache and self._cache is not None:
            cached = self._cache.find(raw if not is_url else raw)
            if not is_url and cached.match_type in {"exact_name", "alias"} and cached.matched_profile:
                return ScrapeResult(
                    status=cached.matched_profile.scrape_status,
                    profile=cached.matched_profile,
                    matched_existing_id=cached.matched_profile.canonical_id,
                    match_reason=f"Reused cached profile ({cached.reason})",
                )

        try:
            target_url = (
                validate_public_https_url(raw, self._allowed_hosts)
                if is_url
                else validate_public_https_url(build_babepedia_slug_url(raw), self._allowed_hosts)
            )
        except ScraperError as exc:
            return ScrapeResult(
                status=exc.status,  # type: ignore[arg-type]
                error=str(exc),
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )

        if is_url and use_cache and self._cache is not None:
            from .schemas import PerformerProfile

            cached = self._cache.find(PerformerProfile(profile_url=target_url))
            if cached.match_type == "url" and cached.matched_profile:
                return ScrapeResult(
                    status=cached.matched_profile.scrape_status,
                    profile=cached.matched_profile,
                    matched_existing_id=cached.matched_profile.canonical_id,
                    match_reason=f"Reused cached profile ({cached.reason})",
                )

        allowed, robots_reason = self._check_robots(target_url)
        if not allowed:
            logger.info("Robots check blocked %s: %s", target_url, robots_reason)
            fallback = self._try_search_index_fallback(
                requested_name or target_url,
                performer_type,
                robots_reason or "robots.txt disallow",
                http_status=403,
            )
            if fallback is not None:
                return fallback
            return ScrapeResult(
                status="blocked",
                error=robots_reason,
                http_status=403,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )

        origin = f"{urllib.parse.urlsplit(target_url).scheme}://{urllib.parse.urlsplit(target_url).netloc}"
        self._rate_limit(origin)
        try:
            resp = self._fetcher(target_url, MAX_PAGE_BYTES, {}, self._timeout)
        except ScraperError as exc:
            logger.warning("Fetch failed for %s: %s", target_url, exc)
            fallback = self._try_search_index_fallback(
                requested_name or target_url,
                performer_type,
                str(exc),
            )
            if fallback is not None:
                return fallback
            return ScrapeResult(
                status=exc.status,  # type: ignore[arg-type]
                error=str(exc),
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )

        if resp.status == 404:
            fallback = self._try_search_index_fallback(
                requested_name or target_url,
                performer_type,
                "HTTP 404",
                http_status=404,
            )
            if fallback is not None:
                return fallback
            return ScrapeResult(
                status="not_found",
                error=f"No public profile found at {target_url} (HTTP 404).",
                http_status=404,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )
        if resp.status in (301, 302, 303, 307, 308):
            return ScrapeResult(
                status="blocked",
                error=f"Profile URL redirected (HTTP {resp.status}). Provide the final canonical public HTTPS URL.",
                http_status=resp.status,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )
        if resp.status in (401, 403, 429, 503):
            fallback = self._try_search_index_fallback(
                requested_name or target_url,
                performer_type,
                f"HTTP {resp.status}",
                http_status=resp.status,
            )
            if fallback is not None:
                return fallback
            return ScrapeResult(
                status="blocked",
                error=(
                    f"Access blocked or rate-limited by remote host (HTTP {resp.status}). "
                    "Controls are never bypassed."
                ),
                http_status=resp.status,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )
        if not (200 <= resp.status < 300):
            return ScrapeResult(
                status="error",
                error=f"Remote host returned HTTP {resp.status}.",
                http_status=resp.status,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )
        if not re.match(r"^(?:text/html|application/xhtml\+xml)(?:;|$)", resp.content_type, re.I):
            return ScrapeResult(
                status="error",
                error=f"Expected HTML page but received '{resp.content_type or 'unknown'}'.",
                http_status=resp.status,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )

        html = _decode_body(resp.body, resp.content_type)
        if _looks_like_challenge_page(html):
            fallback = self._try_search_index_fallback(
                requested_name or target_url,
                performer_type,
                "bot challenge/CAPTCHA",
                http_status=resp.status,
            )
            if fallback is not None:
                return fallback
            return ScrapeResult(
                status="blocked",
                error="The remote page returned a bot-verification or CAPTCHA challenge; stopping without bypassing.",
                http_status=resp.status,
                fallback_instructions=FALLBACK_INSTRUCTIONS,
            )

        profile = parse_performer_html(
            html=html,
            source_url=target_url,
            requested_name=requested_name,
            performer_type=performer_type,
            source_name="babepedia",
            retrieved_at=utc_now_iso(),
        )

        matched_id: str | None = None
        match_reason: str | None = None
        if self._cache is not None and profile.name:
            saved, match = self._cache.upsert(profile)
            profile = saved
            matched_id = match.matched_profile.canonical_id if match.matched_profile else None
            match_reason = match.reason

        return ScrapeResult(
            status=profile.scrape_status,
            profile=profile,
            error=profile.scrape_error,
            http_status=resp.status,
            matched_existing_id=matched_id,
            match_reason=match_reason,
        )


def scrape_from_pasted_html(
    html: str,
    source_url: str | None = None,
    performer_type: PerformerType = "unknown",
    cache: PerformerCache | None = None,
) -> ScrapeResult:
    """Safe offline fallback: parse user-supplied Babepedia HTML."""
    profile = parse_performer_html(
        html=html,
        source_url=source_url,
        performer_type=performer_type,
        source_name="babepedia_paste",
        retrieved_at=utc_now_iso(),
    )
    matched_id: str | None = None
    match_reason: str | None = None
    if cache is not None and profile.name:
        saved, match = cache.upsert(profile)
        profile = saved
        matched_id = match.matched_profile.canonical_id if match.matched_profile else None
        match_reason = match.reason
    return ScrapeResult(
        status=profile.scrape_status,
        profile=profile,
        error=profile.scrape_error,
        matched_existing_id=matched_id,
        match_reason=match_reason,
    )


def scrape_from_pasted_text(
    text: str,
    source_url: str | None = None,
    performer_type: PerformerType = "unknown",
    cache: PerformerCache | None = None,
) -> ScrapeResult:
    """Safe offline fallback: parse user-pasted labeled profile text."""
    profile = parse_performer_text(
        text=text,
        source_url=source_url,
        performer_type=performer_type,
        source_name="manual_paste",
        retrieved_at=utc_now_iso(),
    )
    matched_id: str | None = None
    match_reason: str | None = None
    if cache is not None and profile.name:
        saved, match = cache.upsert(profile)
        profile = saved
        matched_id = match.matched_profile.canonical_id if match.matched_profile else None
        match_reason = match.reason
    return ScrapeResult(
        status=profile.scrape_status,
        profile=profile,
        error=profile.scrape_error,
        matched_existing_id=matched_id,
        match_reason=match_reason,
    )
