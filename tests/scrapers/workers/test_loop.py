"""Tests for the property worker polling loop."""

from __future__ import annotations

import logging
from unittest.mock import MagicMock

from scrapers.handoff import HandoffError, HandoffFailure
from scrapers.workers.loop import PropertyWorkerLoop
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workers.shutdown import ShutdownSignal
from scrapers.workqueue.errors import TransientWorkQueueError, PersistentWorkQueueError

def _queue_with(received: list[ReceivedWorkItem]) -> MagicMock:
    queue = MagicMock()
    queue.receive.return_value = received
    queue.pending_count.return_value = 0
    queue.not_visible_count.return_value = 0
    return queue


def test_loop_keeps_polling_after_unexpected_batch_error():
    received = [
        ReceivedWorkItem(
            item=None,
            receipt_handle="h1",
            receive_count=1,
            raw_body="{}",
        )
    ]
    shutdown = ShutdownSignal()
    calls = {"n": 0}

    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("unexpected")
        shutdown.request()

    loop = PropertyWorkerLoop(
        queue=_queue_with(received),
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test.worker.loop"),
        max_messages=10,
    )
    loop.run_forever()
    assert calls["n"] == 2


def test_loop_keeps_polling_after_idle_hook_error():
    shutdown = ShutdownSignal()
    idle_calls = {"n": 0}

    def idle_hook() -> None:
        idle_calls["n"] += 1
        if idle_calls["n"] == 1:
            raise RuntimeError("idle failed")
        shutdown.request()

    queue = MagicMock()
    queue.receive.return_value = []
    queue.pending_count.return_value = 0
    queue.not_visible_count.return_value = 0

    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=lambda _items: None,
        shutdown=shutdown,
        logger=logging.getLogger("test.worker.loop"),
        max_messages=10,
        idle_hook=idle_hook,
    )
    loop.run_forever()
    assert idle_calls["n"] == 2


def test_loop_keeps_polling_after_handoff_error():
    received = [
        ReceivedWorkItem(
            item=None,
            receipt_handle="h1",
            receive_count=1,
            raw_body="{}",
        )
    ]
    failure = HandoffFailure(
        client_run_id="run-1",
        batch_id="b1",
        sequence=1,
        page=1,
        attempt=1,
        max_attempts=1,
        error_code="HAND_OFF",
        message="failed",
        retryable=False,
        crawl_run_id=None,
    )
    shutdown = ShutdownSignal()
    calls = {"n": 0}

    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        calls["n"] += 1
        shutdown.request()
        raise HandoffError(failure)

    loop = PropertyWorkerLoop(
        queue=_queue_with(received),
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test.worker.loop"),
        max_messages=10,
    )
    loop.run_forever()
    assert calls["n"] == 1


def test_loop_runs_stop_hook_on_shutdown():
    shutdown = ShutdownSignal()
    stop = MagicMock()

    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        shutdown.request()

    received = [
        ReceivedWorkItem(
            item=None,
            receipt_handle="h1",
            receive_count=1,
            raw_body="{}",
        )
    ]
    loop = PropertyWorkerLoop(
        queue=_queue_with(received),
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test.worker.loop"),
        max_messages=10,
        stop_hook=stop,
    )
    loop.run_forever()
    stop.assert_called_once()


def test_loop_calls_on_receipt_hook_before_processing():
    received = [
        ReceivedWorkItem(
            item=None,
            receipt_handle="h1",
            receive_count=1,
            raw_body="{}",
        )
    ]
    shutdown = ShutdownSignal()
    order = []

    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        order.append("handle")
        shutdown.request()
        
    def on_receipt(item: ReceivedWorkItem) -> None:
        order.append(f"receipt:{item.receipt_handle}")

    loop = PropertyWorkerLoop(
        queue=_queue_with(received),
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test.worker.loop"),
        max_messages=1,
        on_receipt_hook=on_receipt,
    )
    loop.run_forever()
    assert order == ["receipt:h1", "handle"]


def test_loop_recovers_from_transient_receive_error():
    shutdown = ShutdownSignal()
    calls = {"n": 0}
    
    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        calls["n"] += 1
        shutdown.request()
        
    queue = MagicMock()
    queue.receive.side_effect = [
        TransientWorkQueueError("network timeout"),
        [ReceivedWorkItem(item=None, receipt_handle="h1", receive_count=1, raw_body="{}")]
    ]
    queue.pending_count.return_value = 0
    queue.not_visible_count.return_value = 0
    
    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test"),
        max_messages=1,
    )
    
    loop.run_forever()
    assert calls["n"] == 1
    assert queue.receive.call_count == 2

def test_loop_handles_shutdown_during_backoff():
    shutdown = ShutdownSignal()
    
    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        pass
        
    queue = MagicMock()
    queue.receive.side_effect = TransientWorkQueueError("fail forever")
    
    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test"),
        max_messages=1,
    )
    
    original_wait = shutdown.wait
    def fake_wait(delay):
        shutdown.request()
        return True
    shutdown.wait = fake_wait
    
    loop.run_forever()
    assert queue.receive.call_count == 1

def test_loop_processes_messages_even_if_monitoring_fails():
    shutdown = ShutdownSignal()
    calls = {"n": 0}
    
    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        calls["n"] += 1
        shutdown.request()
        
    queue = MagicMock()
    queue.receive.return_value = [
        ReceivedWorkItem(item=None, receipt_handle="h1", receive_count=1, raw_body="{}")
    ]
    queue.pending_count.side_effect = TransientWorkQueueError("timeout")
    queue.not_visible_count.return_value = 0
    
    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test"),
        max_messages=1,
    )
    
    loop.run_forever()
    assert calls["n"] == 1
