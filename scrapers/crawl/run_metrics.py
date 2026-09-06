"""Mutable retry counters collected during a crawl run."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class RunMetrics:
    handoff_retry_count: int = 0
    source_http_retry_count: int = 0


def record_handoff_retry(metrics: RunMetrics) -> None:
    metrics.handoff_retry_count += 1


def record_source_http_retry(metrics: RunMetrics) -> None:
    metrics.source_http_retry_count += 1
