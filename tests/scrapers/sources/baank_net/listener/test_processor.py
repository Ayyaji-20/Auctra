from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sources.baank_net.listener.worker import _dispatch_batch
from scrapers.sources.baank_net.listener.processor import (
    PendingLease,
    PropertyWorkQueueProcessor,
    assert_queue_empty_for_new_run,
)
from scrapers.sources.baank_net.listener.stores import RunOutcomeStore
from tests.support.recording_heartbeat import RecordingHeartbeat
from scrapers.sources.baank_net.work_queue.lease import WorkerControl
from tests.support.in_memory_queue import InMemoryPropertyWorkQueue
from scrapers.sources.baank_net.work_queue.lease import (
    LeaseResolution,
    MessageLease,
    OwnershipUncertainError,
    ReceiptOwnershipTracker,
    ReceiptStage,
)
from scrapers.sources.baank_net.messages import PropertyWorkItem, ReceivedWorkItem
from services.auctra_api.models import BatchAcceptResult, RecordResult
from scrapers.workqueue.consumer import StopReason
from tests.scrapers.sources.baank_net.helpers import make_settings


def _processor(
    queue: InMemoryPropertyWorkQueue,
    *,
    client_run_id: str = "run-mine",
    store: RunOutcomeStore | None = None,
    on_outcome: Callable[[str, str], None] | None = None,
) -> PropertyWorkQueueProcessor:
    return PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=store or RunOutcomeStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id=client_run_id,
        process_listing=lambda *_args, **_kwargs: None,
        on_outcome=on_outcome,
    )


def test_new_run_refuses_a_queue_with_leftover_messages_without_receiving_them():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-other",
                property_detail_id="1001",
                discovered_on_page=1,
            )
        ]
    )
    with pytest.raises(ScrapeError, match="earlier run"):
        assert_queue_empty_for_new_run(queue, "run-mine")
    assert queue.receive(max_messages=1)[0].receive_count == 1


def test_new_run_starts_on_an_empty_queue():
    assert_queue_empty_for_new_run(InMemoryPropertyWorkQueue(), "run-mine")


def test_foreign_run_releases_message_instead_of_deleting():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-other",
                property_detail_id="1001",
                discovered_on_page=1,
                listing={"propertyDetailId": "1001"},
            )
        ]
    )
    processor = _processor(queue)
    heartbeat = RecordingHeartbeat()
    received = queue.receive(max_messages=1)[0]
    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(
            10,
            client_run_id="run-mine",
            source_name="BAANKNET",
            scope={},
        ),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
    )

    assert queue.pending_count() == 1
    assert queue.not_visible_count() == 0
    assert queue.dead_letters == []


def test_process_one_stops_after_mapping_breaker():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-mine",
                property_detail_id="1001",
                discovered_on_page=1,
                listing={"propertyDetailId": "1001"},
            )
        ]
    )
    processed: list[str] = []
    processor = PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=RunOutcomeStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id="run-mine",
        process_listing=lambda raw, pid, page: processed.append(pid) or None,
    )
    processor.state.mapping_breaker_tripped = True
    heartbeat = RecordingHeartbeat()
    received = queue.receive(max_messages=1)[0]
    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(
            10,
            client_run_id="run-mine",
            source_name="BAANKNET",
            scope={},
        ),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
    )

    assert processed == []
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 1


def test_circuit_breaker_reports_run_failure():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-mine",
                property_detail_id="1001",
                discovered_on_page=1,
                listing={"propertyDetailId": "1001"},
            )
        ]
    )
    reports: list[str] = []

    def on_run_failure(context) -> None:
        reports.append(context.error_code)

    processor = PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=RunOutcomeStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id="run-mine",
        process_listing=lambda *_args, **_kwargs: (_ for _ in ()).throw(
            RuntimeError("upstream unavailable")
        ),
        on_run_failure=on_run_failure,
    )
    settings = processor._settings
    settings.sqs_circuit_breaker_threshold = 1
    heartbeat = RecordingHeartbeat()
    received = queue.receive(max_messages=1)[0]
    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(
            10,
            client_run_id="run-mine",
            source_name="BAANKNET",
            scope={},
        ),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
    )

    assert reports == ["TRANSIENT_CIRCUIT_BREAKER"]
    assert processor.state.circuit_breaker_tripped is True


