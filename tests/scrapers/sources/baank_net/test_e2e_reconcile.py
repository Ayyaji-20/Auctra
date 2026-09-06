"""Unit tests for scraper/API E2E reconciliation helpers."""

from __future__ import annotations

from ingestion.v1.batching import BatchRunSummary
from scrapers.sources.baank_net.e2e_reconcile import (
    format_reconcile_report,
    reconcile_with_api,
    totals_from_batch_summary,
    totals_from_discovery_json,
    totals_from_run_summary_json,
)
from services.auctra_api.models import CrawlRunStatus


def test_totals_from_batch_summary() -> None:
    totals = totals_from_batch_summary(
        BatchRunSummary(
            client_run_id="run-1",
            source_name="BAANKNET",
            scope={},
            batch_count=2,
            submitted_record_count=25,
            last_sequence=2,
            discovered_count=25,
            locally_rejected_count=1,
        )
    )
    assert totals.client_run_id == "run-1"
    assert totals.submitted_record_count == 25
    assert totals.last_sequence == 2


def test_totals_from_run_summary_json() -> None:
    totals = totals_from_run_summary_json(
        {
            "clientRunId": "run-1",
            "counters": {
                "submitted": 25,
                "batchCount": 1,
                "lastSequence": 1,
                "discovered": 25,
                "rejectedValidation": 0,
            },
        }
    )
    assert totals.submitted_record_count == 25


def test_totals_from_discovery_json() -> None:
    assert totals_from_discovery_json({"uniqueDiscoveredCount": 3}) == 3
    assert totals_from_discovery_json({"listingRefs": [{}, {}]}) == 2


def test_reconcile_with_api_ok() -> None:
    scraper = totals_from_batch_summary(
        BatchRunSummary(
            client_run_id="run-1",
            source_name="BAANKNET",
            scope={},
            batch_count=1,
            submitted_record_count=10,
            last_sequence=1,
            discovered_count=10,
        )
    )
    api = CrawlRunStatus(
        crawl_run_id="server-1",
        client_run_id="run-1",
        status="RUNNING",
        is_complete=False,
        last_accepted_sequence=1,
        received_count=10,
        valid_count=9,
        invalid_count=1,
    )
    result = reconcile_with_api(scraper, api)
    assert result.ok
    assert format_reconcile_report(result).startswith("reconcile ok")


def test_reconcile_with_api_mismatch() -> None:
    scraper = totals_from_batch_summary(
        BatchRunSummary(
            client_run_id="run-1",
            source_name="BAANKNET",
            scope={},
            batch_count=1,
            submitted_record_count=10,
            last_sequence=1,
            discovered_count=10,
        )
    )
    api = CrawlRunStatus(
        crawl_run_id="server-1",
        client_run_id="run-1",
        status="RUNNING",
        is_complete=False,
        last_accepted_sequence=0,
        received_count=5,
        valid_count=5,
        invalid_count=0,
    )
    result = reconcile_with_api(scraper, api)
    assert not result.ok
    assert len(result.mismatches) >= 2
