"""Pure helpers to compare scraper run totals with API crawl-run status."""

from __future__ import annotations

from dataclasses import dataclass

from ingestion.v1.batching import BatchRunSummary
from utils.json_types import JsonValue
from services.auctra_api.models import CrawlRunStatus


@dataclass(frozen=True)
class ScraperRunTotals:
    client_run_id: str
    submitted_record_count: int
    batch_count: int
    last_sequence: int
    discovered_count: int
    locally_rejected_count: int


@dataclass(frozen=True)
class ReconcileResult:
    ok: bool
    mismatches: tuple[str, ...]


def totals_from_batch_summary(summary: BatchRunSummary) -> ScraperRunTotals:
    return ScraperRunTotals(
        client_run_id=summary.client_run_id,
        submitted_record_count=summary.submitted_record_count,
        batch_count=summary.batch_count,
        last_sequence=summary.last_sequence,
        discovered_count=summary.discovered_count,
        locally_rejected_count=summary.locally_rejected_count,
    )


def totals_from_run_summary_json(payload: dict[str, JsonValue]) -> ScraperRunTotals:
    counters = payload.get("counters")
    if not isinstance(counters, dict):
        raise ValueError("run summary payload missing counters object")

    client_run_id = payload.get("clientRunId")
    if not isinstance(client_run_id, str) or not client_run_id:
        raise ValueError("run summary payload missing clientRunId")

    return ScraperRunTotals(
        client_run_id=client_run_id,
        submitted_record_count=_int_field(counters, "submitted"),
        batch_count=_int_field(counters, "batchCount"),
        last_sequence=_int_field(counters, "lastSequence"),
        discovered_count=_int_field(counters, "discovered"),
        locally_rejected_count=_int_field(counters, "rejectedValidation"),
    )


def totals_from_discovery_json(payload: dict[str, JsonValue]) -> int:
    for key in ("uniqueDiscoveredCount", "count"):
        value = payload.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            return value
    listing_refs = payload.get("listingRefs")
    if isinstance(listing_refs, list):
        return len(listing_refs)
    raise ValueError("discovery payload missing discovered count")


def reconcile_with_api(
    scraper: ScraperRunTotals,
    api: CrawlRunStatus,
) -> ReconcileResult:
    mismatches: list[str] = []

    if scraper.client_run_id != api.client_run_id:
        mismatches.append(
            f"clientRunId scraper={scraper.client_run_id!r} api={api.client_run_id!r}"
        )
    if scraper.last_sequence != api.last_accepted_sequence:
        mismatches.append(
            "lastSequence "
            f"scraper={scraper.last_sequence} api={api.last_accepted_sequence}"
        )
    if scraper.submitted_record_count != api.received_count:
        mismatches.append(
            "submitted/received "
            f"scraper={scraper.submitted_record_count} api={api.received_count}"
        )
    if scraper.batch_count > 0 and scraper.last_sequence != scraper.batch_count:
        mismatches.append(
            "scraper lastSequence "
            f"({scraper.last_sequence}) != batchCount ({scraper.batch_count})"
        )

    return ReconcileResult(ok=not mismatches, mismatches=tuple(mismatches))


def format_reconcile_report(result: ReconcileResult) -> str:
    if result.ok:
        return "reconcile ok: scraper totals match API crawl-run status"
    lines = ["reconcile failed:"]
    lines.extend(f"  - {item}" for item in result.mismatches)
    return "\n".join(lines)


def _int_field(payload: dict[str, JsonValue], key: str) -> int:
    value = payload.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"run summary counters missing numeric {key!r}")
    return int(value)