def test_process_one_identity_resolution_failure_cleans_up():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-mine",
                property_detail_id="1001",
                discovered_on_page=1,
                listing={"propertyDetailId": "1001"},
            )
        ]
    )
    processor = _processor(queue)
    processor._process_listing = MagicMock(return_value=MagicMock())
    heartbeat = RecordingHeartbeat()
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    with patch("scrapers.sources.baank_net.listener.message_handler.resolve_listing_identity") as mock_identity:
        mock_identity.side_effect = RuntimeError("identity failed")
        processor.process_one(
            received,
            heartbeat=heartbeat,
            batch_buffer=BatchBuffer(
                10,
                client_run_id="run-mine",
                source_name="BAANKNET",
                scope={},
            ),
            batch_sink=MagicMock(),
            handoff=MagicMock(),
            observed_at=datetime.now(timezone.utc),
            crawl_run_id=None,
            submit_incomplete_records=True,
        )
    assert "1001" not in processor._state.in_flight_ids
    assert received.receipt_handle not in heartbeat._handles


def test_process_one_serialization_failure_cleans_up():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-mine",
                property_detail_id="1001",
                discovered_on_page=1,
                listing={"propertyDetailId": "1001"},
            )
        ]
    )
    processor = _processor(queue)
    processor._process_listing = MagicMock(return_value=MagicMock())

    heartbeat = RecordingHeartbeat()
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    with patch("scrapers.sources.baank_net.listener.message_handler.resolve_listing_identity") as mock_identity:
        mock_identity.return_value = MagicMock(record_key="key-1")
        with patch("scrapers.sources.baank_net.listener.message_handler.serialize_record") as mock_serialize:
            mock_serialize.side_effect = RuntimeError("serialize failed")
            processor.process_one(
                received,
                heartbeat=heartbeat,
                batch_buffer=BatchBuffer(
                    10,
                    client_run_id="run-mine",
                    source_name="BAANKNET",
                    scope={},
                ),
                batch_sink=MagicMock(),
                handoff=MagicMock(),
                observed_at=datetime.now(timezone.utc),
                crawl_run_id=None,
                submit_incomplete_records=True,
            )
    assert "1001" not in processor._state.in_flight_ids
    assert received.receipt_handle not in heartbeat._handles


def test_complete_batch_outcome_persistence_failure_retains_leases():
    queue = InMemoryPropertyWorkQueue()
    store = MagicMock()
    store.flush.side_effect = RuntimeError("outcome disk write error")

    processor = PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=store,
        metrics=RunMetrics(),
        logger=logging.getLogger("test"),
        client_run_id="run-1",
        process_listing=lambda *_a: None,
    )

    resolutions = []
    lease1 = MessageLease("h1", on_resolve=lambda h, r: resolutions.append((h, r)))
    lease2 = MessageLease("h2", on_resolve=lambda h, r: resolutions.append((h, r)))

    processor._state.pending_leases["k1"] = PendingLease(lease=lease1, property_detail_id="p1")
    processor._state.pending_leases["k2"] = PendingLease(lease=lease2, property_detail_id="p2")
    processor._state.in_flight_ids.update(["p1", "p2"])

    # Attempt complete_batch; persistence fails
    with pytest.raises(RuntimeError, match="outcome disk write error"):
        processor.complete_batch(["k1", "k2"])

    # Leases must NOT be removed from pending_leases!
    assert "k1" in processor._state.pending_leases
    assert "k2" in processor._state.pending_leases
    assert processor._state.pending_leases["k1"].lease.stage == ReceiptStage.ACCEPTED_AWAITING_ACK
    assert processor._state.pending_leases["k2"].lease.stage == ReceiptStage.ACCEPTED_AWAITING_ACK
    assert not lease1.is_resolved
    assert not lease2.is_resolved
    assert resolutions == []
    assert processor._state.in_flight_ids == {"p1", "p2"}


