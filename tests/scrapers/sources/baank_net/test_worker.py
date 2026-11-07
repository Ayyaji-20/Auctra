"""Tests for the BaankNet SQS worker dispatch path."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer
from ingestion.v1.constants import CONTRACT_VERSION
from ingestion.v1.inventory import build_run_complete_request
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sources.baank_net.checkpoint_policy import (
    list_awaiting_worker_checkpoints,
    plan_run_resume,
)
from scrapers.sources.baank_net.listener.worker import (
    _dispatch_batch,
    _is_retryable_session_start_error,
    _run_worker_loop,
)
from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor, WorkQueueDrainState
from scrapers.sources.baank_net.listener.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.sources.baank_net.listener.shutdown import ShutdownSignal
from scrapers.sources.baank_net.listener.stores import RunOutcomeStore
from scrapers.sources.baank_net.work_queue.heartbeat import VisibilityHeartbeat, WorkerControl
from tests.support.in_memory_queue import InMemoryPropertyWorkQueue
from scrapers.sources.baank_net.work_queue.lease import OwnershipUncertainError, ReceiptOwnershipTracker
from scrapers.sources.baank_net.messages import PropertyWorkItem, ReceivedWorkItem
from services.auctra_api.errors import ApiContractError, ApiEnvelopeError, ApiTransportError


def _dispatch_settings() -> MagicMock:
    return MagicMock(
        sqs_base_backoff_seconds=30,
        sqs_max_backoff_seconds=300,
    )


def test_cancelled_message_deletes_one_receipt_without_opening_session():
    queue = MagicMock()
    registry = MagicMock()
    heartbeat = MagicMock()
    checkpoint_store = MagicMock()
    checkpoint_store.load.return_value.status = "cancelled"
    received = ReceivedWorkItem(
        item=PropertyWorkItem(client_run_id="run-1", property_detail_id="a", discovered_on_page=1),
        receipt_handle="full-receipt-handle", receive_count=1, raw_body="{}",
    )

    _dispatch_batch(
        [received], registry=registry, queue=queue, heartbeat=heartbeat,
        logger=MagicMock(), poison_metrics=RunMetrics(), settings=_dispatch_settings(),
        checkpoint_store=checkpoint_store,
    )

    queue.delete.assert_called_once_with(["full-receipt-handle"])
    registry.session_for.assert_not_called()


def _session_with_complete_inventory(**kwargs) -> WorkerRunSession:
    processor = MagicMock()
    processor._processed_store.outcomes = {}
    processor.state = WorkQueueDrainState()
    buffer = BatchBuffer(
        batch_size=10,
        client_run_id="run-1",
        source_name="BAANKNET",
        scope={"pageSize": 25, "startPage": 1},
    )
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=buffer,
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        metrics=RunMetrics(),
        **kwargs,
    )
    session.enumeration_finished = True
    session.discovered_count = 2
    session.inventory_is_complete = True
    return session


def _wire_complete_payload(session: WorkerRunSession) -> dict:
    inventory = session._resolve_inventory()
    assert inventory is not None
    summary = session._build_run_summary(inventory)
    return build_run_complete_request(
        ended_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        summary=summary,
        inventory=inventory,
    )


def test_dispatch_batch_dead_letters_poison_messages():
    queue = InMemoryPropertyWorkQueue()
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    registry = MagicMock()
    poison = ReceivedWorkItem(
        item=None,
        receipt_handle="poison-1",
        receive_count=1,
        raw_body="{not-json",
    )

    _dispatch_batch(
        [poison],
        queue=queue,
        registry=registry,
        heartbeat=heartbeat,
        logger=MagicMock(),
        poison_metrics=RunMetrics(),
        settings=_dispatch_settings(),
    )

    registry.session_for.assert_not_called()
    assert len(queue.dead_letters) == 1
    assert queue.dead_letters[0]["reason"] == "POISON_MESSAGE"


def test_dispatch_batch_dead_letters_messages_without_checkpoint():
    queue = InMemoryPropertyWorkQueue()
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    registry = MagicMock()
    registry.session_for.side_effect = ScrapeError(
        "Cannot attach worker: no checkpoint for clientRunId='run-old'"
    )

    orphan = ReceivedWorkItem(
        item=PropertyWorkItem(
            client_run_id="run-old",
            property_detail_id="1001",
            discovered_on_page=1,
            listing={"propertyDetailId": 1001},
        ),
        receipt_handle="orphan-1",
        receive_count=1,
        raw_body="{}",
    )

    _dispatch_batch(
        [orphan],
        queue=queue,
        registry=registry,
        heartbeat=heartbeat,
        logger=MagicMock(),
        poison_metrics=RunMetrics(),
        settings=_dispatch_settings(),
    )

    assert len(queue.dead_letters) == 1
    assert queue.dead_letters[0]["reason"] == "NO_CHECKPOINT"


def test_dispatch_batch_retries_temporary_session_start_then_processes():

    queue = InMemoryPropertyWorkQueue()
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    registry = MagicMock()
    session = MagicMock()

    api_error = ApiTransportError("service unavailable", status_code=503)
    first = ScrapeError("Cannot open ingestion batch sink: service unavailable")
    first.__cause__ = api_error
    registry.session_for.side_effect = [first, session]

    item = PropertyWorkItem(
        client_run_id="run-1",
        property_detail_id="1001",
        discovered_on_page=1,
        listing={"propertyDetailId": 1001},
    )
    queue.enqueue_many([item])
    received = queue.receive(max_messages=1)
    assert len(received) == 1
    work = received[0]
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 1

    _dispatch_batch(
        [work],
        queue=queue,
        registry=registry,
        heartbeat=heartbeat,
        logger=MagicMock(),
        poison_metrics=RunMetrics(),
        settings=_dispatch_settings(),
    )
    assert queue.dead_letters == []
    session.process_received.assert_not_called()
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 1

    # Advance past the 30s release delay so the same message is redelivered.
    for message in queue._messages:
        if message.receipt_handle == work.receipt_handle:
            message.visible_at = time.monotonic() - 1
            break

    redelivered = queue.receive(max_messages=1)
    assert len(redelivered) == 1
    assert redelivered[0].receipt_handle == work.receipt_handle
    assert redelivered[0].receive_count == 2

    _dispatch_batch(
        redelivered,
        queue=queue,
        registry=registry,
        heartbeat=heartbeat,
        logger=MagicMock(),
        poison_metrics=RunMetrics(),
        settings=_dispatch_settings(),
    )
    assert queue.dead_letters == []
    session.process_received.assert_called_once_with(
        redelivered[0],
        heartbeat=heartbeat,
    )


def _sink_open_error(cause: BaseException) -> ScrapeError:
    wrapped = ScrapeError(f"Cannot open ingestion batch sink: {cause}")
    wrapped.__cause__ = cause
    return wrapped


def test_dispatch_batch_does_not_retry_auth_session_start_failures():

    queue = InMemoryPropertyWorkQueue()
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    registry = MagicMock()
    registry.session_for.side_effect = _sink_open_error(
        ApiEnvelopeError(
            "unauthorized",
            code="UNAUTHORIZED",
            retryable=False,
            status_code=401,
        )
    )
    item = PropertyWorkItem(
        client_run_id="run-1",
        property_detail_id="1001",
        discovered_on_page=1,
        listing={"propertyDetailId": 1001},
    )
    queue.enqueue_many([item])
    work = queue.receive(max_messages=1)[0]

    _dispatch_batch(
        [work],
        queue=queue,
        registry=registry,
        heartbeat=heartbeat,
        logger=MagicMock(),
        poison_metrics=RunMetrics(),
        settings=_dispatch_settings(),
    )

    assert len(queue.dead_letters) == 1
    assert queue.dead_letters[0]["reason"] == "SESSION_START_PERMANENT"
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 0


def test_dispatch_batch_does_not_retry_contract_or_config_session_start_failures():

    cases = [
        ApiContractError("schema mismatch"),
        ValueError("BAANK_NET_SCRAPER_CREDENTIAL is required"),
        ApiEnvelopeError(
            "forbidden",
            code="FORBIDDEN",
            retryable=False,
            status_code=403,
        ),
    ]
    for cause in cases:
        queue = InMemoryPropertyWorkQueue()
        heartbeat = VisibilityHeartbeat(
            queue, interval_seconds=30, visibility_seconds=120
        )
        registry = MagicMock()
        registry.session_for.side_effect = _sink_open_error(cause)
        item = PropertyWorkItem(
            client_run_id="run-1",
            property_detail_id="1001",
            discovered_on_page=1,
            listing={"propertyDetailId": 1001},
        )
        queue.enqueue_many([item])
        work = queue.receive(max_messages=1)[0]

        _dispatch_batch(
            [work],
            queue=queue,
            registry=registry,
            heartbeat=heartbeat,
            logger=MagicMock(),
            poison_metrics=RunMetrics(),
            settings=_dispatch_settings(),
        )

        assert len(queue.dead_letters) == 1, cause
        assert queue.dead_letters[0]["reason"] == "SESSION_START_PERMANENT", cause
        assert queue._messages == []


def test_session_start_error_classifier_distinguishes_permanent_typed_causes():
    assert (
        _is_retryable_session_start_error(
            _sink_open_error(ApiTransportError("down", status_code=503))
        )
        is True
    )
    assert (
        _is_retryable_session_start_error(
            _sink_open_error(
                ApiEnvelopeError(
                    "unauthorized",
                    code="UNAUTHORIZED",
                    retryable=False,
                    status_code=401,
                )
            )
        )
        is False
    )
    assert (
        _is_retryable_session_start_error(
            _sink_open_error(ApiContractError("bad schema"))
        )
        is False
    )
    assert (
        _is_retryable_session_start_error(
            _sink_open_error(ValueError("BAANK_NET_SCRAPER_CREDENTIAL is required"))
        )
        is False
    )


def test_session_notes_enumeration_complete_before_ack():
    processor = MagicMock()
    processor._processed_store.outcomes = {}
    batch_buffer = MagicMock()
    batch_buffer.unconfirmed_handoff = None
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=batch_buffer,
        handoff=MagicMock(),
        processor=processor,
        observed_at=MagicMock(),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
    )

    item = PropertyWorkItem.enumeration_complete(
        client_run_id="run-1",
        discovered_count=4,
        is_complete=True,
    )
    received = ReceivedWorkItem(
        item=item,
        receipt_handle="h1",
        receive_count=1,
        raw_body="{}",
    )
    heartbeat = MagicMock()
    session.process_received(received, heartbeat=heartbeat)

    assert session.enumeration_finished is True
    assert session.discovered_count == 4
    assert session.inventory_is_complete is True
    processor.process_one.assert_called_once()
    assert processor.process_one.call_args.kwargs["page"] is None


def test_session_hydrates_enumeration_from_checkpoint(tmp_path):

    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.save(
        CrawlCheckpoint.new_run(
            client_run_id="run-1",
            source_name="BAANKNET",
            crawl_scope={"pageSize": 2, "startPage": 1},
            start_page=1,
            contract_version=CONTRACT_VERSION,
        )
        .after_page_enumerated(completed_page=2, discovered_count=4)
        .mark_enumeration_complete(discovered_count=4, is_complete=True)
    )
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=MagicMock(),
        handoff=MagicMock(),
        processor=MagicMock(),
        observed_at=MagicMock(),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=store,
    )

    assert session._enumeration_is_finished() is True
    inventory = session._resolve_inventory()
    assert inventory is not None
    assert inventory.discovered_count == 4
    assert inventory.is_complete is True


def test_complete_payload_is_false_after_dead_letter():
    session = _session_with_complete_inventory()
    session.metrics.queue_dead_lettered_count = 1

    inventory = session._resolve_inventory()
    assert inventory is not None
    assert inventory.is_complete is True

    payload = _wire_complete_payload(session)
    assert payload["isComplete"] is False
    assert payload["discoveredCount"] == 2


def test_complete_payload_is_false_after_processing_breaker():
    session = _session_with_complete_inventory()
    session.processor.state.circuit_breaker_tripped = True

    payload = _wire_complete_payload(session)
    assert payload["isComplete"] is False


def test_complete_payload_is_false_after_mapping_breaker():
    session = _session_with_complete_inventory()
    session.processor.state.mapping_breaker_tripped = True

    payload = _wire_complete_payload(session)
    assert payload["isComplete"] is False


def test_complete_payload_is_false_after_drain_timeout():
    session = _session_with_complete_inventory()
    session.processor.state.final_drain_timed_out = True

    payload = _wire_complete_payload(session)
    assert payload["isComplete"] is False


def test_send_run_complete_posts_queue_aware_is_complete_false():

    sink = MagicMock(spec=HttpBatchSink)
    session = _session_with_complete_inventory()
    session.batch_sink = sink
    session.metrics.queue_dead_lettered_count = 1
    inventory = session._resolve_inventory()
    assert inventory is not None
    summary = session._build_run_summary(inventory)

    accepted_request = {
        "lastSequence": summary.last_sequence,
        "submittedRecordCount": summary.submitted_record_count,
        "discoveredCount": summary.discovered_count,
        "locallyRejectedCount": summary.locally_rejected_count,
        "isComplete": False,
    }
    with patch(
        "scrapers.sources.baank_net.listener.session.report_run_complete_with_retry",
        return_value=accepted_request,
    ) as report:
        assert session._send_run_complete(summary, inventory) == accepted_request

    request = report.call_args.args[1]
    assert request["isComplete"] is False
    assert request["discoveredCount"] == 2
    assert request["submittedRecordCount"] == summary.submitted_record_count


def test_complete_payload_true_when_queue_clean_and_inventory_complete():
    session = _session_with_complete_inventory()
    payload = _wire_complete_payload(session)
    assert payload["isComplete"] is True
    assert payload["discoveredCount"] == 2


def test_empty_queue_restart_closes_enumerated_run_after_final_ack(tmp_path):
    # Empty queue + enumerated checkpoint → worker closes run on idle.

    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    scope = {"pageSize": 2, "startPage": 1}
    store.save(
        CrawlCheckpoint.new_run(
            client_run_id="run-1",
            source_name="BAANKNET",
            crawl_scope=scope,
            start_page=1,
            contract_version=CONTRACT_VERSION,
        )
        .after_page_enumerated(completed_page=2, discovered_count=4)
        .with_enqueued_ids(["1001", "1002", "1003", "1004"]).with_outcomes({identity: "accepted" for identity in ["1001", "1002", "1003", "1004"]}).mark_enumeration_complete(discovered_count=4, is_complete=True)
    )

    plan = plan_run_resume(
        tmp_path / "checkpoints", crawl_scope=scope, max_age_hours=24
    )
    assert plan.awaits_worker is True

    sink = MagicMock(spec=HttpBatchSink)
    sink.crawl_run_id = "crawl-1"
    sink.ingestion_service.get_run.return_value = MagicMock(
        last_accepted_sequence=4,
        received_count=4,
    )
    processor = MagicMock()
    processor._processed_store.outcomes = {}
    processor.state = WorkQueueDrainState()
    processor._logger = MagicMock()
    buffer = BatchBuffer(
        batch_size=10,
        client_run_id="run-1",
        source_name="BAANKNET",
        scope=scope,
    )
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=sink,
        batch_buffer=buffer,
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=store,
        metrics=RunMetrics(),
    )
    registry = WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )
    assert registry.all_sessions() == []

    def recoverable_client_run_ids():
        return [
            checkpoint.client_run_id
            for checkpoint in list_awaiting_worker_checkpoints(
                tmp_path / "checkpoints",
                crawl_scope=scope,
                max_age_hours=24,
            )
        ]

    registry.on_idle(
        queue_pending=0,
        queue_in_flight=0,
        recoverable_client_run_ids=recoverable_client_run_ids,
    )

    sink.complete_run.assert_called_once()
    request = sink.complete_run.call_args.args[0]
    assert request["isComplete"] is True
    assert request["discoveredCount"] == 4
    assert request["submittedRecordCount"] == 4

    finalized = store.load("run-1")
    assert finalized is not None
    assert finalized.status == "completed"
    assert session.run_complete_reported is True
    assert registry.all_sessions() == []

    plan_after = plan_run_resume(
        tmp_path / "checkpoints",
        crawl_scope=scope,
        max_age_hours=24,
    )
    assert plan_after.awaits_worker is False
    assert plan_after.starts_new_run is True


def test_restart_after_dlq_reports_partial_complete_payload(tmp_path):


    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    scope = {"pageSize": 2, "startPage": 1}
    store.save(
        CrawlCheckpoint.new_run(
            client_run_id="run-1",
            source_name="BAANKNET",
            crawl_scope=scope,
            start_page=1,
            contract_version=CONTRACT_VERSION,
        )
        .after_page_enumerated(completed_page=1, discovered_count=2)
        .with_enqueued_ids(["1000", "1001"]).with_outcomes({"1000": "accepted", "1001": "failed"}).mark_enumeration_complete(discovered_count=2, is_complete=True)
        .with_last_accepted_batch_sequence(1)
    )

    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="1001",
                discovered_on_page=1,
                listing=None,
            )
        ]
    )
    received = queue.receive(max_messages=1)[0]
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=30,
        visibility_seconds=120,
    )
    processor = PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=RunOutcomeStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id="run-1",
        process_listing=lambda *_args, **_kwargs: None,
        on_dead_lettered=lambda: store.update(
            "run-1",
            lambda current: current.with_dead_lettered_count(
                current.dead_lettered_count + 1
            ),
        ),
    )
    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(
            batch_size=10,
            client_run_id="run-1",
            source_name="BAANKNET",
            scope=scope,
        ),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    persisted = store.load("run-1")
    assert persisted is not None
    assert persisted.dead_lettered_count == 1
    assert queue.dead_letters[0]["reason"] == "LISTING_PAYLOAD_MISSING"

    sink = MagicMock(spec=HttpBatchSink)
    sink.crawl_run_id = "crawl-1"
    sink.ingestion_service.get_run.return_value = MagicMock(
        last_accepted_sequence=1,
        received_count=1,
    )

    def complete_run(request, *, idempotency_key):
        if request.get("isComplete") is True:
            accounted = int(request["submittedRecordCount"]) + int(
                request.get("locallyRejectedCount") or 0
            )
            if int(request["discoveredCount"]) != accounted:
                raise ApiEnvelopeError(
                    "Complete inventory counts must reconcile",
                    code="RUN_COVERAGE_MISMATCH",
                    retryable=False,
                    status_code=409,
                )
        return None

    sink.complete_run.side_effect = complete_run

    processor = MagicMock()
    processor._processed_store.outcomes = {}
    processor.state = WorkQueueDrainState()
    processor._logger = MagicMock()
    buffer = BatchBuffer(
        batch_size=10,
        client_run_id="run-1",
        source_name="BAANKNET",
        scope=scope,
        starting_sequence=2,
    )
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=sink,
        batch_buffer=buffer,
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=store,
        metrics=RunMetrics(),
    )
    registry = WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    def recoverable_client_run_ids():
        return [
            checkpoint.client_run_id
            for checkpoint in list_awaiting_worker_checkpoints(
                tmp_path / "checkpoints",
                crawl_scope=scope,
                max_age_hours=24,
            )
        ]

    registry.on_idle(
        queue_pending=0,
        queue_in_flight=0,
        recoverable_client_run_ids=recoverable_client_run_ids,
    )

    sink.complete_run.assert_called_once()
    request = sink.complete_run.call_args.args[0]
    assert request["discoveredCount"] == 2
    assert request["submittedRecordCount"] == 1
    assert request["locallyRejectedCount"] == 0
    assert request["isComplete"] is False
    assert session.metrics.queue_dead_lettered_count == 1

    finalized = store.load("run-1")
    assert finalized is not None
    assert finalized.status == "completed"
    assert finalized.dead_lettered_count == 1
    assert session.run_complete_reported is True

    plan_after = plan_run_resume(
        tmp_path / "checkpoints",
        crawl_scope=scope,
        max_age_hours=24,
    )
    assert plan_after.awaits_worker is False
    assert plan_after.starts_new_run is True


@pytest.mark.parametrize(
    ("discovered_count", "received_count", "expected_complete"),
    [(1, 2, False), (3, 3, True)],
)
def test_cold_recovery_persists_accepted_completion_totals(
    tmp_path,
    discovered_count,
    received_count,
    expected_complete,
):

    checkpoint_dir = tmp_path / "checkpoints"
    store = LocalFileCheckpointStore(checkpoint_dir)
    scope = {"pageSize": 2, "startPage": 1}
    store.create(
        CrawlCheckpoint.new_run(
            client_run_id="run-1",
            source_name="BAANKNET",
            crawl_scope=scope,
            start_page=1,
            contract_version=CONTRACT_VERSION,
            run_started_at="2026-09-27T12:00:00+00:00",
        ).with_enqueued_ids([str(i) for i in range(received_count)]).with_outcomes({str(i): "accepted" for i in range(received_count)}).mark_enumeration_complete(
            discovered_count=discovered_count,
            is_complete=True,
        )
    )

    sink = MagicMock(spec=HttpBatchSink)
    sink.crawl_run_id = "crawl-1"
    sink.ingestion_service.get_run.return_value = MagicMock(
        last_accepted_sequence=received_count,
        received_count=received_count,
    )
    processor = MagicMock()
    processor._processed_store.outcomes = {}
    processor.state = WorkQueueDrainState()
    processor._logger = MagicMock()
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=sink,
        batch_buffer=BatchBuffer(
            batch_size=10,
            client_run_id="run-1",
            source_name="BAANKNET",
            scope=scope,
        ),
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=LocalFileCheckpointStore(checkpoint_dir),
        metrics=RunMetrics(),
        run_complete_max_attempts=1,
    )
    registry = WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    registry.on_idle(
        queue_pending=0,
        queue_in_flight=0,
        recoverable_client_run_ids=lambda: ["run-1"],
    )

    sink.complete_run.assert_called_once()
    accepted_request = sink.complete_run.call_args.args[0]
    written_summary = sink.write_run_summary.call_args.args[0]
    persisted = LocalFileCheckpointStore(checkpoint_dir).load("run-1")
    assert persisted is not None
    assert accepted_request["discoveredCount"] == discovered_count
    assert accepted_request["submittedRecordCount"] == received_count
    assert accepted_request["isComplete"] is expected_complete
    assert written_summary.discovered_count == accepted_request["discoveredCount"]
    assert (
        written_summary.submitted_record_count
        == accepted_request["submittedRecordCount"]
    )
    assert written_summary.last_sequence == accepted_request["lastSequence"]
    assert written_summary.is_complete is accepted_request["isComplete"]
    assert persisted.status == "completed"
    assert persisted.discovered_count == accepted_request["discoveredCount"]
    assert persisted.submitted_record_count == accepted_request["submittedRecordCount"]
    assert persisted.locally_rejected_count == accepted_request["locallyRejectedCount"]
    assert persisted.last_accepted_batch_sequence == accepted_request["lastSequence"]
    assert persisted.is_complete is accepted_request["isComplete"]


def test_restart_completion_failure_keeps_checkpoint_active_until_retry(tmp_path):

    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    scope = {"pageSize": 2, "startPage": 1}
    store.save(
        CrawlCheckpoint.new_run(
            client_run_id="run-1",
            source_name="BAANKNET",
            crawl_scope=scope,
            start_page=1,
            contract_version=CONTRACT_VERSION,
        )
        .after_page_enumerated(completed_page=1, discovered_count=2)
        .with_enqueued_ids(["1000", "1001"]).with_outcomes({"1000": "accepted", "1001": "failed"}).mark_enumeration_complete(discovered_count=2, is_complete=True)
        .with_last_accepted_batch_sequence(1)
        .with_dead_lettered_count(1)
    )

    sink = MagicMock(spec=HttpBatchSink)
    sink.crawl_run_id = "crawl-1"
    sink.ingestion_service.get_run.return_value = MagicMock(
        last_accepted_sequence=1,
        received_count=1,
    )
    sink.complete_run.side_effect = ApiTransportError(
        "service unavailable",
        status_code=503,
    )

    processor = MagicMock()
    processor._processed_store.outcomes = {}
    processor.state = WorkQueueDrainState()
    processor._logger = MagicMock()
    buffer = BatchBuffer(
        batch_size=10,
        client_run_id="run-1",
        source_name="BAANKNET",
        scope=scope,
        starting_sequence=2,
    )
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=sink,
        batch_buffer=buffer,
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime(2026, 8, 15, 9, 30, tzinfo=timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=store,
        metrics=RunMetrics(),
        run_complete_max_attempts=1,
    )
    registry = WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )

    def recoverable_client_run_ids():
        return ["run-1"]

    registry.on_idle(
        queue_pending=0,
        queue_in_flight=0,
        recoverable_client_run_ids=recoverable_client_run_ids,
    )

    assert sink.complete_run.call_count == 1
    assert session.run_complete_reported is False
    assert registry.all_sessions() == [session]
    assert store.load("run-1").status == "active"

    sink.complete_run.side_effect = None
    session.run_complete_retry_at = 0
    registry.on_idle(
        queue_pending=0,
        queue_in_flight=0,
        recoverable_client_run_ids=recoverable_client_run_ids,
    )

    assert sink.complete_run.call_count == 2
    request = sink.complete_run.call_args.args[0]
    assert request["isComplete"] is False
    assert request["submittedRecordCount"] == 1
    assert session.run_complete_reported is True
    assert registry.all_sessions() == []
    assert store.load("run-1").status == "completed"


def test_dispatch_stops_before_admitting_next_item_after_escalation():
    control = WorkerControl()
    tracker = ReceiptOwnershipTracker()
    registry = MagicMock()
    registry.session_for.return_value.process_received.side_effect = lambda *a, **k: control.signal_ownership_uncertain()
    received = [ReceivedWorkItem(item=PropertyWorkItem(client_run_id="run-1", property_detail_id=str(i),
                    discovered_on_page=1), receipt_handle=f"h{i}", receive_count=1, raw_body="{}")
                for i in range(2)]
    queue = MagicMock()
    with pytest.raises(OwnershipUncertainError):
        _dispatch_batch(received, queue=queue, registry=registry, heartbeat=MagicMock(),
                        logger=MagicMock(), poison_metrics=RunMetrics(), settings=_dispatch_settings(),
                        tracker=tracker, control=control)
    registry.session_for.assert_called_once()
    assert tracker.is_uncertain("h0") and tracker.is_uncertain("h1")
    queue.release.assert_not_called()
    queue.delete.assert_not_called()


def test_production_heartbeat_callback_uses_shared_worker_control(tmp_path):
    settings = MagicMock()
    source = MagicMock()
    with patch("scrapers.sources.baank_net.listener.worker.create_property_work_queue"), \
         patch("scrapers.sources.baank_net.listener.worker.BaankNetScraper") as scraper, \
         patch("scrapers.sources.baank_net.listener.worker.ShutdownSignal"), \
         patch("scrapers.sources.baank_net.listener.worker.VisibilityHeartbeat") as heartbeat, \
         patch("scrapers.sources.baank_net.listener.worker.PropertyWorkerLoop") as loop, \
         patch("scrapers.sources.baank_net.listener.worker.DaemonConfig"):
        scraper.return_value.checkpoint_dir = tmp_path
        _run_worker_loop(settings, source, MagicMock())
    control = loop.call_args.kwargs["control"]
    assert not control.ownership_uncertain
    heartbeat.call_args.kwargs["on_sustained_failure"]()
    assert control.ownership_uncertain
    heartbeat.return_value.stop.assert_called_once()
