"""Per-run processing context for a property SQS worker."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchRunSummary
from ingestion.v1.inventory import (
    DiscoveryInventory,
    build_run_complete_request,
    discovery_inventory,
    may_report_run_complete,
    resolve_is_complete,
)
from scrapers.crawl.checkpoint import CheckpointStore
from scrapers.crawl.run_metrics import RunMetrics, record_handoff_retry
from scrapers.handoff import HandoffConfig, HandoffError, HandoffFailure, PageHandoffCoordinator
from scrapers.handoff.run_lifecycle import report_run_complete_with_retry
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.models import PropertyWorkItem, ReceivedWorkItem
from scrapers.workqueue.processor import PropertyWorkQueueProcessor
from scrapers.workqueue.shutdown import ShutdownSignal
from utils.json_types import JsonObject, as_json_object


@dataclass
class WorkerRunSession:
    """Everything needed to process queued properties for one clientRunId."""

    client_run_id: str
    batch_sink: BatchSink
    batch_buffer: BatchBuffer
    handoff: PageHandoffCoordinator
    processor: PropertyWorkQueueProcessor
    observed_at: datetime
    crawl_run_id: str | None
    submit_incomplete_records: bool
    discovery_path: Path
    skip_count: Callable[[], int]
    checkpoint_store: CheckpointStore | None = None
    metrics: RunMetrics = field(default_factory=RunMetrics)
    run_complete_max_attempts: int = 3
    run_complete_reported: bool = False
    enumeration_finished: bool = False
    discovered_count: int = 0
    inventory_is_complete: bool = False

    def process_received(
        self,
        received: ReceivedWorkItem,
        *,
        heartbeat: VisibilityHeartbeat,
    ) -> None:
        item = received.item
        if item is not None and item.is_enumeration_complete():
            self.note_enumeration_complete(item)
        page = None
        if item is not None and not item.is_enumeration_complete():
            page = item.discovered_on_page
        self.processor.process_one(
            received,
            heartbeat=heartbeat,
            batch_buffer=self.batch_buffer,
            batch_sink=self.batch_sink,
            handoff=self.handoff,
            observed_at=self.observed_at,
            crawl_run_id=self.crawl_run_id,
            submit_incomplete_records=self.submit_incomplete_records,
            page=page,
        )

    def note_enumeration_complete(self, item: PropertyWorkItem) -> None:
        self.enumeration_finished = True
        if item.discovered_count is not None:
            self.discovered_count = item.discovered_count
        if item.enumeration_is_complete is not None:
            self.inventory_is_complete = item.enumeration_is_complete

    def flush_pending_batches(self) -> None:
        trailing = self.batch_buffer.flush()
        for batch, meta in trailing:
            self.handoff.submit_batch(
                self.batch_sink,
                batch,
                meta,
                page=None,
                crawl_run_id=self.crawl_run_id,
            )
            self.batch_buffer.commit_accepted(meta)
            record_keys = [
                record["recordKey"]
                for record in batch.get("records", [])
                if isinstance(record.get("recordKey"), str)
            ]
            self.processor.complete_batch(record_keys)

    def try_report_run_complete(self, *, queue_pending: int, queue_in_flight: int) -> bool:
        if self.run_complete_reported:
            return False
        if not self._enumeration_is_finished():
            return False
        if queue_pending > 0 or queue_in_flight > 0:
            return False
        if self.processor.state.pending_leases:
            return False
        if self.batch_buffer.pending_record_keys():
            return False

        inventory = self._resolve_inventory()
        if inventory is None:
            return False
        if not isinstance(self.batch_sink, HttpBatchSink):
            self._finalize_local_run()
            return True

        summary = self._build_run_summary(inventory)
        self.batch_sink.write_run_summary(summary)
        if may_report_run_complete(
            scrape_error=None,
            run_aborted=False,
            http_sink=True,
        ):
            self.processor._logger.info(
                "Reporting run-complete clientRunId=%s crawlRunId=%s discovered=%s isComplete=%s",
                self.client_run_id,
                self.crawl_run_id,
                inventory.discovered_count,
                inventory.is_complete,
            )
            self._send_run_complete(summary, inventory)
        self._finalize_local_run()
        return True

    def _enumeration_is_finished(self) -> bool:
        if self.enumeration_finished:
            return True
        checkpoint = (
            self.checkpoint_store.load(self.client_run_id)
            if self.checkpoint_store is not None
            else None
        )
        if checkpoint is not None and checkpoint.enumeration_complete:
            self.enumeration_finished = True
            return True
        payload = _read_json_object(self.discovery_path)
        if payload is None:
            return False
        if payload.get("isComplete") is True and payload.get("runState") == "complete":
            self.enumeration_finished = True
            self.inventory_is_complete = True
            count = payload.get("uniqueDiscoveredCount", payload.get("count", 0))
            if isinstance(count, int):
                self.discovered_count = count
            return True
        return False

    def _resolve_inventory(self) -> DiscoveryInventory | None:
        if self.enumeration_finished:
            return discovery_inventory(
                run_state="complete" if self.inventory_is_complete else "limited",
                is_complete=self.inventory_is_complete,
                discovered_count=self.discovered_count,
            )
        payload = _read_json_object(self.discovery_path)
        if payload is None:
            return None
        run_state = payload.get("runState")
        is_complete = payload.get("isComplete")
        count = payload.get("uniqueDiscoveredCount", payload.get("count", 0))
        if not isinstance(run_state, str) or not isinstance(is_complete, bool):
            return None
        if not isinstance(count, int):
            count = 0
        return discovery_inventory(
            run_state=run_state,
            is_complete=is_complete,
            discovered_count=count,
        )

    def _build_run_summary(self, inventory: DiscoveryInventory) -> BatchRunSummary:
        processor_state = self.processor.state
        is_complete = resolve_is_complete(inventory)
        if processor_state.circuit_breaker_tripped or processor_state.mapping_breaker_tripped:
            is_complete = False
        if self.metrics.queue_dead_lettered_count > 0:
            is_complete = False
        return self.batch_buffer.run_summary(
            locally_rejected_count=self.skip_count(),
            run_state="complete" if is_complete else "limited",
            error=None,
            is_complete=is_complete,
            discovered_count=inventory.discovered_count,
        )

    def _send_run_complete(
        self,
        summary: BatchRunSummary,
        inventory: DiscoveryInventory,
    ) -> None:
        assert isinstance(self.batch_sink, HttpBatchSink)
        request = build_run_complete_request(
            ended_at=datetime.now(timezone.utc).replace(microsecond=0),
            summary=summary,
            inventory=inventory,
        )
        accepted = report_run_complete_with_retry(
            self.batch_sink,
            request,
            idempotency_key=f"{summary.client_run_id}:complete",
            client_run_id=summary.client_run_id,
            logger=self.processor._logger,
            max_attempts=self.run_complete_max_attempts,
        )
        if not accepted:
            raise HandoffError(
                HandoffFailure(
                    client_run_id=summary.client_run_id,
                    batch_id="",
                    sequence=0,
                    page=None,
                    attempt=self.run_complete_max_attempts,
                    max_attempts=self.run_complete_max_attempts,
                    error_code="RUN_COMPLETE_FAILED",
                    message="Run-complete reporting failed after retries",
                    retryable=False,
                    crawl_run_id=self.crawl_run_id,
                )
            )

    def _finalize_local_run(self) -> None:
        if self.checkpoint_store is not None:
            self.checkpoint_store.finalize(self.client_run_id)
        self.run_complete_reported = True


class WorkerSessionRegistry:
    """Create and cache worker sessions keyed by clientRunId."""

    def __init__(
        self,
        *,
        open_session: Callable[[str], WorkerRunSession],
        logger: logging.Logger,
        shutdown: ShutdownSignal,
    ) -> None:
        self._open_session = open_session
        self._logger = logger
        self._shutdown = shutdown
        self._sessions: dict[str, WorkerRunSession] = {}

    def session_for(self, client_run_id: str) -> WorkerRunSession:
        existing = self._sessions.get(client_run_id)
        if existing is not None:
            return existing
        session = self._open_session(client_run_id)
        self._sessions[client_run_id] = session
        self._logger.info("Opened worker session for clientRunId=%s", client_run_id)
        return session

    def all_sessions(self) -> list[WorkerRunSession]:
        return list(self._sessions.values())

    def on_idle(
        self,
        *,
        queue_pending: int,
        queue_in_flight: int,
    ) -> None:
        finalized: list[str] = []
        for client_run_id, session in list(self._sessions.items()):
            try:
                session.flush_pending_batches()
                if session.try_report_run_complete(
                    queue_pending=queue_pending,
                    queue_in_flight=queue_in_flight,
                ):
                    finalized.append(client_run_id)
            except HandoffError:
                if self._shutdown.requested:
                    session.processor.abandon_pending_leases()
                raise
        for client_run_id in finalized:
            del self._sessions[client_run_id]
            self._logger.info(
                "Closed worker session for clientRunId=%s", client_run_id
            )

    @staticmethod
    def build_handoff(
        logger: logging.Logger,
        settings: Settings,
        metrics: RunMetrics,
    ) -> PageHandoffCoordinator:
        return PageHandoffCoordinator(
            HandoffConfig(
                max_attempts=settings.ingestion_handoff_max_attempts,
                base_delay_seconds=settings.ingestion_handoff_base_delay_seconds,
                max_delay_seconds=settings.ingestion_handoff_max_delay_seconds,
            ),
            logger=logger,
            on_retry=lambda: record_handoff_retry(metrics),
        )


def _read_json_object(path: Path) -> JsonObject | None:
    if not path.is_file():
        return None
    try:
        loaded: object = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return as_json_object(loaded)
