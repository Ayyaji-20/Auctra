"""Tests for crawl-run summary builders."""

from __future__ import annotations

from datetime import datetime, timezone

from scrapers.crawl.failure_category import FailureReport
from scrapers.crawl.run_metrics import RunMetrics
from scrapers.crawl.run_summary import (
    build_final_summary,
    build_run_counters,
    build_start_summary,
    format_run_summary_line,
    reconcile_counters,
    safe_run_summary_payload,
)

CREDENTIAL = "ak_test.secret.token"


def test_start_and_final_share_client_run_id() -> None:
    started_at = datetime(2026, 9, 6, 9, 0, tzinfo=timezone.utc)
    start = build_start_summary(
        client_run_id="run-abc",
        source_name="BAANKNET",
        contract_version="1.0",
        crawl_scope={"pageSize": 25},
        run_mode="INVENTORY",
        run_started_at=started_at,
        resumed=False,
    )
    counters = build_run_counters(
        pages_visited=1,
        discovered=2,
        duplicated=0,
        normalized=2,
        mapping_error_count=1,
        local_skip_count=0,
        submitted=2,
        batch_count=1,
        last_sequence=1,
    )
    final = build_final_summary(
        start,
        counters=counters,
        visited_discovery_states=[1],
        run_state="complete",
        stop_reason="source_termination",
        is_complete=True,
        failure=FailureReport(category="none", code=None, message=None),
        checkpoint=None,
        metrics=RunMetrics(handoff_retry_count=2),
        run_ended_at=datetime(2026, 9, 6, 9, 5, tzinfo=timezone.utc),
        duration_seconds=300.0,
        crawl_run_id="server-run-1",
    )
    assert final.client_run_id == start.client_run_id
    assert final.phase == "finished"
    assert final.metrics.handoff_retry_count == 2


def test_reconcile_counters_warns_on_mismatch() -> None:
    counters = build_run_counters(
        pages_visited=1,
        discovered=3,
        duplicated=0,
        normalized=2,
        mapping_error_count=0,
        local_skip_count=1,
        submitted=3,
        batch_count=1,
        last_sequence=2,
    )
    warnings = reconcile_counters(counters)
    assert warnings
    assert any("last_sequence" in warning for warning in warnings)


def test_safe_run_summary_payload_redacts_credentials() -> None:
    start = build_start_summary(
        client_run_id="run-abc",
        source_name="BAANKNET",
        contract_version="1.0",
        crawl_scope={"token": CREDENTIAL},
        run_mode="INVENTORY",
        run_started_at=datetime(2026, 9, 6, 9, 0, tzinfo=timezone.utc),
        resumed=False,
    )
    final = build_final_summary(
        start,
        counters=build_run_counters(
            pages_visited=1,
            discovered=1,
            duplicated=0,
            normalized=1,
            mapping_error_count=0,
            local_skip_count=0,
            submitted=1,
            batch_count=1,
            last_sequence=1,
        ),
        visited_discovery_states=[1],
        run_state="failed",
        stop_reason="handoff",
        is_complete=False,
        failure=FailureReport(
            category="backend",
            code="HTTP_401",
            message=f"Bearer {CREDENTIAL} rejected",
        ),
        checkpoint=None,
        metrics=RunMetrics(),
        run_ended_at=datetime(2026, 9, 6, 9, 1, tzinfo=timezone.utc),
        duration_seconds=60.0,
    )
    payload = safe_run_summary_payload(final)
    serialized = str(payload)
    assert CREDENTIAL not in serialized
    assert "ak_REDACTED" in serialized


def test_format_run_summary_line_is_stable() -> None:
    start = build_start_summary(
        client_run_id="run-abc",
        source_name="BAANKNET",
        contract_version="1.0",
        crawl_scope={},
        run_mode="INVENTORY",
        run_started_at=datetime(2026, 9, 6, 9, 0, tzinfo=timezone.utc),
        resumed=False,
    )
    line = format_run_summary_line(start)
    assert "run start clientRunId=run-abc" in line
