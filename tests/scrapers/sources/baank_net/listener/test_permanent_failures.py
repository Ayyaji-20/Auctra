from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sources.baank_net.listener.processor import PropertyWorkQueueProcessor
from scrapers.sources.baank_net.listener.session import WorkerRunSession
from scrapers.sources.baank_net.listener.stores import RunOutcomeStore
from scrapers.sources.baank_net.work_queue.heartbeat import VisibilityHeartbeat
from tests.support.in_memory_queue import InMemoryPropertyWorkQueue
from scrapers.sources.baank_net.messages import PropertyWorkItem, ReceivedWorkItem


def _make_processor(
    queue: InMemoryPropertyWorkQueue,
    store: RunOutcomeStore,
    *,
    client_run_id: str = "run-1",
    process_listing=None,
    expected_ids=None,
) -> PropertyWorkQueueProcessor:
    return PropertyWorkQueueProcessor(
        settings=Settings(_env_file=None),
        queue=queue,
        processed_store=store,
        metrics=RunMetrics(),
        logger=logging.getLogger("test.permanent_failure"),
        client_run_id=client_run_id,
        process_listing=process_listing or (lambda *_args, **_kwargs: None),
        expected_enqueued_ids=expected_ids,
    )


def test_permanent_failure_persists_outcome_and_deletes_source_message(tmp_path: Path):
    """Confirm DLQ send -> persist failed outcome -> delete original message."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="prop-fail-1",
                discovered_on_page=1,
                listing={"propertyDetailId": "prop-fail-1"},
            )
        ]
    )

    processor = _make_processor(
        queue,
        store,
        process_listing=lambda *_args: None,  # unmappable -> permanent failure
    )
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    # 1. DLQ publication confirmed
    assert len(queue.dead_letters) == 1
    assert queue.dead_letters[0]["originalMessage"]["propertyDetailId"] == "prop-fail-1"

    # 2. Failed outcome persisted in store
    assert store.get_outcome("prop-fail-1") == "failed"
    assert store.failed_count == 1

    # Reload from disk to verify durability
    restored_store = RunOutcomeStore(store_file)
    assert restored_store.get_outcome("prop-fail-1") == "failed"

    # 3. Source message deleted from SQS
    assert queue.pending_count() == 0
    assert queue.not_visible_count() == 0

    # 4. Ownership removed
    assert "prop-fail-1" not in processor.state.in_flight_ids
    assert received.receipt_handle not in heartbeat._handles


def test_failed_dlq_send_keeps_receipt_protected_and_no_outcome(tmp_path: Path):
    """If DLQ send fails, outcome is not written and message is released with backoff."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="prop-dlq-err",
                discovered_on_page=1,
                listing={"propertyDetailId": "prop-dlq-err"},
            )
        ]
    )

    # Force publish_dead_letter to raise
    def failing_publish(*_args, **_kwargs):
        raise RuntimeError("DLQ connection error")

    queue.publish_dead_letter = failing_publish

    processor = _make_processor(queue, store, process_listing=lambda *_args: None)
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    with pytest.raises(RuntimeError, match="DLQ connection error"):
        processor.process_one(
            received,
            heartbeat=heartbeat,
            batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
            batch_sink=MagicMock(),
            handoff=MagicMock(),
            observed_at=datetime.now(timezone.utc),
            crawl_run_id="crawl-1",
            submit_incomplete_records=True,
        )

    # Outcome must NOT be persisted
    assert store.get_outcome("prop-dlq-err") is None
    # Heartbeat must be deregistered
    assert received.receipt_handle not in heartbeat._handles
    # Original message must NOT be deleted from queue
    assert len(queue._messages) == 1
    assert queue._messages[0].receipt_handle == received.receipt_handle


