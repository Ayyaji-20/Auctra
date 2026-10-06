"""Tests for worker session registry lifecycle."""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest

from ingestion.v1.batching import BatchBuffer
from scrapers.handoff.failure import HandoffError, HandoffFailure
from scrapers.workers.processor import WorkQueueDrainState
from scrapers.workers.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.workers.shutdown import ShutdownSignal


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


def _real_session(*, handoff) -> WorkerRunSession:
    processor = MagicMock()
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
    session.processor.abandon_pending_leases.assert_called_once()
    assert registry.all_sessions() == []


def test_drain_on_shutdown_abandons_leases_when_flush_fails():
    session = MagicMock()
    session.client_run_id = "run-1"
    session.batch_buffer.pending_record_keys.return_value = []
    session.flush_pending_batches.side_effect = RuntimeError("flush failed")
    registry = _registry(session)
    registry.session_for("run-1")

    registry.drain_on_shutdown(queue_pending=1, queue_in_flight=0)

    session.try_report_run_complete.assert_not_called()
    session.processor.abandon_pending_leases.assert_called_once()
    assert registry.all_sessions() == []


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
