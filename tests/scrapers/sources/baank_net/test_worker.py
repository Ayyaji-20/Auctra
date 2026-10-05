"""Tests for the BaankNet SQS worker dispatch path."""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from ingestion.v1.batching import BatchBuffer
from ingestion.v1.inventory import build_run_complete_request
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import RunMetrics
from scrapers.sources.baank_net.worker import _dispatch_batch
from scrapers.workers.processor import WorkQueueDrainState
from scrapers.workers.session import WorkerRunSession
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.in_memory import InMemoryPropertyWorkQueue
from scrapers.workqueue.models import ReceivedWorkItem
from services.auctra_api.errors import ApiTransportError


def _dispatch_settings() -> MagicMock:
    return MagicMock(
        sqs_base_backoff_seconds=30,
        sqs_max_backoff_seconds=300,
    )


def _session_with_complete_inventory(**kwargs) -> WorkerRunSession:
    processor = MagicMock()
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
    from scrapers.workqueue.models import PropertyWorkItem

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
    from scrapers.workqueue.models import PropertyWorkItem

    queue = InMemoryPropertyWorkQueue()
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    registry = MagicMock()
    session = MagicMock()

    api_error = ApiTransportError("service unavailable", status_code=503)
    first = ScrapeError("Cannot open ingestion batch sink: service unavailable")
    first.__cause__ = api_error
    registry.session_for.side_effect = [first, session]

    work = ReceivedWorkItem(
        item=PropertyWorkItem(
            client_run_id="run-1",
            property_detail_id="1001",
            discovered_on_page=1,
            listing={"propertyDetailId": 1001},
        ),
        receipt_handle="h-1",
        receive_count=1,
        raw_body="{}",
    )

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
    session.process_received.assert_called_once_with(work, heartbeat=heartbeat)


def test_session_notes_enumeration_complete_before_ack():
    processor = MagicMock()
    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=MagicMock(),
        handoff=MagicMock(),
        processor=processor,
        observed_at=MagicMock(),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
    )
    from scrapers.workqueue.models import PropertyWorkItem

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
    from scrapers.crawl.checkpoint import CrawlCheckpoint
    from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
    from ingestion.v1.constants import CONTRACT_VERSION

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
    from scrapers.sinks.http_batch import HttpBatchSink

    sink = MagicMock(spec=HttpBatchSink)
    session = _session_with_complete_inventory()
    session.batch_sink = sink
    session.metrics.queue_dead_lettered_count = 1
    inventory = session._resolve_inventory()
    assert inventory is not None
    summary = session._build_run_summary(inventory)

    with patch(
        "scrapers.workers.session.report_run_complete_with_retry",
        return_value=True,
    ) as report:
        assert session._send_run_complete(summary, inventory) is True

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
    """After marker ACK + empty SQS, cold worker recovers checkpoint and closes run."""
    from ingestion.v1.constants import CONTRACT_VERSION
    from scrapers.crawl.checkpoint import CrawlCheckpoint
    from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
    from scrapers.sinks.http_batch import HttpBatchSink
    from scrapers.workers.session import WorkerSessionRegistry
    from scrapers.workers.shutdown import ShutdownSignal
    from scrapers.sources.baank_net.checkpoint_policy import (
        list_awaiting_worker_checkpoints,
        plan_run_resume,
    )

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
        .mark_enumeration_complete(discovered_count=4, is_complete=True)
    )

    # Daemon still waits on this checkpoint; worker must close it.
    plan = plan_run_resume(tmp_path / "checkpoints", crawl_scope=scope, max_age_hours=24)
    assert plan.awaits_worker is True

    sink = MagicMock(spec=HttpBatchSink)
    processor = MagicMock()
    processor.state = WorkQueueDrainState()
    processor._logger = MagicMock()
    buffer = BatchBuffer(
        batch_size=10,
        client_run_id="run-1",
        source_name="BAANKNET",
        scope=scope,
    )
    # Cold restart: session has no in-memory enumeration flag; hydrate from checkpoint.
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

    with patch(
        "scrapers.workers.session.report_run_complete_with_retry",
        return_value=True,
    ) as report:
        registry.on_idle(
            queue_pending=0,
            queue_in_flight=0,
            recoverable_client_run_ids=recoverable_client_run_ids,
        )

    report.assert_called_once()
    assert report.call_args.kwargs["idempotency_key"] == "run-1:complete"
    request = report.call_args.args[1]
    assert request["isComplete"] is True
    assert request["discoveredCount"] == 4

    finalized = store.load("run-1")
    assert finalized is not None
    assert finalized.status == "completed"
    assert session.run_complete_reported is True
    assert registry.all_sessions() == []

    # After API acceptance, daemon no longer treats the run as awaiting worker.
    plan_after = plan_run_resume(
        tmp_path / "checkpoints",
        crawl_scope=scope,
        max_age_hours=24,
    )
    assert plan_after.awaits_worker is False
    assert plan_after.starts_new_run is True