def test_complete_batch_deletion_failure_retains_failed_lease_for_retry():
    queue = InMemoryPropertyWorkQueue()
    store = RunOutcomeStore()

    processor = PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=store,
        metrics=RunMetrics(),
        logger=logging.getLogger("test"),
        client_run_id="run-1",
        process_listing=lambda *_a: None,
    )

    deleted_handles = []
    def on_resolve(handle: str, resolution):
        if handle == "h-flaky":
            raise RuntimeError("SQS deletion timeout")
        deleted_handles.append(handle)

    lease1 = MessageLease("h-ok", on_resolve=on_resolve)
    lease2 = MessageLease("h-flaky", on_resolve=on_resolve)

    processor._state.pending_leases["k1"] = PendingLease(lease=lease1, property_detail_id="p1")
    processor._state.pending_leases["k2"] = PendingLease(lease=lease2, property_detail_id="p2")
    processor._state.in_flight_ids.update(["p1", "p2"])

    # complete_batch runs: outcomes are persisted, lease1 resolves, lease2 fails
    processor.complete_batch(["k1", "k2"])

    # Outcome store persisted both
    assert store.is_processed("p1")
    assert store.is_processed("p2")

    # Lease 1 was resolved and removed
    assert "k1" not in processor._state.pending_leases
    assert lease1.is_resolved
    assert "p1" not in processor._state.in_flight_ids

    # Lease 2 was NOT resolved and REMAINS in pending_leases for retry
    assert "k2" in processor._state.pending_leases
    assert not lease2.is_resolved
    assert "p2" in processor._state.in_flight_ids

    # Now simulate retry where delete succeeds
    def on_resolve_retry(handle: str, resolution):
        deleted_handles.append(handle)

    lease2._on_resolve = on_resolve_retry
    processor.complete_batch(["k2"])

    assert "k2" not in processor._state.pending_leases
    assert lease2.is_resolved
    assert "p2" not in processor._state.in_flight_ids


def test_complete_batch_carries_individual_record_results_valid_and_invalid():

    queue = InMemoryPropertyWorkQueue()
    store = RunOutcomeStore()
    outcomes_reported: list[tuple[str, str]] = []
    processor = _processor(
        queue,
        store=store,
        on_outcome=lambda pid, out: outcomes_reported.append((pid, out)),
    )

    resolved: list[tuple[str, LeaseResolution]] = []
    lease1 = MessageLease("h1", on_resolve=lambda h, r: resolved.append((h, r)))
    lease2 = MessageLease("h2", on_resolve=lambda h, r: resolved.append((h, r)))

    processor._state.pending_leases["k1"] = PendingLease(lease=lease1, property_detail_id="p1")
    processor._state.pending_leases["k2"] = PendingLease(lease=lease2, property_detail_id="p2")
    processor._state.in_flight_ids.update(["p1", "p2"])

    accept_result = BatchAcceptResult(
        crawl_run_id="run-1",
        batch_id="run-1:0001",
        sequence=1,
        status="ACCEPTED",
        record_count=2,
        valid_count=1,
        invalid_count=1,
        results=[
            RecordResult(record_key="k1", status="VALID", errors=[]),
            RecordResult(record_key="k2", status="INVALID", errors=[{"field": "price", "message": "missing"}]),
        ],
        created=True,
    )

    processor.complete_batch(accept_result)

    assert store.get_outcome("p1") == "accepted"
    assert store.get_outcome("p2") == "failed"
    assert store.accepted_count == 1
    assert store.failed_count == 1

    assert lease1.is_resolved
    assert lease2.is_resolved
    assert resolved == [("h1", LeaseResolution.COMPLETE), ("h2", LeaseResolution.COMPLETE)]
    assert "k1" not in processor._state.pending_leases
    assert "k2" not in processor._state.pending_leases
    assert outcomes_reported == [("p1", "accepted"), ("p2", "failed")]