def test_mark_failed_flush_does_not_make_is_processed_true(tmp_path: Path):
    """mark() followed by a failed flush() leaves is_processed() as False."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)

    store.mark("prop-test-1", "failed")
    # Not yet flushed -> not processed
    assert not store.is_processed("prop-test-1")
    assert store.get_outcome("prop-test-1") is None

    # Simulate write failure by mocking atomic_write_json
    bad_store = RunOutcomeStore(store_file)
    bad_store.mark("prop-test-2", "failed")
    with patch("scrapers.sources.baank_net.listener.stores.atomic_write_json", side_effect=OSError("write error")):
        with pytest.raises(OSError, match="write error"):
            bad_store.flush()

    # Even after flush attempt failed, is_processed remains False
    assert not bad_store.is_processed("prop-test-2")
    assert bad_store.get_outcome("prop-test-2") is None


def test_outcome_write_fails_then_retry_and_restart_remains_durable(tmp_path: Path):
    """If outcome write fails, retry through process_one succeeds and restarted store confirms durability."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="prop-retry-1",
                discovered_on_page=1,
                listing={"propertyDetailId": "prop-retry-1"},
            )
        ]
    )

    processor = _make_processor(queue, store, process_listing=lambda *_args: None)
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    # First attempt: simulate write failure
    original_write = store.write_outcome
    store.write_outcome = MagicMock(side_effect=OSError("Disk full"))

    with pytest.raises(OSError, match="Disk full"):
        processor.process_one(
            received,
            heartbeat=heartbeat,
            batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
            batch_sink=MagicMock(),
            handoff=MagicMock(),
            observed_at=datetime.now(timezone.utc),
            crawl_run_id="crawl-1",
            submit_incomplete_records=True,
        )

    # In-memory store must NOT consider it processed
    assert not store.is_processed("prop-retry-1")
    assert store.get_outcome("prop-retry-1") is None
    # Message was not deleted from queue
    assert len(queue._messages) == 1

    # Second attempt: disk is fixed, redeliver message
    store.write_outcome = original_write
    # Reset visibility for redelivery
    queue._messages[0].visible_at = 0
    redelivered = queue.receive(max_messages=1)[0]
    heartbeat.register(redelivered.receipt_handle)

    processor.process_one(
        redelivered,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    # Now durable on disk and in memory
    assert store.is_processed("prop-retry-1")
    assert store.get_outcome("prop-retry-1") == "failed"
    assert len(queue._messages) == 0

    # Restart store from disk
    restarted = RunOutcomeStore(store_file)
    assert restarted.is_processed("prop-retry-1")
    assert restarted.get_outcome("prop-retry-1") == "failed"


def test_source_deletion_fails_after_persistence_safe_retry_without_lost_outcome(tmp_path: Path):
    """If source deletion fails after outcome persistence, retry cleans up safely without lost outcome."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="prop-del-fail",
                discovered_on_page=1,
                listing={"propertyDetailId": "prop-del-fail"},
            )
        ]
    )

    processor = _make_processor(queue, store, process_listing=lambda *_args: None)
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    original_delete = queue.delete
    queue.delete = MagicMock(side_effect=RuntimeError("SQS delete timed out"))

    with pytest.raises(RuntimeError, match="SQS delete timed out"):
        processor.process_one(
            received,
            heartbeat=heartbeat,
            batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
            batch_sink=MagicMock(),
            handoff=MagicMock(),
            observed_at=datetime.now(timezone.utc),
            crawl_run_id="crawl-1",
            submit_incomplete_records=True,
        )

    # Outcome WAS persisted durably before delete failed
    assert store.is_processed("prop-del-fail")
    assert store.get_outcome("prop-del-fail") == "failed"
    # Restore working delete
    queue.delete = original_delete

    # Message is redelivered
    queue._messages[0].visible_at = 0
    redelivered = queue.receive(max_messages=1)[0]
    heartbeat.register(redelivered.receipt_handle)

    # Track DLQ count before retry
    dlq_count_before = len(queue.dead_letters)

    # Retry through processor
    processor.process_one(
        redelivered,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    # Deleted safely without extra DLQ publication
    assert len(queue.dead_letters) == dlq_count_before
    assert len(queue._messages) == 0
    assert store.get_outcome("prop-del-fail") == "failed"


def test_crash_after_dlq_publication_before_persistence_allows_safe_replay(tmp_path: Path):
    """Crash after DLQ publication allows redelivered message to safely replay."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="prop-replay-1",
                discovered_on_page=1,
                listing={"propertyDetailId": "prop-replay-1"},
            )
        ]
    )

    processor = _make_processor(queue, store, process_listing=lambda *_args: None)
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    # Simulate crash right after DLQ publish
    orig_publish = queue.publish_dead_letter

    def crash_after_publish(*args, **kwargs):
        orig_publish(*args, **kwargs)
        raise SystemExit("Crash right after DLQ publish")

    queue.publish_dead_letter = crash_after_publish

    with pytest.raises(SystemExit):
        processor.process_one(
            received,
            heartbeat=heartbeat,
            batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
            batch_sink=MagicMock(),
            handoff=MagicMock(),
            observed_at=datetime.now(timezone.utc),
            crawl_run_id="crawl-1",
            submit_incomplete_records=True,
        )

    # DLQ has 1 entry, but outcome was not yet persisted
    assert len(queue.dead_letters) == 1
    assert store.get_outcome("prop-replay-1") is None

    # Redelivery replays safely after process restart
    queue.publish_dead_letter = orig_publish
    queue._messages[0].visible_at = 0
    restarted_processor = _make_processor(queue, store, process_listing=lambda *_args: None)
    redelivered = queue.receive(max_messages=1)[0]
    heartbeat.register(redelivered.receipt_handle)

    restarted_processor.process_one(
        redelivered,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    # Safe replay completed: outcome persisted, message deleted
    assert store.get_outcome("prop-replay-1") == "failed"
    assert len(queue._messages) == 0


def test_already_failed_delivery_performs_exactly_one_source_deletion(tmp_path: Path):
    """Already-failed message calls queue.delete exactly once (no duplicate delete)."""
    store = RunOutcomeStore(tmp_path / "run-1.outcomes.json")
    store.write_outcome("prop-single-del", "failed")

    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="prop-single-del",
                discovered_on_page=1,
                listing={"propertyDetailId": "prop-single-del"},
            )
        ]
    )

    delete_calls = []
    real_delete = queue.delete

    def tracked_delete(receipt_handles):
        delete_calls.append(list(receipt_handles))
        return real_delete(receipt_handles)

    queue.delete = tracked_delete

    processor = _make_processor(queue, store, process_listing=lambda *_args: None)
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    received = queue.receive(max_messages=1)[0]
    heartbeat.register(received.receipt_handle)

    processor.process_one(
        received,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    # Exactly one delete call!
    assert len(delete_calls) == 1
    assert delete_calls[0] == [received.receipt_handle]


def test_poison_message_without_valid_identity_does_not_fabricate_outcome(tmp_path: Path):
    """An unparseable poison message is dead-lettered without fabricating a property outcome."""
    store = RunOutcomeStore(tmp_path / "run-1.outcomes.json")
    queue = InMemoryPropertyWorkQueue()

    # Create a corrupted / poison message
    corrupted_raw = json.dumps({"corrupted": "bad payload without clientRunId"})
    poison_item = ReceivedWorkItem(
        receipt_handle="poison-handle-1",
        raw_body=corrupted_raw,
        receive_count=1,
        item=None,
    )

    processor = _make_processor(queue, store)
    heartbeat = VisibilityHeartbeat(queue, interval_seconds=30, visibility_seconds=120)
    heartbeat.register(poison_item.receipt_handle)

    processor.process_one(
        poison_item,
        heartbeat=heartbeat,
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        batch_sink=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
    )

    # Poison message quarantined to DLQ
    assert len(queue.dead_letters) == 1
    assert queue.dead_letters[0]["reason"] == "POISON_MESSAGE"

    # Store must NOT have any fabricated outcomes
    assert store.accounted_count == 0
    assert len(store.outcomes) == 0


def test_queue_counts_show_zero_while_property_delayed_no_inferred_completion(tmp_path: Path):
    """Empty queue counts do NOT infer completion when a property outcome is missing and DLQ has no evidence."""
    cp_dir = tmp_path / "checkpoints"
    cp_dir.mkdir(parents=True, exist_ok=True)
    cp_store = LocalFileCheckpointStore(cp_dir)

    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope={"pageSize": 10},
        start_page=1,
        contract_version="v1",
    ).with_enqueued_ids(["prop-1", "prop-delayed"]).mark_enumeration_complete(
        discovered_count=2,
        is_complete=True,
    )

    cp_store.create(checkpoint)

    store = RunOutcomeStore(tmp_path / "run-1.outcomes.json")
    store.write_outcome("prop-1", "accepted")

    queue = InMemoryPropertyWorkQueue()
    # Queue is empty, DLQ is empty (prop-delayed is in-flight / delayed)
    processor = _make_processor(queue, store)

    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=cp_store,
    )

    # When queue is empty, must NOT infer failure or complete run!
    reported = session.try_report_run_complete(queue_pending=0, queue_in_flight=0)
    assert reported is False
    assert store.get_outcome("prop-delayed") is None


