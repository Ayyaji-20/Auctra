"""Tests for crawl-run retry counters."""

from __future__ import annotations

from scrapers.sources.baank_net.run_metrics import (
    RunMetrics,
    record_handoff_retry,
    record_source_http_retry,
)


def test_record_handoff_retry() -> None:
    metrics = RunMetrics()
    record_handoff_retry(metrics)
    record_handoff_retry(metrics)
    assert metrics.handoff_retry_count == 2
    assert metrics.source_http_retry_count == 0


def test_record_source_http_retry() -> None:
    metrics = RunMetrics()
    record_source_http_retry(metrics)
    assert metrics.source_http_retry_count == 1
    assert metrics.handoff_retry_count == 0
