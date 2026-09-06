"""Tests for crawl-run summary file IO."""

from __future__ import annotations

import json
from datetime import datetime, timezone

from scrapers.crawl.failure_category import FailureReport
from scrapers.crawl.run_metrics import RunMetrics
from scrapers.crawl.run_reporting import run_summary_path, write_run_summary
from scrapers.crawl.run_summary import (
    build_final_summary,
    build_run_counters,
    build_start_summary,
)


def test_write_run_summary_creates_json(tmp_path) -> None:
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
        run_state="complete",
        stop_reason="source_termination",
        is_complete=True,
        failure=FailureReport(category="none", code=None, message=None),
        checkpoint=None,
        metrics=RunMetrics(),
        run_ended_at=datetime(2026, 9, 6, 9, 1, tzinfo=timezone.utc),
        duration_seconds=60.0,
    )
    path = run_summary_path(tmp_path, "run-abc")
    write_run_summary(path, final)

    payload = json.loads(path.read_text(encoding="utf-8"))
    assert payload["phase"] == "finished"
    assert payload["clientRunId"] == "run-abc"
    assert payload["counters"]["submitted"] == 1
