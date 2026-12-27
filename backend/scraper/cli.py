"""CLI entry point for the Afterlog public metadata scraper.

Examples:
    python3 -m backend.scraper.cli --name "Example Performer" --cache performers.json
    python3 -m backend.scraper.cli --url "https://www.babepedia.com/babe/Example_Performer"
    python3 -m backend.scraper.cli --paste-file profile.txt --type female
    python3 -m backend.scraper.cli --scene-paste-file scene.txt
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from .babepedia import BabepediaScraper, scrape_from_pasted_html, scrape_from_pasted_text
from .parser import parse_scene_text
from .performer_matcher import PerformerCache


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Retrieve structured non-explicit text metadata from Babepedia or local text."
    )
    source_group = parser.add_mutually_exclusive_group(required=True)
    source_group.add_argument("--name", help="Performer name (checks cache first, then Babepedia).")
    source_group.add_argument("--url", help="Public HTTPS Babepedia profile URL.")
    source_group.add_argument("--paste-file", help="Path to copied profile text file (safe fallback).")
    source_group.add_argument("--html-file", help="Path to saved public HTML file (safe fallback).")
    source_group.add_argument("--scene-paste-file", help="Path to pasted scene metadata text file.")

    parser.add_argument(
        "--type",
        dest="performer_type",
        choices=("female", "male", "other", "unknown"),
        default="unknown",
        help="Performer profile type. 'male' keeps the concise subset (name, ethnicity, size).",
    )
    parser.add_argument("--source-url", help="Optional source URL attribution for pasted/local input.")
    parser.add_argument("--cache", help="Optional JSON cache path for deduplicating & reusing performers.")
    parser.add_argument("--no-cache", action="store_true", help="Skip cache lookup and force a fresh fetch.")
    parser.add_argument("--verbose", action="store_true", help="Enable info logging to stderr.")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO if args.verbose else logging.WARNING,
        format="%(levelname)s %(name)s: %(message)s",
        stream=sys.stderr,
    )

    cache = PerformerCache(args.cache) if args.cache else None

    if args.scene_paste_file:
        text = Path(args.scene_paste_file).read_text(encoding="utf-8")
        record = parse_scene_text(text, source_url=args.source_url)
        print(json.dumps(record.to_dict(), indent=2, ensure_ascii=False))
        return 0

    if args.paste_file:
        text = Path(args.paste_file).read_text(encoding="utf-8")
        result = scrape_from_pasted_text(
            text,
            source_url=args.source_url,
            performer_type=args.performer_type,
            cache=cache,
        )
    elif args.html_file:
        html = Path(args.html_file).read_text(encoding="utf-8")
        result = scrape_from_pasted_html(
            html,
            source_url=args.source_url,
            performer_type=args.performer_type,
            cache=cache,
        )
    else:
        scraper = BabepediaScraper(cache=cache)
        target = args.url or args.name
        result = scraper.fetch_profile(
            target,
            performer_type=args.performer_type,
            use_cache=not args.no_cache,
        )

    print(json.dumps(result.to_dict(), indent=2, ensure_ascii=False))
    return 0 if result.status in {"ok", "partial", "manual"} else 2


if __name__ == "__main__":
    raise SystemExit(main())