def test_shutdown_with_unresolved_work_abandons_pending_leases():
    queue = InMemoryPropertyWorkQueue()
    processor = _processor(queue)

    released = []
    lease = MessageLease("h-unresolved", on_resolve=lambda h, r: released.append((h, r)))

    processor._state.pending_leases["k1"] = PendingLease(lease=lease, property_detail_id="p1")
    processor._state.in_flight_ids.add("p1")

    processor.abandon_pending_leases()

    assert processor._state.pending_leases == {}
    assert processor._state.in_flight_ids == set()
    assert released == [("h-unresolved", LeaseResolution.ABANDON)]
    assert lease.is_resolved


def test_dispatch_batch_session_opening_failure_releases_unadmitted_with_backoff():

    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many([
        PropertyWorkItem(client_run_id="run-bad", property_detail_id="p1", discovered_on_page=1)
    ])
    received = queue.receive(max_messages=1)
    heartbeat = MagicMock()
    registry = MagicMock()
    registry.session_for.side_effect = RuntimeError("session opening failed")

    tracker = ReceiptOwnershipTracker()
    settings = Settings(_env_file=None)

    with pytest.raises(RuntimeError, match="session opening failed"):
        _dispatch_batch(
            received,
            queue=queue,
            registry=registry,
            heartbeat=heartbeat,
            logger=logging.getLogger("test"),
            poison_metrics=RunMetrics(),
            settings=settings,
            tracker=tracker,
        )

    # Unadmitted receipt was released with backoff and heartbeat was deregistered
    assert tracker.is_released(received[0].receipt_handle)
    heartbeat.deregister.assert_called_with(received[0].receipt_handle)


def test_dispatch_batch_previous_batch_flush_failure_preserves_pending_batch_and_releases_current():

    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many([
        PropertyWorkItem(client_run_id="run-1", property_detail_id="p1", discovered_on_page=1),
        PropertyWorkItem(client_run_id="run-1", property_detail_id="p2", discovered_on_page=1),
    ])
    received = queue.receive(max_messages=2)
    heartbeat = MagicMock()
    registry = MagicMock()

    tracker = ReceiptOwnershipTracker()
    tracker.register(received[0].receipt_handle)
    tracker.register(received[1].receipt_handle)
    # Simulate item 0 is already owned by a pending batch
    tracker.set_stage(received[0].receipt_handle, ReceiptStage.PENDING_BATCH)

    session = MagicMock()
    # When processing item 0, it is admitted and batched.
    def process_received_mock(item, **kwargs):
        if item.receipt_handle == received[0].receipt_handle:
            tracker.set_stage(item.receipt_handle, ReceiptStage.PENDING_BATCH)
            return
        raise RuntimeError("previous batch flush failed")

    session.process_received.side_effect = process_received_mock
    registry.session_for.return_value = session

    settings = Settings(_env_file=None)

    with pytest.raises(RuntimeError, match="previous batch flush failed"):
        _dispatch_batch(
            received,
            queue=queue,
            registry=registry,
            heartbeat=heartbeat,
            logger=logging.getLogger("test"),
            poison_metrics=RunMetrics(),
            settings=settings,
            tracker=tracker,
        )

    # Item 0 (pending batch): ownership and heartbeat PRESERVED!
    assert tracker.is_pending_or_uncertain(received[0].receipt_handle)
    assert not tracker.is_released(received[0].receipt_handle)

    # Item 1 (failed during admission): heartbeat deregistered and released!
    assert tracker.is_released(received[1].receipt_handle)
    heartbeat.deregister.assert_called_with(received[1].receipt_handle)


