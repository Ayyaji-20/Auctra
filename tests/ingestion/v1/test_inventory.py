from datetime import datetime, timezone

from ingestion.v1.batching import BatchRunSummary
from ingestion.v1.inventory import (
    build_run_complete_request,
    discovery_inventory,
    may_report_run_complete,
    resolve_is_complete,
    supports_stale_review,
    unique_discovered_count,
)


def test_resolve_is_complete_false_when_inventory_missing():
    assert resolve_is_complete(None) is False


def test_resolve_is_complete_true_only_for_complete_run_state():
    full = discovery_inventory(
        run_state="complete",
        is_complete=True,
        discovered_count=10,
    )
    limited = discovery_inventory(
        run_state="limited",
        is_complete=False,
        discovered_count=10,
    )

    assert resolve_is_complete(full) is True
    assert resolve_is_complete(limited) is False


def test_unique_discovered_count_returns_zero_without_inventory():
    assert unique_discovered_count(None) == 0


def test_may_report_run_complete_blocks_failed_and_aborted_runs():
    assert (
        may_report_run_complete(
            scrape_error=RuntimeError("boom"),
            run_aborted=False,
            http_sink=True,
        )
        is False
    )
    assert (
        may_report_run_complete(
            scrape_error=None,
            run_aborted=True,
            http_sink=True,
        )
        is False
    )
    assert (
        may_report_run_complete(
            scrape_error=None,
            run_aborted=False,
            http_sink=False,
        )
        is False
    )
    assert (
        may_report_run_complete(
            scrape_error=None,
            run_aborted=False,
            http_sink=True,
        )
        is True
    )


def test_build_run_complete_request_uses_inventory_counts():
    summary = BatchRunSummary(
        client_run_id="run-1",
        source_name="BAANKNET",
        scope={"city": "Bengaluru"},
        submitted_record_count=8,
        last_sequence=2,
        locally_rejected_count=1,
        is_complete=False,
    )
    inventory = discovery_inventory(
        run_state="limited",
        is_complete=False,
        discovered_count=10,
    )

    payload = build_run_complete_request(
        ended_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        summary=summary,
        inventory=inventory,
    )

    assert payload["discoveredCount"] == 10
    assert payload["submittedRecordCount"] == 8
    assert payload["locallyRejectedCount"] == 1
    assert payload["lastSequence"] == 2
    assert payload["isComplete"] is False


def test_build_run_complete_request_preserves_queue_aware_summary_is_complete():
    """Wire isComplete must follow summary, not inventory discovery alone.

    Example: discovery finished fully, but DLQ/breaker downgraded the summary.
    """
    summary = BatchRunSummary(
        client_run_id="run-1",
        source_name="BAANKNET",
        scope={"city": "Bengaluru"},
        submitted_record_count=1,
        last_sequence=1,
        locally_rejected_count=0,
        is_complete=False,
        run_state="limited",
        discovered_count=2,
    )
    inventory = discovery_inventory(
        run_state="complete",
        is_complete=True,
        discovered_count=2,
    )

    payload = build_run_complete_request(
        ended_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        summary=summary,
        inventory=inventory,
    )

    assert resolve_is_complete(inventory) is True
    assert payload["discoveredCount"] == 2
    assert payload["submittedRecordCount"] == 1
    assert payload["isComplete"] is False


def test_build_run_complete_request_can_send_complete_when_summary_is_complete():
    summary = BatchRunSummary(
        client_run_id="run-1",
        source_name="BAANKNET",
        scope={"city": "Bengaluru"},
        submitted_record_count=2,
        last_sequence=1,
        locally_rejected_count=0,
        is_complete=True,
        run_state="complete",
        discovered_count=2,
    )
    inventory = discovery_inventory(
        run_state="complete",
        is_complete=True,
        discovered_count=2,
    )

    payload = build_run_complete_request(
        ended_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        summary=summary,
        inventory=inventory,
    )

    assert payload["isComplete"] is True


def test_supports_stale_review_requires_completed_inventory_run():
    assert supports_stale_review(api_status="COMPLETED", is_complete=True) is True
    assert supports_stale_review(api_status="COMPLETED", is_complete=False) is False
    assert supports_stale_review(api_status="RECEIVING", is_complete=True) is False
