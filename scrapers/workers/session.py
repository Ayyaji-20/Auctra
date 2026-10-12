"""Per-run processing context for a property SQS worker."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta, BatchRunSummary
from ingestion.v1.inventory import (
    DiscoveryInventory,
    build_run_complete_request,
    discovery_inventory,
    may_report_run_complete,
    resolve_is_complete,
)
from scrapers.crawl.checkpoint import CheckpointStore
from scrapers.crawl.run_metrics import RunMetrics, record_handoff_retry
from scrapers.handoff import HandoffConfig, HandoffError, PageHandoffCoordinator
from scrapers.handoff.run_lifecycle import (
    apply_accepted_complete_request,
    report_run_complete_with_retry,
)
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.workers.message_handler import extract_dlq_identity
from scrapers.workers.processor import PropertyWorkQueueProcessor
from scrapers.workers.recovery import recovery_evidence
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workers.stores import OutcomeStoreError
from scrapers.workqueue.heartbeat import VisibilityHeartbeat, WorkerControl
from scrapers.workqueue.lease import OwnershipUncertainError
from scrapers.workqueue.models import PropertyWorkItem, ReceivedWorkItem
from services.auctra_api.models import BatchAcceptResult
from utils.atomic_json import atomic_write_json
from utils.identifiers import run_artifact_path
from utils.json_types import JsonObject

# Everything needed to process queued properties for one clientRunId.
@dataclass
class WorkerRunSession:

    client_run_id: str
    batch_sink: BatchSink
    batch_buffer: BatchBuffer
    handoff: PageHandoffCoordinator
    processor: PropertyWorkQueueProcessor
    observed_at: datetime
    crawl_run_id: str | None
    submit_incomplete_records: bool
    skip_count: Callable[[], int]
    checkpoint_store: CheckpointStore | None = None
    metrics: RunMetrics = field(default_factory=RunMetrics)
    run_complete_max_attempts: int = 3
    run_complete_reported: bool = False
    run_complete_retry_at: float = 0.0
    enumeration_finished: bool = False
    discovered_count: int = 0
    inventory_is_complete: bool = False
    handoff_failed: bool = False
    recovery_problem: str | None = None
    corrupted_outcome_store: bool = False
    control: WorkerControl | None = None
    ownership_uncertain: bool = False

    def __post_init__(self) -> None:
        self.processor._expected_enqueued_ids = self.expected_enqueued_ids

    def check_worker_control(self) -> None:
        if self.control is not None and self.control.ownership_uncertain:
            self.ownership_uncertain = True
            self.recovery_problem = "Heartbeat failure: receipt ownership is uncertain"
            tracker = getattr(self.processor, "ownership_tracker", None)
            if tracker is not None:
                tracker.mark_all_uncertain()
            self.control.check()

    def bind_control(self, control: WorkerControl) -> None:
        self.control = control
        self.processor._check_worker_control = self.check_worker_control
        self.handoff.before_attempt = self.check_worker_control

    def expected_enqueued_ids(self) -> set[str] | None:
        if self.checkpoint_store is None:
            return None
        checkpoint = self.checkpoint_store.load(self.client_run_id)
        if checkpoint is None or checkpoint.expected_ids_state == "unknown":
            return None
        return checkpoint.enqueued_ids | set(checkpoint.pending_enqueues)

    def is_cancelled(self) -> bool:
        if self.checkpoint_store is None:
            return False
        checkpoint = self.checkpoint_store.load(self.client_run_id)
        return checkpoint is not None and checkpoint.status in ("cancelling", "cancelled")

    def process_received(
        self,
        received: ReceivedWorkItem,
        *,
        heartbeat: VisibilityHeartbeat,
    ) -> None:
        self.check_worker_control()
        if self.is_cancelled():
            self.processor._logger.warning(
                "Run %s is cancelled; discarding message and clearing unsubmitted buffers",
                self.client_run_id,
            )
            self.batch_buffer.clear_unsubmitted()
            heartbeat.deregister(received.receipt_handle)
            self.processor._queue.delete([received.receipt_handle])
            if received.item and received.item.property_detail_id:
                self.processor._state.in_flight_ids.discard(received.item.property_detail_id)
            return

        if getattr(self, "corrupted_outcome_store", False) is True:
            raise OutcomeStoreError(
                f"Run {self.client_run_id} outcome store is corrupted; processing is blocked"
            )

        self.reconcile_unconfirmed_handoff()
        item = received.item
        if item is not None and item.is_enumeration_complete():
            self.note_enumeration_complete(item)
        page = None
        if item is not None and not item.is_enumeration_complete():
            page = item.discovered_on_page
        try:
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
        except OutcomeStoreError as exc:
            self.corrupted_outcome_store = True
            self.processor._logger.error(
                "Run %s outcome store error during processing: %s; blocking run",
                self.client_run_id,
                exc,
            )
            raise
        except HandoffError:
            self.handoff_failed = True
            raise

    def note_enumeration_complete(self, item: PropertyWorkItem) -> None:
        self.enumeration_finished = True
        if item.discovered_count is not None:
            self.discovered_count = item.discovered_count
        if item.enumeration_is_complete is not None:
            self.inventory_is_complete = item.enumeration_is_complete

    def _on_batch_committed(self, meta: BatchMeta) -> None:
        if self.checkpoint_store is None:
            return

        def mutate(current):
            if meta.sequence <= current.last_accepted_batch_sequence:
                return current
            return current.with_last_accepted_batch_sequence(meta.sequence)

        self.checkpoint_store.update(self.client_run_id, mutate)

    def _accept_batch(
        self,
        batch: JsonObject,
        meta: BatchMeta,
        accept_result: BatchAcceptResult | None = None,
    ) -> None:
        self._on_batch_committed(meta)
        self.batch_buffer.commit_accepted(meta)
        if accept_result is not None:
            self.processor.complete_batch(accept_result)
        else:
            record_keys = [
                record["recordKey"]
                for record in batch.get("records", [])
                if isinstance(record.get("recordKey"), str)
            ]
            self.processor.complete_batch(record_keys)
        self.handoff.confirm_local_commit(meta)
        self.handoff_failed = False

    def reconcile_unconfirmed_handoff(self) -> None:
        self.check_worker_control()
        parked = self.batch_buffer.unconfirmed_handoff
        if parked is None:
            return
        batch, meta = parked
        try:
            accept_result = self.handoff.submit_batch(
                self.batch_sink,
                batch,
                meta,
                page=None,
                crawl_run_id=self.crawl_run_id,
            )
        except HandoffError:
            self.handoff_failed = True
            raise
        self._accept_batch(batch, meta, accept_result)

    def flush_pending_batches(self) -> None:
        self.check_worker_control()
        if getattr(self, "corrupted_outcome_store", False) is True:
            raise OutcomeStoreError(
                f"Run {self.client_run_id} outcome store is corrupted; flushing is blocked"
            )
        self.reconcile_unconfirmed_handoff()
        trailing = self.batch_buffer.flush()
        for batch, meta in trailing:
            try:
                self.check_worker_control()
                accept_result = self.handoff.submit_batch(
                    self.batch_sink,
                    batch,
                    meta,
                    page=None,
                    crawl_run_id=self.crawl_run_id,
                )
            except (HandoffError, OwnershipUncertainError):
                self.batch_buffer.park_unconfirmed(meta, batch)
                self.handoff_failed = True
                raise
            self._accept_batch(batch, meta, accept_result)

    def try_report_run_complete(
        self, *, queue_pending: int, queue_in_flight: int
    ) -> bool:
        self.check_worker_control()
        if getattr(self, "corrupted_outcome_store", False) is True:
            return False
        if self.run_complete_reported:
            return False
        if time.monotonic() < self.run_complete_retry_at:
            return False
        if not self._enumeration_is_finished():
            return False
        if queue_pending > 0 or queue_in_flight > 0:
            # We log this, but don't block completion if accounting matches
            self.processor._logger.debug(
                "Queue not fully empty (pending=%s, in_flight=%s) but checking accounting",
                queue_pending, queue_in_flight
            )
        if self.processor.state.pending_leases:
            return False
        if self.batch_buffer.unconfirmed_handoff is not None:
            return False
        if self.batch_buffer.pending_record_keys():
            return False

        self.reconcile_verified_dead_letters()

        try:
            if not self._outcomes_are_fully_accounted():
                return False

            inventory = self._resolve_inventory()
            if inventory is None:
                return False
            if not isinstance(self.batch_sink, HttpBatchSink):
                summary = self._build_run_summary(inventory)
                self.batch_sink.write_run_summary(summary)
                self._finalize_local_run(summary)
                return True

            summary = self._build_run_summary(inventory)
        except OutcomeStoreError as exc:
            self.corrupted_outcome_store = True
            self.processor._logger.error(
                "Run %s outcome store error during completion: %s; blocking finalization",
                self.client_run_id,
                exc,
            )
            return False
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
            accepted_request = self._send_run_complete(summary, inventory)
            if accepted_request is None:
                self.run_complete_retry_at = (
                    time.monotonic() + _RUN_COMPLETE_RETRY_SECONDS
                )
                self.processor._logger.error(
                    "Run-complete not accepted for clientRunId=%s; worker keeps polling",
                    self.client_run_id,
                )
                return False
            apply_accepted_complete_request(summary, accepted_request)
        self.batch_sink.write_run_summary(summary)
        self._finalize_local_run(summary)
        return True

    def _enumeration_is_finished(self) -> bool:
        if self.enumeration_finished:
            return True
        return self._hydrate_enumeration_from_checkpoint()

    def _hydrate_enumeration_from_checkpoint(self) -> bool:
        checkpoint = (
            self.checkpoint_store.load(self.client_run_id)
            if self.checkpoint_store is not None
            else None
        )
        if checkpoint is None or not checkpoint.enumeration_complete:
            return False
        self.enumeration_finished = True
        if checkpoint.discovered_count is not None:
            self.discovered_count = checkpoint.discovered_count
        if checkpoint.is_complete is not None:
            self.inventory_is_complete = checkpoint.is_complete
        self._restore_durable_outcomes()
        return True

    def _resolve_inventory(self) -> DiscoveryInventory | None:
        if not self.enumeration_finished:
            self._hydrate_enumeration_from_checkpoint()
        if not self.enumeration_finished:
            return None
        return discovery_inventory(
            run_state="complete" if self.inventory_is_complete else "limited",
            is_complete=self.inventory_is_complete,
            discovered_count=self.discovered_count,
        )

    def _outcomes_are_fully_accounted(self) -> bool:
        if self.checkpoint_store is None:
            return False
        checkpoint = self.checkpoint_store.load(self.client_run_id)
        if checkpoint is None:
            return False
        self.recovery_problem = checkpoint.recovery_problem
        if self.recovery_problem is not None:
            self.processor._logger.error(
                "Cannot complete clientRunId=%s: %s",
                self.client_run_id, self.recovery_problem,
            )
            return False
        # Flush before using worker markers as durable accounting evidence.
        self.processor._processed_store.flush()
        if not checkpoint.accounts_for(self.processor._processed_store.outcomes):
            self.processor._logger.debug(
                "Identity accounting incomplete clientRunId=%s ledgerState=%s",
                self.client_run_id, checkpoint.expected_ids_state,
            )
            return False

        return True

    def reconcile_verified_dead_letters(self) -> int:
        """Poll and reconcile verified DLQ messages matching this session."""
        queue = getattr(self.processor, "_queue", None)
        if queue is None or not hasattr(queue, "receive_dead_letter"):
            return 0

        expected_ids = self.expected_enqueued_ids()
        if expected_ids is None:
            return 0

        try:
            dlq_items = queue.receive_dead_letter(max_messages=10)
        except Exception as exc:
            self.processor._logger.warning(
                "Failed to receive from DLQ for reconciliation: %s",
                exc,
            )
            return 0

        if not isinstance(dlq_items, (list, tuple)):
            return 0


        store = getattr(self.processor, "_processed_store", None)
        if store is None or not hasattr(store, "write_outcome"):
            return 0

        reconciled = 0
        reconciled_handles: list[str] = []
        checkpoint = self.checkpoint_store.load(self.client_run_id) if self.checkpoint_store else None
        for dlq_item in dlq_items:
            raw_body = getattr(dlq_item, "raw_body", None)
            if not isinstance(raw_body, str):
                continue
            run_id, prop_id = extract_dlq_identity(raw_body)
            # 1. Ignore if run_id does not match this session's client_run_id
            if not run_id or run_id != self.client_run_id:
                continue
            # 2. Ignore if prop_id is invalid or not in this run's expected ledger
            if not prop_id or prop_id not in expected_ids:
                continue

            # 3. Only if verified for this run and ledger, persist failed outcome
            checkpoint_outcome = checkpoint.outcomes.get(prop_id) if checkpoint else None
            if store.get_outcome(prop_id) is None and checkpoint_outcome is None:
                store.write_outcome(prop_id, "failed")
                if getattr(self.processor, "_on_outcome", None):
                    self.processor._on_outcome(prop_id, "failed")
                reconciled += 1
            reconciled_handles.append(dlq_item.receipt_handle)

        if hasattr(queue, "delete_dead_letter") and reconciled_handles:
            try:
                queue.delete_dead_letter(reconciled_handles)
            except Exception as exc:
                self.processor._logger.warning(
                    "Failed to delete reconciled DLQ handles: %s", exc
                )

        if reconciled > 0:
            self._restore_durable_outcomes()

        return reconciled

    def _restore_durable_outcomes(self) -> None:
        store = getattr(self.processor, "_processed_store", None)
        if store is not None and hasattr(store, "count_by_outcome"):
            try:
                failed_count = store.count_by_outcome("failed")
                if isinstance(failed_count, int) and failed_count > self.metrics.queue_dead_lettered_count:
                    self.metrics.queue_dead_lettered_count = failed_count
            except Exception:
                pass
        if self.checkpoint_store is None:
            return
        checkpoint = self.checkpoint_store.load(self.client_run_id)
        if checkpoint is None:
            return
        dlq_count = getattr(checkpoint, "dead_lettered_count", None)
        if isinstance(dlq_count, int) and dlq_count > self.metrics.queue_dead_lettered_count:
            self.metrics.queue_dead_lettered_count = dlq_count

    def _build_run_summary(self, inventory: DiscoveryInventory) -> BatchRunSummary:
        self._restore_durable_outcomes()
        processor_state = self.processor.state
        is_complete = resolve_is_complete(inventory)
        if (
            processor_state.circuit_breaker_tripped
            or processor_state.mapping_breaker_tripped
            or processor_state.final_drain_timed_out
        ):
            is_complete = False
        if self.metrics.queue_dead_lettered_count > 0:
            is_complete = False
        store = getattr(self.processor, "_processed_store", None)
        failed_count = getattr(store, "failed_count", 0) if store is not None else 0
        if isinstance(failed_count, int) and failed_count > 0:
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
    ) -> JsonObject | None:
        assert isinstance(self.batch_sink, HttpBatchSink)
        request = build_run_complete_request(
            ended_at=datetime.now(timezone.utc).replace(microsecond=0),
            summary=summary,
            inventory=inventory,
        )
        return report_run_complete_with_retry(
            self.batch_sink,
            request,
            idempotency_key=f"{summary.client_run_id}:complete",
            client_run_id=summary.client_run_id,
            logger=self.processor._logger,
            max_attempts=self.run_complete_max_attempts,
            request_path=(run_artifact_path(self.checkpoint_store.checkpoint_dir,
                          self.client_run_id, ".complete_req.json")
                          if isinstance(getattr(self.checkpoint_store, "checkpoint_dir", None), Path)
                          else None),
        )

    def _finalize_local_run(self, summary: BatchRunSummary | None = None) -> None:
        if self.checkpoint_store is not None:
            ended_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
            self.checkpoint_store.finalize(
                self.client_run_id,
                ended_at=ended_at,
                discovered_count=(
                    summary.discovered_count if summary is not None else None
                ),
                submitted_record_count=(
                    summary.submitted_record_count if summary is not None else None
                ),
                locally_rejected_count=(
                    summary.locally_rejected_count if summary is not None else None
                ),
                is_complete=summary.is_complete if summary is not None else None,
                last_accepted_batch_sequence=(
                    summary.last_sequence if summary is not None else None
                ),
            )
        self.run_complete_reported = True


class WorkerSessionRegistry:
    """Create and cache worker sessions keyed by clientRunId."""

    def __init__(
        self,
        *,
        open_session: Callable[[str], WorkerRunSession],
        logger: logging.Logger,
        shutdown: ShutdownSignal,
        authoritative_recover_fn: Callable[[str], WorkerRunSession | None] | None = None,
        control: WorkerControl | None = None,
        recovery_dir: Path | None = None,
    ) -> None:
        self._control = control
        self._recovery_dir = recovery_dir
        self._recovery_instance_id = uuid4().hex
        self._open_session = open_session
        self._logger = logger
        self._shutdown = shutdown
        self._authoritative_recover_fn = authoritative_recover_fn
        self._sessions: dict[str, WorkerRunSession] = {}
        self._blocked_runs: set[str] = set()

    def is_blocked(self, client_run_id: str) -> bool:
        return client_run_id in self._blocked_runs

    def register_authoritative_recovery(
        self,
        recover_fn: Callable[[str], WorkerRunSession | None],
    ) -> None:
        self._authoritative_recover_fn = recover_fn

    def recovery_path(self, client_run_id: str) -> Path | None:
        if self._recovery_dir is None:
            return None
        key = sha256(client_run_id.encode("utf-8")).hexdigest()
        return self._recovery_dir / key / f"{self._recovery_instance_id}.json"

    def preserve_uncertain_sessions(self) -> None:
        for session in self.all_sessions():
            session.ownership_uncertain = True
            session.recovery_problem = "Heartbeat failure: receipt ownership is uncertain"
            tracker = getattr(session.processor, "ownership_tracker", None)
            if tracker is not None:
                tracker.mark_all_uncertain()
            path = self.recovery_path(session.client_run_id)
            if path is not None:
                atomic_write_json(path, recovery_evidence(
                    client_run_id=session.client_run_id, crawl_run_id=session.crawl_run_id,
                    problem=session.recovery_problem, buffer=session.batch_buffer,
                    pending_outcomes=session.processor._processed_store.pending_outcomes,
                    pending_leases=session.processor.state.pending_leases))
            self._logger.error("Paused run %s for ownership recovery; evidence=%s",
                               session.client_run_id, path)

    def session_for(self, client_run_id: str) -> WorkerRunSession:
        if self._control is not None:
            self._control.check()
        path = self.recovery_path(client_run_id)
        if client_run_id not in self._sessions and path is not None and any(path.parent.glob("*.json")):
            self._blocked_runs.add(client_run_id)
            raise OutcomeStoreError(
                f"Run {client_run_id} requires ownership/submission reconciliation from {path.parent}"
            )
        if client_run_id in self._blocked_runs:
            if self._authoritative_recover_fn is not None:
                recovered = self._authoritative_recover_fn(client_run_id)
                if recovered is not None:
                    self._blocked_runs.discard(client_run_id)
                    if self._control is not None:
                        recovered.bind_control(self._control)
                    self._sessions[client_run_id] = recovered
                    self._logger.info(
                        "Authoritatively recovered session for run %s from backend evidence",
                        client_run_id,
                    )
                    return recovered
            raise OutcomeStoreError(
                f"Run {client_run_id} is blocked due to corrupt outcome store"
            )

        existing = self._sessions.get(client_run_id)
        if (
            existing is not None
            and getattr(existing, "corrupted_outcome_store", False) is True
        ):
            self._blocked_runs.add(client_run_id)
            raise OutcomeStoreError(
                f"Run {client_run_id} is blocked due to corrupt outcome store"
            )
        if (
            existing is not None
            and existing.batch_buffer.unconfirmed_handoff is not None
        ):
            return existing
        if existing is not None and not existing.handoff_failed:
            return existing
        if existing is not None and existing.handoff_failed:
            del self._sessions[client_run_id]
            self._logger.warning(
                "Reopening worker session for clientRunId=%s after handoff failure",
                client_run_id,
            )
        try:
            session = self._open_session(client_run_id)
        except OutcomeStoreError as exc:
            self._blocked_runs.add(client_run_id)
            self._logger.error(
                "Outcome store error for run %s: %s; blocking normal processing and preserving file",
                client_run_id,
                exc,
            )
            if self._authoritative_recover_fn is not None:
                recovered = self._authoritative_recover_fn(client_run_id)
                if recovered is not None:
                    self._blocked_runs.discard(client_run_id)
                    if self._control is not None:
                        recovered.bind_control(self._control)
                    self._sessions[client_run_id] = recovered
                    self._logger.info(
                        "Authoritatively recovered session for run %s from backend evidence",
                        client_run_id,
                    )
                    return recovered
            raise
        if self._control is not None:
            session.bind_control(self._control)
        self._sessions[client_run_id] = session
        if self._control is not None:
            self._control.check()
        self._logger.info("Opened worker session for clientRunId=%s", client_run_id)
        return session

    def all_sessions(self) -> list[WorkerRunSession]:
        return list(self._sessions.values())

    def discard(self, client_run_id: str) -> None:
        self._sessions.pop(client_run_id, None)

    # Recover enumerated sessions from the checkpoint.
    def recover_enumerated_sessions(
        self,
        client_run_ids: Iterable[str],
    ) -> None:
        for client_run_id in client_run_ids:
            if client_run_id in self._blocked_runs:
                continue
            existing = self._sessions.get(client_run_id)
            if existing is not None and not existing.handoff_failed:
                continue
            if (
                existing is not None
                and existing.batch_buffer.unconfirmed_handoff is not None
            ):
                continue
            try:
                self.session_for(client_run_id)
            except OutcomeStoreError as exc:
                self._logger.error(
                    "Outcome store error recovering enumerated session clientRunId=%s: %s; blocking run",
                    client_run_id,
                    exc,
                )
            except Exception:
                self._logger.exception(
                    "Failed to recover enumerated session clientRunId=%s; "
                    "will retry on next idle",
                    client_run_id,
                )

    def on_idle(
        self,
        *,
        queue_pending: int,
        queue_in_flight: int,
        recoverable_client_run_ids: Callable[[], Iterable[str]] | None = None,
    ) -> None:
        if self._control is not None:
            self._control.check()
        if (
            queue_pending == 0
            and queue_in_flight == 0
            and recoverable_client_run_ids is not None
        ):
            self.recover_enumerated_sessions(recoverable_client_run_ids())

        finalized: list[str] = []
        failed: list[str] = []
        for client_run_id, session in list(self._sessions.items()):
            if (
                client_run_id in self._blocked_runs
                or getattr(session, "corrupted_outcome_store", False) is True
            ):
                self._logger.warning(
                    "Worker session for clientRunId=%s has corrupt outcome store; skipping finalization",
                    client_run_id,
                )
                continue
            if getattr(session, "is_cancelled", lambda: False)() is True:
                self._logger.warning(
                    "Worker session for clientRunId=%s is cancelled; discarding from registry",
                    client_run_id,
                )
                if hasattr(session, "batch_buffer") and hasattr(
                    session.batch_buffer, "clear_unsubmitted"
                ):
                    session.batch_buffer.clear_unsubmitted()
                del self._sessions[client_run_id]
                continue
            try:
                session.flush_pending_batches()
                if session.try_report_run_complete(
                    queue_pending=queue_pending,
                    queue_in_flight=queue_in_flight,
                ):
                    finalized.append(client_run_id)
            except OwnershipUncertainError:
                self.preserve_uncertain_sessions()
                return
            except HandoffError as exc:
                self._logger.error(
                    "Handoff unconfirmed for clientRunId=%s code=%s; "
                    "retaining session and leases for exact replay",
                    client_run_id,
                    exc.failure.error_code,
                )
            except Exception:
                self._logger.exception(
                    "Idle flush/run-complete failed clientRunId=%s; "
                    "preserving recovery evidence; worker will pause this run",
                    client_run_id,
                )
                session.processor.preserve_uncertain_submission(session.batch_buffer, session.crawl_run_id)
                self._blocked_runs.add(client_run_id)
        for client_run_id in finalized:
            del self._sessions[client_run_id]
            self._logger.info("Closed worker session for clientRunId=%s", client_run_id)
        for client_run_id in failed:
            self.discard(client_run_id)
            self._logger.info(
                "Discarded worker session for clientRunId=%s after idle failure",
                client_run_id,
            )

    def drain_on_shutdown(
        self,
        *,
        queue_pending: int,
        queue_in_flight: int,
    ) -> None:
        if self._control is not None and self._control.ownership_uncertain:
            self.preserve_uncertain_sessions()
            return
        # Hand off buffered records while ownership remains certain.
        for session in self.all_sessions():
            if (
                session.client_run_id in self._blocked_runs
                or getattr(session, "corrupted_outcome_store", False) is True
            ):
                self._logger.warning(
                    "Skipping shutdown flush/finalization for blocked run %s",
                    session.client_run_id,
                )
                session.processor.abandon_pending_leases()
                self.discard(session.client_run_id)
                continue
            pending = len(session.batch_buffer.pending_record_keys())
            try:
                if pending:
                    self._logger.info(
                        "Shutdown flush clientRunId=%s pendingRecords=%s",
                        session.client_run_id,
                        pending,
                    )
                session.flush_pending_batches()
                session.try_report_run_complete(
                    queue_pending=queue_pending,
                    queue_in_flight=queue_in_flight,
                )
                if (
                    session.batch_buffer.pending_record_keys()
                    or getattr(session.batch_buffer, "unconfirmed_handoff", None) is not None
                ):
                    session.processor.preserve_uncertain_submission(session.batch_buffer, session.crawl_run_id)
                    continue
                if self._control is not None and self._control.ownership_uncertain:
                    self.preserve_uncertain_sessions()
                    return
                try:
                    session.processor.abandon_pending_leases()
                except OwnershipUncertainError:
                    self.preserve_uncertain_sessions()
                    return
                self.discard(session.client_run_id)
            except Exception:
                self._logger.exception(
                    "Shutdown flush/run-complete failed clientRunId=%s",
                    session.client_run_id,
                )
                session.processor.preserve_uncertain_submission(session.batch_buffer, session.crawl_run_id)
                self._blocked_runs.add(session.client_run_id)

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


_RUN_COMPLETE_RETRY_SECONDS = 60.0
