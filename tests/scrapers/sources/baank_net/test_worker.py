"""Tests for the BaankNet SQS worker dispatch path."""

from __future__ import annotations

from unittest.mock import MagicMock

from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_metrics import RunMetrics
from scrapers.sources.baank_net.worker import _dispatch_batch
from scrapers.workers.session import WorkerRunSession
from scrapers.workqueue.heartbeat import VisibilityHeartbeat
from scrapers.workqueue.in_memory import InMemoryPropertyWorkQueue
from scrapers.workqueue.models import ReceivedWorkItem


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
    )

    assert len(queue.dead_letters) == 1
    assert queue.dead_letters[0]["reason"] == "NO_CHECKPOINT"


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
