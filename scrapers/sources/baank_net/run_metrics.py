"""Mutable retry counters collected during a crawl run."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass
class RunMetrics:
    handoff_retry_count: int = 0
    source_http_retry_count: int = 0
    queue_enqueued_count: int = 0
    queue_processed_count: int = 0
    queue_transient_retry_count: int = 0
    queue_dead_lettered_count: int = 0
    queue_poison_count: int = 0
    queue_duplicate_skipped_count: int = 0
    queue_heartbeat_failure_count: int = 0
    queue_circuit_breaker_trips: int = 0
    queue_mapping_breaker_trips: int = 0
    queue_final_drain_timed_out: bool = False
    queue_run_downgraded_complete: bool = False
    asset_kind_vehicle_count: int = 0
    asset_kind_machinery_count: int = 0


def record_handoff_retry(metrics: RunMetrics) -> None:
    metrics.handoff_retry_count += 1


def record_source_http_retry(metrics: RunMetrics) -> None:
    metrics.source_http_retry_count += 1


def record_queue_enqueued(metrics: RunMetrics, count: int = 1) -> None:
    metrics.queue_enqueued_count += count


def record_queue_processed(metrics: RunMetrics, count: int = 1) -> None:
    metrics.queue_processed_count += count


def record_queue_transient_retry(metrics: RunMetrics) -> None:
    metrics.queue_transient_retry_count += 1


def record_queue_dead_letter(metrics: RunMetrics, *, poison: bool = False) -> None:
    metrics.queue_dead_lettered_count += 1
    if poison:
        metrics.queue_poison_count += 1


def record_queue_duplicate_skipped(metrics: RunMetrics) -> None:
    metrics.queue_duplicate_skipped_count += 1


def record_asset_kind_classified(metrics: RunMetrics, kind: str) -> None:
    if kind == "vehicle":
        metrics.asset_kind_vehicle_count += 1
    elif kind == "machinery":
        metrics.asset_kind_machinery_count += 1


def record_queue_circuit_breaker_trip(metrics: RunMetrics) -> None:
    metrics.queue_circuit_breaker_trips += 1


def record_queue_mapping_breaker_trip(metrics: RunMetrics) -> None:
    metrics.queue_mapping_breaker_trips += 1


def record_queue_heartbeat_failure(metrics: RunMetrics) -> None:
    metrics.queue_heartbeat_failure_count += 1
