"""Tests for worker session registry lifecycle."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from ingestion.v1.batching import BatchBuffer
from scrapers.crawl.checkpoint import CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.handoff import HandoffConfig, PageHandoffCoordinator
from scrapers.handoff.failure import HandoffError, HandoffFailure
from scrapers.workers.processor import PendingLease, WorkQueueDrainState
from scrapers.workers.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workers.stores import OutcomeStoreError, RunOutcomeStore
from scrapers.workqueue.heartbeat import WorkerControl
from scrapers.workqueue.in_memory import InMemoryPropertyWorkQueue
from scrapers.workqueue.lease import (
    MessageLease,
    OwnershipUncertainError,
    ReceiptOwnershipTracker,
)
from services.auctra_api import ApiTransportError
from services.auctra_api.models import BatchAcceptResult, RecordResult


def _registry(session: MagicMock) -> WorkerSessionRegistry:
    session.batch_buffer.unconfirmed_handoff = None
    return WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )


def _handoff_error(sequence: int = 1) -> HandoffError:
    return HandoffError(
        HandoffFailure(
            client_run_id="run-1",
            batch_id="run-1:0001",
            sequence=sequence,
            page=None,
            attempt=1,
            max_attempts=1,
            error_code="TRANSIENT",
            message="api down",
            retryable=True,
        )
    )


def _real_session(*, handoff, processor: MagicMock | None = None) -> WorkerRunSession:
    if processor is None:
        processor = MagicMock()
        processor.state = WorkQueueDrainState()
    elif not hasattr(processor, "state"):
        processor.state = WorkQueueDrainState()
    buffer = BatchBuffer(
        batch_size=10,
        client_run_id="run-1",
        source_name="BAANKNET",
        scope={"pageSize": 25},
    )
    wire = {
        "recordKey": "BAANKNET:1",
        "sourceRecordId": "1",
        "sourceName": "BAANKNET",
    }
    assert buffer.add(wire) == []
    return WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=buffer,
        handoff=handoff,
        processor=processor,
        observed_at=datetime(2026, 8, 15, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
    )


def test_on_idle_evicts_session_after_run_complete():
    session = MagicMock()
    session.try_report_run_complete.return_value = True
    registry = _registry(session)
    registry.session_for("run-1")

    registry.on_idle(queue_pending=0, queue_in_flight=0)

    assert registry.all_sessions() == []
    session.flush_pending_batches.assert_called_once()


def test_on_idle_keeps_session_when_run_is_still_open():
    session = MagicMock()
    session.try_report_run_complete.return_value = False
    registry = _registry(session)
    registry.session_for("run-1")

    registry.on_idle(queue_pending=1, queue_in_flight=0)

    assert registry.all_sessions() == [session]


def test_on_idle_retains_session_after_handoff_failure():
    session = MagicMock()
    session.flush_pending_batches.side_effect = _handoff_error()
    registry = _registry(session)
    registry.session_for("run-1")

    registry.on_idle(queue_pending=0, queue_in_flight=0)

    assert registry.all_sessions() == [session]
    session.processor.abandon_pending_leases.assert_not_called()


def test_session_for_reopens_after_handoff_failed_flag():
    first = MagicMock()
    first.handoff_failed = True
    first.batch_buffer.unconfirmed_handoff = None
    second = MagicMock()
    second.handoff_failed = False
    second.batch_buffer.unconfirmed_handoff = None
    opener = MagicMock(side_effect=[first, second])
    registry = WorkerSessionRegistry(
        open_session=opener,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    assert registry.session_for("run-1") is first
    assert registry.session_for("run-1") is second
    assert opener.call_count == 2


def test_session_for_keeps_session_with_unconfirmed_handoff():
    first = MagicMock()
    first.handoff_failed = True
    first.batch_buffer.unconfirmed_handoff = (MagicMock(), MagicMock())
    opener = MagicMock(return_value=first)
    registry = WorkerSessionRegistry(
        open_session=opener,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    assert registry.session_for("run-1") is first
    assert registry.session_for("run-1") is first
    assert opener.call_count == 1


def test_drain_on_shutdown_flushes_then_abandons_leases():
    session = MagicMock()
    session.client_run_id = "run-1"
    session.batch_buffer.pending_record_keys.return_value = ["BAANKNET:1"]
    registry = _registry(session)
    registry.session_for("run-1")

    registry.drain_on_shutdown(queue_pending=0, queue_in_flight=0)

    session.flush_pending_batches.assert_called_once()
    session.try_report_run_complete.assert_called_once_with(
        queue_pending=0,
        queue_in_flight=0,
    )
    session.processor.abandon_pending_leases.assert_not_called()
    session.processor.preserve_uncertain_submission.assert_called_once_with(session.batch_buffer, session.crawl_run_id)
    assert registry.all_sessions() == [session]


def test_drain_on_shutdown_preserves_leases_when_flush_fails():
    session = MagicMock()
    session.client_run_id = "run-1"
    session.batch_buffer.pending_record_keys.return_value = []
    session.flush_pending_batches.side_effect = RuntimeError("flush failed")
    registry = _registry(session)
    registry.session_for("run-1")

    registry.drain_on_shutdown(queue_pending=1, queue_in_flight=0)

    session.try_report_run_complete.assert_not_called()
    session.processor.abandon_pending_leases.assert_not_called()
    session.processor.preserve_uncertain_submission.assert_called_once_with(session.batch_buffer, session.crawl_run_id)
    assert registry.all_sessions() == [session]


def test_flush_pending_batches_parks_and_replays_same_sequence():
    handoff = MagicMock()
    handoff.submit_batch.side_effect = [_handoff_error(), None]
    session = _real_session(handoff=handoff)
    buffer = session.batch_buffer
    processor = session.processor

    with pytest.raises(HandoffError):
        session.flush_pending_batches()

    assert session.handoff_failed is True
    assert buffer.pending_count == 0
    parked = buffer.unconfirmed_handoff
    assert parked is not None
    assert parked[1].sequence == 1
    assert parked[1].idempotency_key == "run-1:0001"

    session.flush_pending_batches()

    assert handoff.submit_batch.call_count == 2
    first_meta = handoff.submit_batch.call_args_list[0].args[2]
    second_meta = handoff.submit_batch.call_args_list[1].args[2]
    assert first_meta.sequence == 1
    assert second_meta.sequence == 1
    assert first_meta.idempotency_key == second_meta.idempotency_key
    assert first_meta is second_meta
    assert buffer.unconfirmed_handoff is None
    assert buffer.pending_count == 0
    processor.complete_batch.assert_called_once_with(["BAANKNET:1"])


def test_on_idle_replays_exact_batch_after_accepted_response_lost():
    accepted_keys: list[str] = []

    def submit_batch(_sink, batch, meta, **_kwargs):
        key = meta.idempotency_key
        if key not in accepted_keys:
            accepted_keys.append(key)
            raise _handoff_error(meta.sequence)

    handoff = MagicMock()
    handoff.submit_batch.side_effect = submit_batch
    session = _real_session(handoff=handoff)
    opener = MagicMock(return_value=session)
    registry = WorkerSessionRegistry(
        open_session=opener,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )
    assert registry.session_for("run-1") is session

    registry.on_idle(queue_pending=0, queue_in_flight=0)

    assert registry.all_sessions() == [session]
    session.processor.abandon_pending_leases.assert_not_called()
    assert accepted_keys == ["run-1:0001"]
    assert session.batch_buffer.unconfirmed_handoff is not None
    assert registry.session_for("run-1") is session
    assert opener.call_count == 1

    handoff.submit_batch.side_effect = None
    handoff.submit_batch.return_value = None
    registry.on_idle(queue_pending=0, queue_in_flight=0)

    assert handoff.submit_batch.call_count == 2
    first_meta = handoff.submit_batch.call_args_list[0].args[2]
    second_meta = handoff.submit_batch.call_args_list[1].args[2]
    assert first_meta.sequence == 1
    assert second_meta.sequence == 1
    assert first_meta.idempotency_key == "run-1:0001"
    assert second_meta.idempotency_key == "run-1:0001"
    assert first_meta is second_meta
    assert accepted_keys == ["run-1:0001"]
    assert session.batch_buffer.unconfirmed_handoff is None
    session.processor.complete_batch.assert_called_once_with(["BAANKNET:1"])
    session.processor.abandon_pending_leases.assert_not_called()


def test_on_idle_recovers_enumerated_session_when_queue_empty():
    session = MagicMock()
    session.handoff_failed = False
    session.batch_buffer.unconfirmed_handoff = None
    session.try_report_run_complete.return_value = True
    opener = MagicMock(return_value=session)
    registry = WorkerSessionRegistry(
        open_session=opener,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    assert registry.all_sessions() == []
    registry.on_idle(
        queue_pending=0,
        queue_in_flight=0,
        recoverable_client_run_ids=lambda: ["run-1"],
    )

    opener.assert_called_once_with("run-1")
    session.try_report_run_complete.assert_called_once_with(
        queue_pending=0,
        queue_in_flight=0,
    )
    assert registry.all_sessions() == []


def test_on_idle_skips_recovery_when_queue_not_empty():
    opener = MagicMock()
    registry = WorkerSessionRegistry(
        open_session=opener,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    registry.on_idle(
        queue_pending=1,
        queue_in_flight=0,
        recoverable_client_run_ids=lambda: ["run-1"],
    )

    opener.assert_not_called()
    assert registry.all_sessions() == []


def test_registry_blocks_run_and_preserves_damaged_file_on_outcome_store_error(tmp_path: Path):
    corrupt_file = tmp_path / "run-corrupt.processed.json"
    corrupt_content = "{\"outcomes\": {invalid_json..."
    corrupt_file.write_text(corrupt_content, encoding="utf-8")

    logger = MagicMock()
    opener = MagicMock()
    def failing_open(client_run_id: str):
        # Trigger real loading error
        RunOutcomeStore(corrupt_file)
    opener.side_effect = failing_open

    registry = WorkerSessionRegistry(
        open_session=opener,
        logger=logger,
        shutdown=ShutdownSignal(),
    )

    with pytest.raises(OutcomeStoreError):
        registry.session_for("run-corrupt")

    # 1. Damaged file is preserved on disk with original content
    assert corrupt_file.exists()
    assert corrupt_file.read_text(encoding="utf-8") == corrupt_content

    # 2. Run ID and error reason are logged
    assert logger.error.called
    log_args = logger.error.call_args[0]
    assert "run-corrupt" in log_args
    assert any("Outcome store error" in str(arg) or "OutcomeStoreError" in str(arg) for arg in log_args)

    # 3. Registry blocks the run
    assert registry.is_blocked("run-corrupt")

    # 4. Subsequent session_for calls are blocked without re-opening or overwriting
    with pytest.raises(OutcomeStoreError, match="blocked"):
        registry.session_for("run-corrupt")
    assert opener.call_count == 1
    assert corrupt_file.read_text(encoding="utf-8") == corrupt_content


def test_session_blocks_normal_processing_on_corrupt_outcome_store():
    session = _real_session(handoff=MagicMock())
    session.corrupted_outcome_store = True

    work_item = MagicMock()
    heartbeat = MagicMock()

    # Normal processing is blocked
    with pytest.raises(OutcomeStoreError, match="outcome store is corrupted; processing is blocked"):
        session.process_received(work_item, heartbeat=heartbeat)

    # Finalization is blocked
    assert session.try_report_run_complete(queue_pending=0, queue_in_flight=0) is False


def test_registry_on_idle_blocks_finalization_for_blocked_runs():
    session = MagicMock()
    session.try_report_run_complete.return_value = True
    session.corrupted_outcome_store = True
    logger = MagicMock()
    registry = WorkerSessionRegistry(
        open_session=lambda _rid: session,
        logger=logger,
        shutdown=ShutdownSignal(),
    )
    # Manually register session and mark run as blocked
    registry._sessions["run-blocked"] = session
    registry._blocked_runs.add("run-blocked")

    registry.on_idle(queue_pending=0, queue_in_flight=0)

    # Session is not finalized and remains blocked in registry
    session.try_report_run_complete.assert_not_called()
    assert "run-blocked" in registry._sessions
    assert registry.is_blocked("run-blocked")


def test_registry_authoritative_recovery_from_backend_evidence(tmp_path: Path):
    corrupt_file = tmp_path / "run-rec.processed.json"
    corrupt_file.write_text("{bad-json", encoding="utf-8")

    logger = MagicMock()
    def failing_open(client_run_id: str):
        RunOutcomeStore(corrupt_file)

    recovered_session = MagicMock()
    recovered_session.client_run_id = "run-rec"
    recovered_session.corrupted_outcome_store = False
    recovered_session.batch_buffer.unconfirmed_handoff = None
    recovered_session.handoff_failed = False

    recovery_hook = MagicMock()

    registry = WorkerSessionRegistry(
        open_session=failing_open,
        logger=logger,
        shutdown=ShutdownSignal(),
        authoritative_recover_fn=recovery_hook,
    )

    # When recovery hook returns None, run remains blocked
    recovery_hook.return_value = None
    with pytest.raises(OutcomeStoreError):
        registry.session_for("run-rec")
    assert registry.is_blocked("run-rec")

    # When authoritative recovery returns recovered session from backend
    recovery_hook.return_value = recovered_session
    session = registry.session_for("run-rec")
    assert session is recovered_session
    assert not registry.is_blocked("run-rec")
    assert registry.session_for("run-rec") is recovered_session


def test_session_flush_carries_structured_accept_result_to_processor():

    accept_result = BatchAcceptResult(
        crawl_run_id="run-structured",
        batch_id="run-structured:0001",
        sequence=1,
        status="ACCEPTED",
        record_count=1,
        valid_count=1,
        invalid_count=0,
        results=[RecordResult(record_key="BAANKNET:1", status="VALID")],
        created=True,
    )

    handoff = MagicMock()
    handoff.submit_batch.return_value = accept_result

    processor = MagicMock()
    session = _real_session(handoff=handoff, processor=processor)

    session.flush_pending_batches()

    handoff.submit_batch.assert_called_once()
    processor.complete_batch.assert_called_once_with(accept_result)


@pytest.mark.parametrize("expected,outcomes,complete", [
    ([], {}, True),
    (["a"], {"a": "accepted"}, True),
    (["a"], {"a": "skipped"}, True),
    (["a"], {"a": "failed"}, True),
    (["a"], {"wrong": "accepted"}, False),
    (["a"], {"a": "accepted", "extra": "accepted"}, False),
    (["a"], {}, False),
    ([], {"extra": "accepted"}, False),
    (["a"], {"a": "pending"}, False),
])
def test_accounting_requires_exact_sealed_identities(tmp_path, expected, outcomes, complete):
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1", source_name="BAANKNET", crawl_scope={},
        start_page=1, contract_version="v1",
    ).with_enqueued_ids(expected).mark_enumeration_complete(discovered_count=100)
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(checkpoint)
    session = _real_session(handoff=MagicMock())
    session.checkpoint_store = store
    markers = RunOutcomeStore(tmp_path / "markers.json")
    for identity, outcome in outcomes.items():
        if outcome != "pending":
            markers.mark(identity, outcome)
    if any(outcome == "pending" for outcome in outcomes.values()):
        markers = MagicMock(outcomes=outcomes)
    session.processor._processed_store = markers
    assert session._outcomes_are_fully_accounted() is complete
    if outcomes and "pending" not in outcomes.values():
        assert (tmp_path / "markers.json").exists()


@pytest.mark.parametrize("discovered_count", [0, 4])
def test_unknown_legacy_ledger_blocks_completion(tmp_path, discovered_count):
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1", source_name="BAANKNET", crawl_scope={},
        start_page=1, contract_version="v1",
    ).to_wire()
    for key in ("checkpointFormatVersion", "expectedIdsState", "expectedUniqueCount", "enqueuedIds"):
        del checkpoint[key]
    checkpoint.update(discoveredCount=discovered_count, enumerationComplete=True)
    store = LocalFileCheckpointStore(tmp_path)
    store.create(CrawlCheckpoint.from_wire(checkpoint))
    session = _real_session(handoff=MagicMock())
    session.checkpoint_store = store
    session.processor._processed_store = RunOutcomeStore()
    assert not session._outcomes_are_fully_accounted()
    assert "authoritative" in session.recovery_problem


def test_outcome_persistence_failure_blocks_completion(tmp_path):
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1", source_name="BAANKNET", crawl_scope={},
        start_page=1, contract_version="v1",
    ).with_enqueued_ids(["a"]).mark_enumeration_complete()
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(checkpoint)
    session = _real_session(handoff=MagicMock())
    session.checkpoint_store = store
    session.processor._processed_store = MagicMock(outcomes={"a": "accepted"})
    session.processor._processed_store.flush.side_effect = OSError("disk full")
    with pytest.raises(OSError, match="disk full"):
        session._outcomes_are_fully_accounted()
    assert store.load("run-1").status == "active"
    assert not session.run_complete_reported


def test_checkpoint_and_worker_outcomes_must_agree(tmp_path):
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1", source_name="BAANKNET", crawl_scope={},
        start_page=1, contract_version="v1",
    ).with_enqueued_ids(["a"]).with_outcomes({"a": "accepted"}).mark_enumeration_complete()
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(checkpoint)
    session = _real_session(handoff=MagicMock())
    session.checkpoint_store = store
    markers = RunOutcomeStore(tmp_path / "markers.json")
    markers.write_outcome("a", "failed")
    session.processor._processed_store = markers
    assert not session._outcomes_are_fully_accounted()


@pytest.mark.parametrize("outcome", ["accepted", "skipped"])
@pytest.mark.parametrize("has_worker_marker", [False, True])
def test_stale_dlq_message_preserves_existing_terminal_outcome(tmp_path, outcome, has_worker_marker):
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1", source_name="BAANKNET", crawl_scope={},
        start_page=1, contract_version="v1",
    ).with_enqueued_ids(["a"]).with_outcomes({"a": outcome}).mark_enumeration_complete()
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(checkpoint)
    session = _real_session(handoff=MagicMock())
    session.checkpoint_store = store
    markers = RunOutcomeStore(tmp_path / "markers.json")
    if has_worker_marker:
        markers.write_outcome("a", outcome)
    queue = InMemoryPropertyWorkQueue()
    queue.simulate_automatic_redrive("run-1", "a")
    session.processor._queue = queue
    session.processor._processed_store = markers

    assert session.reconcile_verified_dead_letters() == 0
    assert markers.get_outcome("a") == (outcome if has_worker_marker else None)
    assert queue.dead_letters == []
    assert session._outcomes_are_fully_accounted()


def test_sealed_zero_item_run_completes_without_claiming_coverage(tmp_path):
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1", source_name="BAANKNET", crawl_scope={},
        start_page=1, contract_version="v1",
    ).mark_enumeration_complete(discovered_count=0, is_complete=False)
    store = LocalFileCheckpointStore(tmp_path)
    store.create(checkpoint)
    session = _real_session(handoff=MagicMock())
    session.batch_buffer = BatchBuffer(
        batch_size=10, client_run_id="run-1", source_name="BAANKNET", scope={},
    )
    session.checkpoint_store = store
    session.processor._processed_store = RunOutcomeStore(tmp_path / "markers.json")
    assert session.try_report_run_complete(queue_pending=0, queue_in_flight=0)
    completed = store.load("run-1")
    assert completed.status == "completed"
    assert completed.is_complete is False


def test_uncertain_submission_survives_shutdown_and_blocks_restart(tmp_path):

    control = WorkerControl()
    accepted_keys = []
    def accepted_but_response_lost(_sink, batch, meta, **kwargs):
        accepted_keys.append(meta.idempotency_key)
        control.signal_ownership_uncertain()
        raise _handoff_error()
    handoff = MagicMock()
    handoff.submit_batch.side_effect = accepted_but_response_lost
    session = _real_session(handoff=handoff)
    tracker = ReceiptOwnershipTracker(uncertainty_requested=lambda: control.ownership_uncertain)
    lease = MessageLease("receipt", on_resolve=MagicMock(), tracker=tracker)
    session.processor.ownership_tracker = tracker
    session.processor.state.pending_leases["BAANKNET:1"] = PendingLease(lease, "1")
    recovery_dir = tmp_path / "recovery"
    registry = WorkerSessionRegistry(
        open_session=lambda _: session, logger=MagicMock(), shutdown=ShutdownSignal(),
        control=control, recovery_dir=recovery_dir,
    )
    registry.session_for("run-1")
    with pytest.raises(HandoffError):
        session.flush_pending_batches()
    parked = session.batch_buffer.unconfirmed_handoff
    assert parked is not None
    registry.drain_on_shutdown(queue_pending=0, queue_in_flight=1)
    assert registry.all_sessions() == [session]
    assert session.batch_buffer.unconfirmed_handoff == parked
    session.processor.abandon_pending_leases.assert_not_called()
    assert tracker.is_uncertain("receipt")
    assert accepted_keys == ["run-1:0001"]
    saved = json.loads(registry.recovery_path("run-1").read_text())
    assert saved["buffer"]["unconfirmed_handoff"]["batch"] == parked[0]
    assert saved["buffer"]["unconfirmed_handoff"]["meta"]["idempotency_key"] == "run-1:0001"
    assert saved["pending_leases"]["BAANKNET:1"]["property_detail_id"] == "1"
    opener = MagicMock()
    restarted = WorkerSessionRegistry(
        open_session=opener, logger=MagicMock(), shutdown=ShutdownSignal(),
        recovery_dir=recovery_dir, control=WorkerControl(),
    )
    with pytest.raises(OutcomeStoreError, match="requires ownership/submission reconciliation"):
        restarted.session_for("run-1")
    opener.assert_not_called()


def test_shutdown_preserves_pending_records_without_flushing(tmp_path):
    control = WorkerControl()
    handoff = MagicMock()
    session = _real_session(handoff=handoff)
    registry = WorkerSessionRegistry(
        open_session=lambda _: session, logger=MagicMock(), shutdown=ShutdownSignal(),
        control=control, recovery_dir=tmp_path,
    )
    registry.session_for("run-1")
    control.signal_ownership_uncertain()
    registry.drain_on_shutdown(queue_pending=0, queue_in_flight=1)
    handoff.submit_batch.assert_not_called()
    assert session.batch_buffer.pending_count == 1
    assert not session.run_complete_reported
    saved = json.loads(registry.recovery_path("run-1").read_text())
    assert saved["buffer"]["pending_records"][0]["recordKey"] == "BAANKNET:1"


def test_escalation_during_remote_call_parks_batch_before_shutdown(tmp_path):

    control = WorkerControl()
    handoff = PageHandoffCoordinator(HandoffConfig(), sleep=lambda _: pytest.fail("unexpected retry"))
    session = _real_session(handoff=handoff)

    def lose_response(*args, **kwargs):
        control.signal_ownership_uncertain()
        raise ApiTransportError("accepted response lost", status_code=503)

    session.batch_sink.accept_batch.side_effect = lose_response
    registry = WorkerSessionRegistry(
        open_session=lambda _: session, logger=MagicMock(), shutdown=ShutdownSignal(),
        control=control, recovery_dir=tmp_path,
    )
    registry.session_for("run-1")
    with pytest.raises(OwnershipUncertainError):
        session.flush_pending_batches()
    parked = session.batch_buffer.unconfirmed_handoff
    assert parked is not None
    assert parked[1].idempotency_key == "run-1:0001"
    registry.drain_on_shutdown(queue_pending=0, queue_in_flight=1)
    session.batch_sink.accept_batch.assert_called_once()
    session.processor.complete_batch.assert_not_called()
    session.processor.abandon_pending_leases.assert_not_called()
    assert registry.recovery_path("run-1").exists()


def test_workers_preserve_separate_recovery_evidence_for_same_run(tmp_path):

    registries = []
    for _ in range(2):
        session = _real_session(handoff=MagicMock())
        registry = WorkerSessionRegistry(
            open_session=lambda _, session=session: session,
            logger=MagicMock(), shutdown=ShutdownSignal(),
            control=WorkerControl(), recovery_dir=tmp_path,
        )
        registry.session_for("run-1")
        registries.append(registry)
    for registry in registries:
        registry._control.signal_ownership_uncertain()
        registry.drain_on_shutdown(queue_pending=0, queue_in_flight=1)
    paths = [registry.recovery_path("run-1") for registry in registries]
    assert paths[0] != paths[1]
    assert all(path.exists() for path in paths)