def test_actual_dlq_message_confirms_redrive_failed_outcome_recorded(tmp_path: Path):
    """Actual DLQ message matching run and property confirms failure and allows completion."""
    cp_dir = tmp_path / "checkpoints"
    cp_dir.mkdir(parents=True, exist_ok=True)
    cp_store = LocalFileCheckpointStore(cp_dir)

    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope={"pageSize": 10},
        start_page=1,
        contract_version="v1",
    ).with_enqueued_ids(["prop-1", "prop-redriven"]).mark_enumeration_complete(
        discovered_count=2,
        is_complete=True,
    )

    cp_store.create(checkpoint)

    store = RunOutcomeStore(tmp_path / "run-1.outcomes.json")
    store.write_outcome("prop-1", "accepted")

    queue = InMemoryPropertyWorkQueue()
    # SQS automatic redrive moved prop-redriven to DLQ
    queue.simulate_automatic_redrive(client_run_id="run-1", property_detail_id="prop-redriven")

    processor = _make_processor(queue, store)

    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=cp_store,
    )

    # Reconciliation verifies DLQ message and records failed outcome
    reconciled = session.reconcile_verified_dead_letters()
    assert reconciled == 1
    assert store.get_outcome("prop-redriven") == "failed"
    reported = session.try_report_run_complete(queue_pending=0, queue_in_flight=0)
    assert reported is True
    assert store.get_outcome("prop-redriven") == "failed"
    assert store.failed_count == 1
    assert session.metrics.queue_dead_lettered_count == 1