def test_escalation_during_detail_stops_before_outcome_or_submission():
    control = WorkerControl()
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many([PropertyWorkItem(client_run_id="run-mine", property_detail_id="1",
                                        discovered_on_page=1, listing={"propertyDetailId": "1"})])
    processor = _processor(queue)
    processor._check_worker_control = control.check
    def process_listing(*args):
        control.signal_ownership_uncertain()
        return None
    processor._process_listing = process_listing
    handoff = MagicMock()
    with pytest.raises(OwnershipUncertainError):
        processor.process_one(
            queue.receive(max_messages=1)[0],
            heartbeat=RecordingHeartbeat(),
            batch_buffer=BatchBuffer(10, client_run_id="run-mine", source_name="BAANKNET", scope={}),
            batch_sink=MagicMock(), handoff=handoff, observed_at=datetime.now(timezone.utc),
            crawl_run_id=None, submit_incomplete_records=True,
        )
    assert queue.not_visible_count() == 1
    assert queue.dead_letters == []
    assert processor._processed_store.outcomes == {}
    handoff.submit_batch.assert_not_called()


def test_inline_heartbeat_escalation_preserves_parked_batch_and_stops_admission(tmp_path):
    queue = MagicMock()
    processor = _processor(queue)
    processor._settings.ingestion_checkpoint_dir = str(tmp_path)
    buffer = BatchBuffer(10, client_run_id="run-mine", source_name="BAANKNET", scope={})
    buffer.add({"recordKey": "BAANKNET:1", "sourceRecordId": "1", "sourceName": "BAANKNET"})
    batch, meta = buffer.flush()[0]
    buffer.park_unconfirmed(meta, batch)
    handoff = MagicMock()
    def lose_ownership(_queue, handler, **_kwargs):
        handler.on_lost([])
        handler.on_stop(StopReason.OWNERSHIP_LOST)
        return StopReason.OWNERSHIP_LOST

    with patch("scrapers.sources.baank_net.listener.drain.run_consumer", side_effect=lose_ownership):
        with pytest.raises(OwnershipUncertainError):
            processor.drain_until_idle(
                batch_buffer=buffer, batch_sink=MagicMock(), handoff=handoff,
                observed_at=datetime.now(timezone.utc), page=None, crawl_run_id="crawl-1",
                submit_incomplete_records=True,
            )
    queue.receive.assert_not_called()
    handoff.submit_batch.assert_not_called()
    assert processor._shutdown.requested
    assert buffer.unconfirmed_handoff == (batch, meta)
    evidence = json.loads(next(tmp_path.rglob("*.json")).read_text())
    assert evidence["buffer"]["unconfirmed_handoff"]["batch"] == batch
    assert processor._processed_store.outcomes == {}


def _held_processor(settings_overrides=None):
    from scrapers.sources.baank_net.listener.held import HeldMessageQueue

    inner = InMemoryPropertyWorkQueue()
    held = HeldMessageQueue(inner)
    processor = PropertyWorkQueueProcessor(
        settings=make_settings(sqs_max_backoff_seconds=300, **(settings_overrides or {})),
        queue=held,
        processed_store=RunOutcomeStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id="run-mine",
        process_listing=lambda raw, pid, page: None,
        on_run_failure=MagicMock(),
    )
    return processor, held


def _held_message(handle, settled):
    from scrapers.workqueue.message import Message

    body = '{"schemaVersion":1,"kind":"property","clientRunId":"run-mine","propertyDetailId":"%s","discoveredOnPage":1,"listing":{"propertyId":"%s"}}' % (handle, handle)
    return Message(message_id=handle, body=body, receive_count=1, sent_at=None, is_last_attempt=False,
                   receipt_handle=handle, _settle=lambda m, o: settled.append((m.receipt_handle, o)))


