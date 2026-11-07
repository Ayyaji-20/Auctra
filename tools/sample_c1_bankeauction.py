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
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from config.settings import Settings
from ingestion.v1.serializer import serialize_record
from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.config import C1Config
from scrapers.sources.c1_bankeauction.mapping import MappingIssue
from scrapers.sources.c1_bankeauction.scraper import C1Scraper

HARD_LIMIT = 25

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
    parser.add_argument("--list-delay", type=float, default=60.0, help="seconds between listing pages")
    parser.add_argument("--detail-delay", type=float, default=10.0, help="seconds between detail pages")
    args = parser.parse_args()
    limit = max(1, min(args.limit, HARD_LIMIT))

    started = datetime.now(timezone.utc)
    out_dir = Path("output/c1_bankeauction/samples") / started.strftime("%Y%m%dT%H%M%SZ")
    out_dir.mkdir(parents=True, exist_ok=True)

    scraper = C1Scraper(
        Settings(),
        source_config=C1Config(
            listing_request_delay_seconds=args.list_delay,
            detail_request_delay_seconds=args.detail_delay,
            max_listings=limit,
        ),
    )
    print("discovering (live total, price bands, pages) …")
    try:
        discovery = scraper.discover(limit=limit)
    except ScrapeError as exc:
        print(f"discovery failed: {exc}", file=sys.stderr)
        return 1

    results: list[dict] = []
    skipped: Counter[str] = Counter()
    mapped: list[AuctionSubmission] = []
    for row in discovery.rows:
        entry: dict = {"eventId": row.event_id, "productId": row.product_id, "city": row.city}
        print(f"detail {row.product_id} (event {row.event_id}) …")
        try:
            result = scraper.process(row)
        except ScrapeError as exc:
            skipped["detail fetch failed"] += 1
            entry["skipped"] = str(exc)
            results.append(entry)
            continue
        if isinstance(result, MappingIssue):
            skipped["mapping issue"] += 1
            entry["skipped"] = result.reason
            results.append(entry)
            continue
        mapped.append(result)
        entry["assetClass"] = result.asset_class
        entry["blocking"] = blocking_issues(result)
        entry["wire"] = serialize_record(
            result,
            observed_at=datetime.now(timezone.utc),
            image_ids=result.image_document_ids(),
            lenient=True,
        )
        results.append(entry)

    report = render_report(started, discovery.total, discovery.rows, results, mapped, skipped)
    report += "\n## Discovery notes\n\n" + "\n".join(f"- {p}" for p in discovery.problems or ["none"]) + "\n"
    (out_dir / "records.json").write_text(json.dumps(results, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    (out_dir / "report.md").write_text(report, encoding="utf-8")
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
        "| Event | City | Type | Reserve (₹) | Auction start (UTC) | Blocking | Asset class / notes |",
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
            f"{r.get('assetClass')} |"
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