def test_reconciliation_of_foreign_dlq_message_does_not_modify_current_run(tmp_path: Path):
    """A DLQ message belonging to another run does not change current run accounting."""
    cp_dir = tmp_path / "checkpoints"
    cp_dir.mkdir(parents=True, exist_ok=True)
    cp_store = LocalFileCheckpointStore(cp_dir)

    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope={"pageSize": 10},
        start_page=1,
        contract_version="v1",
    ).with_enqueued_ids(["prop-1"]).mark_enumeration_complete(
        discovered_count=1,
        is_complete=True,
    )

    cp_store.create(checkpoint)

    store = RunOutcomeStore(tmp_path / "run-1.outcomes.json")
    queue = InMemoryPropertyWorkQueue()
    # DLQ has a message for a foreign run "run-foreign"
    queue.simulate_automatic_redrive(client_run_id="run-foreign", property_detail_id="prop-foreign-1")

    processor = _make_processor(queue, store, client_run_id="run-1")

    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
        checkpoint_store=cp_store,
    )

    # Reconciling DLQ should ignore foreign message
    reconciled = session.reconcile_verified_dead_letters()
    assert reconciled == 0
    assert store.accounted_count == 0
    # Foreign DLQ message remains untouched
    assert len(queue.dead_letters) == 1


def test_derive_failure_totals_from_durable_outcomes_on_session_restore(tmp_path: Path):
    """Restoring a session derives failure counts from RunOutcomeStore."""
    store_file = tmp_path / "run-1.outcomes.json"
    store = RunOutcomeStore(store_file)
    store.write_outcome("prop-1", "accepted")
    store.write_outcome("prop-2", "failed")
    store.write_outcome("prop-3", "failed")

    queue = InMemoryPropertyWorkQueue()
    processor = _make_processor(queue, store)

    session = WorkerRunSession(
        client_run_id="run-1",
        batch_sink=MagicMock(),
        batch_buffer=BatchBuffer(10, client_run_id="run-1", source_name="BAANKNET", scope={}),
        handoff=MagicMock(),
        processor=processor,
        observed_at=datetime.now(timezone.utc),
        crawl_run_id="crawl-1",
        submit_incomplete_records=True,
        skip_count=lambda: 0,
    )

    session._restore_durable_outcomes()
    assert session.metrics.queue_dead_lettered_count == 2
