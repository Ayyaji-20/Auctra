from __future__ import annotations

import logging
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer
from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor, WorkQueueDrainState
from scrapers.sources.baank_net.listener.session import WorkerRunSession, WorkerSessionRegistry
from scrapers.sources.baank_net.listener.shutdown import ShutdownSignal
from scrapers.sources.baank_net.listener.stores import RunOutcomeStore
from scrapers.sources.baank_net.work_queue.heartbeat import VisibilityHeartbeat
from tests.support.in_memory_queue import InMemoryPropertyWorkQueue
from scrapers.sources.baank_net.work_queue.lease import LeaseResolution
from scrapers.sources.baank_net.messages import PropertyWorkItem

SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 10,
    "startPage": 1,
}


def _cancelled_checkpoint(client_run_id: str) -> CrawlCheckpoint:
    return CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at="2026-10-10T00:00:00+00:00",
    ).request_cancellation(reason="CHECKPOINT_EXPIRED").confirm_backend_cancellation().mark_cancelled()


def test_processor_discards_and_deletes_current_run_cancelled_messages(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "run-mine"
    cp = _cancelled_checkpoint(client_run_id)
    store.create(cp)

    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id=client_run_id,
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
        client_run_id=client_run_id,
        process_listing=lambda raw, pid, page: processed.append(pid) or None,
        checkpoint_store=store,
    )
    processor._state.in_flight_ids.add("1001")

    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    batch_buffer = BatchBuffer(
        10,
        client_run_id=client_run_id,
        source_name="BAANKNET",
        scope={},
    )
    # Pre-add an unsubmitted record to buffer
    batch_buffer.add({"recordKey": "k1", "sourceRecordId": "1", "sourceName": "BAANKNET"})
    assert batch_buffer.pending_count == 1

    received = queue.receive(max_messages=1)[0]
    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=batch_buffer,
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
    )

    # Did NOT process listing
    assert processed == []
    # In-flight lease is resolved
    assert "1001" not in processor._state.in_flight_ids
    # Message deleted from queue, not released or abandoned!
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 0
    # Unsubmitted buffer was cleared
    assert batch_buffer.pending_count == 0


def test_processor_discards_and_deletes_foreign_cancelled_messages(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "run-mine"
    foreign_run_id = "run-cancelled-foreign"
    store.create(_cancelled_checkpoint(foreign_run_id))

    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id=foreign_run_id,
                property_detail_id="9999",
                discovered_on_page=1,
                listing={"propertyDetailId": "9999"},
            )
        ]
    )

    processor = PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=RunOutcomeStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id=client_run_id,
        process_listing=lambda *_args, **_kwargs: None,
        checkpoint_store=store,
    )
    processor._state.in_flight_ids.add("9999")

    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    batch_buffer = BatchBuffer(
        10,
        client_run_id=client_run_id,
        source_name="BAANKNET",
        scope={},
    )

    received = queue.receive(max_messages=1)[0]
    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=batch_buffer,
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
    )

    # Foreign message was deleted from queue (not left pending like active foreign messages)
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 0
    assert "9999" not in processor._state.in_flight_ids


def test_worker_run_session_deletes_cancelled_message_and_clears_buffer(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "session-cancelled-run"
    store.create(_cancelled_checkpoint(client_run_id))

    buffer = BatchBuffer(
        10,
        client_run_id=client_run_id,
        source_name="BAANKNET",
        scope={},
    )
    buffer.add({"recordKey": "k2", "sourceRecordId": "2", "sourceName": "BAANKNET"})
    assert buffer.pending_count == 1

    mock_queue = MagicMock()
    processor = MagicMock()
    processor._queue = mock_queue
    processor._state = WorkQueueDrainState()
    processor._logger = logging.getLogger("test.session")
    mock_heartbeat = MagicMock()

    session = WorkerRunSession(
        client_run_id=client_run_id,
        batch_sink=MagicMock(),
        batch_buffer=buffer,
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime.now(timezone.utc),
        crawl_run_id=None,
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=store,
    )

    assert session.is_cancelled() is True

    item = PropertyWorkItem(
        client_run_id=client_run_id,
        property_detail_id="5555",
        discovered_on_page=1,
    )
    received = MagicMock()
    received.item = item
    received.receipt_handle = "receipt-5555"

    session.process_received(received, heartbeat=mock_heartbeat)

    # Message deleted from queue and deregistered from heartbeat
    mock_queue.delete.assert_called_once_with(["receipt-5555"])
    mock_heartbeat.deregister.assert_called_once_with("receipt-5555")
    # Unsubmitted records discarded
    assert session.batch_buffer.pending_count == 0


def test_session_registry_discards_cancelled_session_on_idle(tmp_path: Path):
    session = MagicMock()
    session.is_cancelled.return_value = True

    registry = WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )
    registry.session_for("run-cancelled")
    assert len(registry.all_sessions()) == 1

    # On idle, cancelled session should be evicted
    registry.on_idle(queue_pending=0, queue_in_flight=0)
    assert len(registry.all_sessions()) == 0
