"""Small, capped live sample of C1 Bankeauctions with a readable report.

Development use only. Fetches at most --limit listings (max 25), slowly, and writes:
  output/c1_bankeauction/samples/<timestamp>/report.md
  output/c1_bankeauction/samples/<timestamp>/records.json

The output contains real borrower names: it stays under output/, which git ignores.

    python -m tools.sample_c1_bankeauction --limit 10
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from ingestion.v1.serializer import serialize_record
from models.auction import AuctionSubmission
from scrapers.sources.c1_bankeauction.constants import LISTING_PATH, SITE_ORIGIN
from scrapers.sources.c1_bankeauction.detail import parse_detail_page
from scrapers.sources.c1_bankeauction.listing import (
    ListingFormatError,
    ListingRow,
    listing_form,
    listing_query,
    parse_listing_response,
)
from scrapers.sources.c1_bankeauction.mapping import MappingIssue, map_c1_auction
from scrapers.sources.c1_bankeauction.price_split import TOP_PAISE
from scrapers.sources.c1_bankeauction.urls import canonical_detail_url, detail_fetch_url

HARD_LIMIT = 25
MAX_LIST_PAGES = 5
USER_AGENT = "auctra-scrapers/c1-bankeauction-sample (development)"
RETRYABLE = {429, 500, 502, 503, 504}

# (label, getter) for the fill-rate table
FIELDS: list[tuple[str, object]] = [
    ("property type", lambda a: a.property.property_type),
    ("address line 1", lambda a: a.property.address.line1),
    ("city", lambda a: a.property.address.city),
    ("state", lambda a: a.property.address.state),
    ("postal code", lambda a: a.property.address.postal_code),
    ("title", lambda a: a.property.title),
    ("description", lambda a: a.property.description),
    ("area", lambda a: a.property.area_value),
    ("borrower name", lambda a: a.property.borrower_name),
    ("bank name", lambda a: a.bank_name),
    ("bank branch", lambda a: a.bank_branch),
    ("reserve price", lambda a: a.reserve_price),
    ("EMD amount", lambda a: a.emd_amount),
    ("auction start", lambda a: a.auction_start_at),
    ("auction end", lambda a: a.auction_end_at),
    ("offer/EMD deadline", lambda a: a.emd_deadline_at),
    ("inspection from", lambda a: a.inspection_at),
    ("legal action", lambda a: a.legal_action),
    ("NIT document link", lambda a: a.documents or None),
]


class StopCrawl(RuntimeError):
    pass


def http(method: str, url: str, *, body: bytes | None = None, retries: int = 2) -> str:
    headers = {"User-Agent": USER_AGENT}
    if body is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
    for attempt in range(retries + 1):
        try:
            with urlopen(Request(url, data=body, method=method, headers=headers), timeout=30) as response:
                return response.read(5_000_000).decode("utf-8", errors="replace")
        except HTTPError as exc:
            if exc.code == 403:
                raise StopCrawl(f"403 from {url}; stopping") from exc
            if exc.code in RETRYABLE and attempt < retries:
                wait = int(exc.headers.get("Retry-After") or 0) or 10 * (attempt + 1)
                print(f"  {exc.code}, retrying in {wait}s", file=sys.stderr)
                time.sleep(wait)
                continue
            raise
        except URLError:
            if attempt < retries:
                time.sleep(10 * (attempt + 1))
                continue
            raise
    raise RuntimeError("unreachable")


def fetch_listing_page(offset: int):
    url = f"{SITE_ORIGIN}{LISTING_PATH}?{urlencode(listing_query(0, TOP_PAISE))}"
    return parse_listing_response(http("POST", url, body=urlencode(listing_form(offset)).encode()))


def blocking_issues(auction: AuctionSubmission) -> list[str]:
    """Same checks Auctra runs before a record can be approved."""
    checks = {
        "property type": auction.property.property_type,
        "address line 1": auction.property.address.line1,
        "city": auction.property.address.city,
        "state": auction.property.address.state,
        "reserve price": auction.reserve_price,
        "auction start": auction.auction_start_at,
    }
    return [name for name, value in checks.items() if not value]


def short(value: object, width: int = 40) -> str:
    text = "" if value is None else " ".join(str(value).split())
    return text if len(text) <= width else text[: width - 1] + "…"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=10, help=f"listings to sample (max {HARD_LIMIT})")
    parser.add_argument("--list-delay", type=float, default=10.0, help="seconds between listing pages")
    parser.add_argument("--detail-delay", type=float, default=5.0, help="seconds between detail pages")
    args = parser.parse_args()
    limit = max(1, min(args.limit, HARD_LIMIT))

    started = datetime.now(timezone.utc)
    out_dir = Path("output/c1_bankeauction/samples") / started.strftime("%Y%m%dT%H%M%SZ")
    out_dir.mkdir(parents=True, exist_ok=True)

    rows: list[ListingRow] = []
    total = None
    seen: set[str] = set()
    try:
        for page_no in range(MAX_LIST_PAGES):
            if page_no:
                time.sleep(args.list_delay)
            print(f"listing page {page_no + 1} …")
            page = fetch_listing_page(page_no * 10)
            total = page.count
            new = [row for row in page.rows if row.event_id not in seen]
            if not new:
                break
            for row in new:
                seen.add(row.event_id)
            rows.extend(new)
            if len(rows) >= limit:
                break
    except (StopCrawl, ListingFormatError, HTTPError, URLError) as exc:
        print(f"listing failed: {exc}", file=sys.stderr)
        return 1
    rows = rows[:limit]

    results: list[dict] = []
    skipped: Counter[str] = Counter()
    mapped: list[AuctionSubmission] = []
    for index, row in enumerate(rows):
        entry: dict = {"eventId": row.event_id, "productId": row.product_id, "city": row.city}
        if index:
            time.sleep(args.detail_delay)
        print(f"detail {row.product_id} (event {row.event_id}) …")
        try:
            detail = parse_detail_page(http("GET", detail_fetch_url(row.product_id)))
        except StopCrawl as exc:
            print(exc, file=sys.stderr)
            break
        except (HTTPError, URLError) as exc:
            skipped["detail fetch failed"] += 1
            entry["skipped"] = f"detail fetch failed: {exc}"
            results.append(entry)
            continue
        source_url = canonical_detail_url(row.category, row.sub_category, row.city, row.product_id)
        result = map_c1_auction(row, detail, source_url=source_url)
        if isinstance(result, MappingIssue):
            skipped["mapping issue"] += 1
            entry["skipped"] = result.reason
            results.append(entry)
            continue
        mapped.append(result)
        entry["assetClass"] = result.asset_class
        entry["blocking"] = blocking_issues(result)
        entry["detailLabels"] = len(detail.fields)
        entry["wire"] = serialize_record(
            result,
            observed_at=datetime.now(timezone.utc),
            image_ids=result.image_document_ids(),
            lenient=True,
        )
        results.append(entry)

    (out_dir / "records.json").write_text(json.dumps(results, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    (out_dir / "report.md").write_text(render_report(started, total, rows, results, mapped, skipped), encoding="utf-8")
    print(f"\nreport: {out_dir / 'report.md'}\nrecords: {out_dir / 'records.json'}")
    return 0


def render_report(started, total, rows, results, mapped, skipped) -> str:
    lines = [
        "# C1 Bankeauctions sample",
        "",
        f"Run at {started.strftime('%d %b %Y %H:%M UTC')}. Live total on the site: **{total}**.",
        "",
        "## Summary",
        "",
        "| | Count |",
        "|---|---|",
        f"| Listings sampled | {len(rows)} |",
        f"| Mapped to Auctra records | {len(mapped)} |",
    ]
    for reason, count in skipped.most_common():
        lines.append(f"| Skipped: {reason} | {count} |")
    blocked = [r for r in results if r.get("blocking")]
    lines += [
        f"| Mapped but blocked from approval | {len(blocked)} |",
        "",
        "## Records",
        "",
        "| Event | City | Type | Reserve (₹) | Auction start (UTC) | Blocking | Notes |",
        "|---|---|---|---|---|---|---|",
    ]
    by_event = {a.external_id: a for a in mapped}
    for r in results:
        auction = by_event.get(r["eventId"])
        if auction is None:
            lines.append(f"| {r['eventId']} | {short(r.get('city'), 18)} | — | — | — | — | {short(r.get('skipped'), 60)} |")
            continue
        lines.append(
            f"| {r['eventId']} | {short(auction.property.address.city, 18)} | {auction.property.property_type} "
            f"({short(auction.property.sub_type, 20)}) | {auction.reserve_price:,.0f} | "
            f"{auction.auction_start_at:%d %b %Y %H:%M} | {', '.join(r['blocking']) or '—'} | "
            f"{r.get('detailLabels')} detail labels |"
            if auction.auction_start_at and auction.reserve_price
            else f"| {r['eventId']} | {short(auction.property.address.city, 18)} | {auction.property.property_type} | "
            f"{auction.reserve_price} | {auction.auction_start_at} | {', '.join(r['blocking']) or '—'} | |"
        )
    if mapped:
        lines += ["", "## Field fill rate (mapped records)", "", "| Field | Filled | Example |", "|---|---|---|"]
        for label, getter in FIELDS:
            values = [getter(a) for a in mapped]  # type: ignore[operator]
            filled = [v for v in values if v]
            example = filled[0] if filled else ""
            if isinstance(example, list):
                example = example[0].source_url
            lines.append(f"| {label} | {len(filled)}/{len(mapped)} | {short(example, 50)} |")
    blocking_counts = Counter(name for r in results for name in r.get("blocking", []))
    if blocking_counts:
        lines += ["", "## Blocking issues (Auctra approval rules)", "", "| Missing | Records |", "|---|---|"]
        for name, count in blocking_counts.most_common():
            lines.append(f"| {name} | {count} |")
    lines += ["", "Full mapped records, including the wire JSON sent to Auctra, are in `records.json`.", ""]
    return "\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())
