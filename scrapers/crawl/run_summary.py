"""Pure crawl-run summary builders and serializers."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal

from scrapers.crawl.checkpoint import CrawlCheckpoint
from scrapers.crawl.failure_category import FailureReport
from scrapers.crawl.run_metrics import RunMetrics
from utils.logger import redact_secrets
from utils.json_types import JsonObject, JsonValue


def _utc_iso(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat()


@dataclass(frozen=True)
class RunCounters:
    pages_visited: int
    discovered: int
    duplicated: int
    normalized: int
    rejected_parsing: int
    rejected_validation: int
    submitted: int
    batch_count: int
    last_sequence: int
    changed: int = 0


@dataclass(frozen=True)
class CheckpointSnapshot:
    client_run_id: str
    next_page: int
    last_completed_page: int | None
    last_accepted_batch_sequence: int
    updated_at: str


@dataclass(frozen=True)
class CrawlRunSummary:
    phase: Literal["started", "finished"]
    client_run_id: str
    source_name: str
    contract_version: str
    crawl_scope: JsonObject
    run_mode: str
    run_started_at: str
    run_ended_at: str | None
    duration_seconds: float | None
    crawl_run_id: str | None
    resumed: bool
    counters: RunCounters | None
    visited_discovery_states: list[int]
    run_state: str | None
    stop_reason: str | None
    is_complete: bool | None
    failure: FailureReport
    checkpoint: CheckpointSnapshot | None
    metrics: RunMetrics
    reconcile_warnings: tuple[str, ...] = ()


def build_start_summary(
    *,
    client_run_id: str,
    source_name: str,
    contract_version: str,
    crawl_scope: JsonObject,
    run_mode: str,
    run_started_at: datetime,
    resumed: bool,
    crawl_run_id: str | None = None,
) -> CrawlRunSummary:
    return CrawlRunSummary(
        phase="started",
        client_run_id=client_run_id,
        source_name=source_name,
        contract_version=contract_version,
        crawl_scope=dict(crawl_scope),
        run_mode=run_mode,
        run_started_at=_utc_iso(run_started_at),
        run_ended_at=None,
        duration_seconds=None,
        crawl_run_id=crawl_run_id,
        resumed=resumed,
        counters=None,
        visited_discovery_states=[],
        run_state="running",
        stop_reason=None,
        is_complete=None,
        failure=FailureReport(category="none", code=None, message=None),
        checkpoint=None,
        metrics=RunMetrics(),
    )


def build_run_counters(
    *,
    pages_visited: int,
    discovered: int,
    duplicated: int,
    normalized: int,
    mapping_error_count: int,
    local_skip_count: int,
    submitted: int,
    batch_count: int,
    last_sequence: int,
) -> RunCounters:
    return RunCounters(
        pages_visited=pages_visited,
        discovered=discovered,
        duplicated=duplicated,
        normalized=normalized,
        rejected_parsing=mapping_error_count,
        rejected_validation=local_skip_count,
        submitted=submitted,
        batch_count=batch_count,
        last_sequence=last_sequence,
    )


def checkpoint_snapshot(checkpoint: CrawlCheckpoint | None) -> CheckpointSnapshot | None:
    if checkpoint is None:
        return None
    return CheckpointSnapshot(
        client_run_id=checkpoint.client_run_id,
        next_page=checkpoint.next_page,
        last_completed_page=checkpoint.last_completed_page,
        last_accepted_batch_sequence=checkpoint.last_accepted_batch_sequence,
        updated_at=checkpoint.updated_at,
    )


def build_final_summary(
    start: CrawlRunSummary,
    *,
    counters: RunCounters,
    visited_discovery_states: list[int],
    run_state: str,
    stop_reason: str | None,
    is_complete: bool,
    failure: FailureReport,
    checkpoint: CheckpointSnapshot | None,
    metrics: RunMetrics,
    run_ended_at: datetime,
    duration_seconds: float,
    crawl_run_id: str | None = None,
) -> CrawlRunSummary:
    warnings = tuple(reconcile_counters(counters))
    return CrawlRunSummary(
        phase="finished",
        client_run_id=start.client_run_id,
        source_name=start.source_name,
        contract_version=start.contract_version,
        crawl_scope=start.crawl_scope,
        run_mode=start.run_mode,
        run_started_at=start.run_started_at,
        run_ended_at=_utc_iso(run_ended_at),
        duration_seconds=round(duration_seconds, 3),
        crawl_run_id=crawl_run_id if crawl_run_id is not None else start.crawl_run_id,
        resumed=start.resumed,
        counters=counters,
        visited_discovery_states=list(visited_discovery_states),
        run_state=run_state,
        stop_reason=stop_reason,
        is_complete=is_complete,
        failure=failure,
        checkpoint=checkpoint,
        metrics=metrics,
        reconcile_warnings=warnings,
    )


def reconcile_counters(counters: RunCounters) -> list[str]:
    warnings: list[str] = []
    expected_normalized = counters.discovered - counters.rejected_validation
    if counters.normalized != expected_normalized:
        warnings.append(
            "normalized "
            f"({counters.normalized}) != discovered ({counters.discovered}) "
            f"- rejected_validation ({counters.rejected_validation})"
        )
    if counters.submitted > counters.normalized:
        warnings.append(
            f"submitted ({counters.submitted}) exceeds normalized ({counters.normalized})"
        )
    if counters.batch_count > 0 and counters.last_sequence != counters.batch_count:
        warnings.append(
            f"last_sequence ({counters.last_sequence}) != batch_count ({counters.batch_count})"
        )
    total_seen = (
        counters.discovered
        + counters.duplicated
        + counters.rejected_validation
    )
    if counters.submitted + counters.rejected_validation > total_seen:
        warnings.append(
            "submitted + rejected_validation exceeds discovered + duplicated accounting"
        )
    return warnings


def _failure_payload(failure: FailureReport) -> JsonObject:
    message = failure.message
    if message is not None:
        message = redact_secrets(message)
    return {
        "category": failure.category,
        "code": failure.code,
        "message": message,
    }


def _metrics_payload(metrics: RunMetrics) -> JsonObject:
    return {
        "handoffRetryCount": metrics.handoff_retry_count,
        "sourceHttpRetryCount": metrics.source_http_retry_count,
        "queueEnqueuedCount": metrics.queue_enqueued_count,
        "queueProcessedCount": metrics.queue_processed_count,
        "queueTransientRetryCount": metrics.queue_transient_retry_count,
        "queueDeadLetteredCount": metrics.queue_dead_lettered_count,
        "queuePoisonCount": metrics.queue_poison_count,
        "queueDuplicateSkippedCount": metrics.queue_duplicate_skipped_count,
        "queueHeartbeatFailureCount": metrics.queue_heartbeat_failure_count,
        "queueCircuitBreakerTrips": metrics.queue_circuit_breaker_trips,
        "queueMappingBreakerTrips": metrics.queue_mapping_breaker_trips,
        "queueFinalDrainTimedOut": metrics.queue_final_drain_timed_out,
        "queueRunDowngradedComplete": metrics.queue_run_downgraded_complete,
        "assetKindVehicleCount": metrics.asset_kind_vehicle_count,
        "assetKindMachineryCount": metrics.asset_kind_machinery_count,
    }


def _counters_payload(counters: RunCounters | None) -> JsonObject | None:
    if counters is None:
        return None
    return {
        "pagesVisited": counters.pages_visited,
        "discovered": counters.discovered,
        "duplicated": counters.duplicated,
        "normalized": counters.normalized,
        "rejectedParsing": counters.rejected_parsing,
        "rejectedValidation": counters.rejected_validation,
        "submitted": counters.submitted,
        "batchCount": counters.batch_count,
        "lastSequence": counters.last_sequence,
        "changed": counters.changed,
    }


def _checkpoint_payload(checkpoint: CheckpointSnapshot | None) -> JsonObject | None:
    if checkpoint is None:
        return None
    return {
        "clientRunId": checkpoint.client_run_id,
        "nextPage": checkpoint.next_page,
        "lastCompletedPage": checkpoint.last_completed_page,
        "lastAcceptedBatchSequence": checkpoint.last_accepted_batch_sequence,
        "updatedAt": checkpoint.updated_at,
    }


def run_summary_payload(summary: CrawlRunSummary) -> JsonObject:
    return {
        "phase": summary.phase,
        "clientRunId": summary.client_run_id,
        "sourceName": summary.source_name,
        "contractVersion": summary.contract_version,
        "crawlScope": summary.crawl_scope,
        "runMode": summary.run_mode,
        "runStartedAt": summary.run_started_at,
        "runEndedAt": summary.run_ended_at,
        "durationSeconds": summary.duration_seconds,
        "crawlRunId": summary.crawl_run_id,
        "resumed": summary.resumed,
        "counters": _counters_payload(summary.counters),
        "visitedDiscoveryStates": list(summary.visited_discovery_states),
        "runState": summary.run_state,
        "stopReason": summary.stop_reason,
        "isComplete": summary.is_complete,
        "failure": _failure_payload(summary.failure),
        "checkpoint": _checkpoint_payload(summary.checkpoint),
        "metrics": _metrics_payload(summary.metrics),
        "reconcileWarnings": list(summary.reconcile_warnings),
    }


def safe_run_summary_payload(summary: CrawlRunSummary) -> JsonObject:
    payload = run_summary_payload(summary)
    redacted = _redact_payload(payload)
    return redacted if isinstance(redacted, dict) else payload


def _redact_payload(value: JsonValue) -> JsonValue:
    if isinstance(value, dict):
        return {key: _redact_payload(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_redact_payload(item) for item in value]
    if isinstance(value, str):
        return redact_secrets(value)
    return value


def format_run_summary_line(summary: CrawlRunSummary) -> str:
    counters = summary.counters
    if counters is None:
        return (
            f"run start clientRunId={summary.client_run_id} "
            f"source={summary.source_name} resumed={summary.resumed}"
        )
    failure = summary.failure
    checkpoint = summary.checkpoint
    checkpoint_text = "none"
    if checkpoint is not None:
        checkpoint_text = (
            f"page={checkpoint.next_page} seq={checkpoint.last_accepted_batch_sequence}"
        )
    return (
        f"run clientRunId={summary.client_run_id} phase={summary.phase} "
        f"pages={counters.pages_visited} discovered={counters.discovered} "
        f"submitted={counters.submitted} duplicated={counters.duplicated} "
        f"rejectedParsing={counters.rejected_parsing} "
        f"rejectedValidation={counters.rejected_validation} "
        f"batches={counters.batch_count} duration={summary.duration_seconds}s "
        f"state={summary.run_state} isComplete={summary.is_complete} "
        f"failure={failure.category} checkpoint={checkpoint_text}"
    )
