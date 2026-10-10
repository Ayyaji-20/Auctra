from __future__ import annotations

import logging
from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import RunMetrics
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.in_memory import InMemoryPropertyWorkQueue
from scrapers.workqueue.models import PropertyWorkItem
from scrapers.workers.processor import (
    PropertyWorkQueueProcessor,
    assert_no_foreign_run_messages,
)
from scrapers.workers.stores import ProcessedMarkerStore


def _processor(
    queue: InMemoryPropertyWorkQueue,
    *,
    client_run_id: str = "run-mine",
) -> PropertyWorkQueueProcessor:
    return PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=ProcessedMarkerStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id=client_run_id,
        process_listing=lambda *_args, **_kwargs: None,
    )


def test_peek_foreign_client_run_ids_on_in_memory_queue():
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
    assert queue.peek_foreign_client_run_ids(active_client_run_id="run-mine") == {
        "run-other"
    }
    assert queue.peek_foreign_client_run_ids(active_client_run_id="run-other") == set()


def test_assert_no_foreign_run_messages_blocks_start():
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
    with pytest.raises(ScrapeError, match="other run"):
        assert_no_foreign_run_messages(queue, "run-mine")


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
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=30,
        visibility_seconds=120,
    )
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
        processed_store=ProcessedMarkerStore(),
        metrics=RunMetrics(),
        logger=logging.getLogger("test.workqueue"),
        client_run_id="run-mine",
        process_listing=lambda raw, pid, page: processed.append(pid) or None,
    )
    processor.state.mapping_breaker_tripped = True
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=30,
        visibility_seconds=120,
    )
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
    assert queue.pending_count() == 1
    assert queue.not_visible_count() == 0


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
        processed_store=ProcessedMarkerStore(),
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
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=30,
        visibility_seconds=120,
    )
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
    from unittest.mock import patch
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
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=30,
        visibility_seconds=120,
    )
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)
    
    with patch("scrapers.workers.message_handler.resolve_listing_identity") as mock_identity:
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
    from unittest.mock import patch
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
    
    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=30,
        visibility_seconds=120,
    )
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)
    
    with patch("scrapers.workers.message_handler.resolve_listing_identity") as mock_identity:
        mock_identity.return_value = MagicMock(record_key="key-1")
        with patch("scrapers.workers.message_handler.serialize_record") as mock_serialize:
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