def _process(processor, received):
    processor.process_one(
        received,
        heartbeat=RecordingHeartbeat(),
        batch_buffer=BatchBuffer(10, client_run_id="run-mine", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
    )


def test_tripped_breaker_pauses_receiving_instead_of_flooding_the_dlq():
    from scrapers.workqueue.message import Retry

    processor, held = _held_processor()
    processor.state.circuit_breaker_tripped = True
    settled: list = []
    for handle in ("a", "b"):
        _process(processor, held.hold(_held_message(handle, settled)))

    assert settled == [
        ("a", Retry(delay_seconds=300, pause_seconds=300)),
        ("b", Retry(delay_seconds=300, pause_seconds=300)),
    ]


def test_run_abort_is_reported_once_and_pauses():
    from scrapers.base.exceptions import ScrapeError
    from scrapers.workqueue.message import Retry
    from services.auctra_api.errors import ApiEnvelopeError

    processor, held = _held_processor()
    unauthorized = ApiEnvelopeError("denied", code="UNAUTHORIZED", status_code=401, retryable=False)
    processor._process_listing = MagicMock(side_effect=unauthorized)
    settled: list = []

    with pytest.raises(ScrapeError):
        _process(processor, held.hold(_held_message("a", settled)))
    _process(processor, held.hold(_held_message("b", settled)))

    assert processor._on_run_failure.call_count == 1
    assert settled == [
        ("a", Retry(delay_seconds=300, pause_seconds=300)),
        ("b", Retry(delay_seconds=300, pause_seconds=300)),
    ]


def test_inconsistent_acknowledgement_settles_records_as_failed():
    from scrapers.sources.baank_net.listener import message_handler

    store = RunOutcomeStore()
    processor = _processor(InMemoryPropertyWorkQueue(), store=store)
    resolved: list[tuple[str, LeaseResolution]] = []
    for key, handle, pid in (("k1", "h1", "p1"), ("k2", "h2", "p2")):
        lease = MessageLease(handle, on_resolve=lambda h, r: resolved.append((h, r)))
        processor._state.pending_leases[key] = PendingLease(lease=lease, property_detail_id=pid)
        processor._state.in_flight_ids.add(pid)
    bad_ack = BatchAcceptResult(
        crawl_run_id="run-1", batch_id="run-1:0001", sequence=1, status="ACCEPTED",
        record_count=3, valid_count=2, invalid_count=0,
        results=[RecordResult(record_key="k1", status="VALID"), RecordResult(record_key="k2", status="VALID")],
        created=True,
    )
    buffer = BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={})
    buffer.add({"recordKey": "k1", "sourceRecordId": "1", "sourceName": "BAANKNET"})
    buffer.add({"recordKey": "k2", "sourceRecordId": "2", "sourceName": "BAANKNET"})
    handoff = MagicMock()
    handoff.submit_batch.return_value = bad_ack

    message_handler.submit_pending(
        processor, buffer.flush(), batch_buffer=buffer, batch_sink=MagicMock(),
        handoff=handoff, page=None, crawl_run_id="run-1",
    )

    assert store.get_outcome("p1") == "failed" and store.get_outcome("p2") == "failed"
    assert resolved == [("h1", LeaseResolution.COMPLETE), ("h2", LeaseResolution.COMPLETE)]
    assert processor._state.pending_leases == {}
    handoff.confirm_local_commit.assert_called_once()


def test_one_shot_drain_receives_up_to_the_configured_batch():
    processor = _processor(InMemoryPropertyWorkQueue())
    processor._settings = make_settings(sqs_max_messages_per_receive=4, sqs_empty_receive_streak=1)
    with patch("scrapers.sources.baank_net.listener.drain.run_consumer") as consumer:
        processor.drain_until_idle(
            batch_buffer=BatchBuffer(10, client_run_id="run-mine", source_name="BAANKNET", scope={}),
            batch_sink=MagicMock(), handoff=MagicMock(), observed_at=datetime.now(timezone.utc),
            page=None, crawl_run_id=None, submit_incomplete_records=True,
        )
    assert consumer.call_args.kwargs["settings"].max_messages == 4
