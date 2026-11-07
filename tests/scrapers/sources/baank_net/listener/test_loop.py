"""Tests for the property worker polling loop."""

from __future__ import annotations

import logging
from unittest.mock import MagicMock

import pytest

from scrapers.sources.baank_net.handoff import HandoffError, HandoffFailure
from scrapers.sources.baank_net.listener.loop import PropertyWorkerLoop
from scrapers.sources.baank_net.listener.shutdown import ShutdownSignal
from scrapers.sources.baank_net.work_queue.errors import PersistentWorkQueueError, TransientWorkQueueError
from scrapers.sources.baank_net.work_queue.heartbeat import WorkerControl
from scrapers.sources.baank_net.work_queue.lease import ReceiptOwnershipTracker, ReceiptStage
from scrapers.sources.baank_net.messages import ReceivedWorkItem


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


def test_loop_unowned_receipt_released_for_retry_after_unexpected_error():

    shutdown = ShutdownSignal()
    calls = {"n": 0}

    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        calls["n"] += 1
        shutdown.request()
        raise RuntimeError("crashed before admitting receipt")

    queue = MagicMock()
    queue.receive.return_value = [
        ReceivedWorkItem(item=None, receipt_handle="h-unadmitted", receive_count=1, raw_body="{}")
    ]
    queue.pending_count.return_value = 0
    queue.not_visible_count.return_value = 0

    tracker = ReceiptOwnershipTracker()

    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test"),
        max_messages=1,
        ownership_tracker=tracker,
    )

    loop.run_forever()

    # The loop verified that h-unadmitted was not owned, so it released it for retry
    queue.release.assert_called_once_with("h-unadmitted", delay_seconds=0)
    assert tracker.is_released("h-unadmitted")


def test_loop_explicitly_owned_receipt_preserved_after_unexpected_error():

    shutdown = ShutdownSignal()
    calls = {"n": 0}

    tracker = ReceiptOwnershipTracker()

    def handle_batch(items: list[ReceivedWorkItem]) -> None:
        calls["n"] += 1
        shutdown.request()
        # Item became owned by a pending batch before crash
        tracker.set_stage(items[0].receipt_handle, ReceiptStage.PENDING_BATCH)
        raise RuntimeError("crashed after batch buffer ownership")

    queue = MagicMock()
    queue.receive.return_value = [
        ReceivedWorkItem(item=None, receipt_handle="h-owned", receive_count=1, raw_body="{}")
    ]
    queue.pending_count.return_value = 0
    queue.not_visible_count.return_value = 0

    loop = PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=shutdown,
        logger=logging.getLogger("test"),
        max_messages=1,
        ownership_tracker=tracker,
    )

    loop.run_forever()

    # Owned receipt MUST NOT be released!
    queue.release.assert_not_called()
    assert tracker.is_pending_or_uncertain("h-owned")


def test_escalation_during_receive_stops_admission_and_preserves_receipt():
    control = WorkerControl()
    tracker = ReceiptOwnershipTracker()
    received = ReceivedWorkItem(item=None, receipt_handle="late", receive_count=1, raw_body="{}")
    queue = _queue_with([received])
    def receive(**kwargs):
        control.signal_ownership_uncertain()
        return [received]
    queue.receive.side_effect = receive
    handle = MagicMock()
    stop = MagicMock()
    shutdown = ShutdownSignal()
    PropertyWorkerLoop(
        queue=queue, handle_batch=handle, shutdown=shutdown,
        logger=logging.getLogger(__name__), max_messages=1,
        ownership_tracker=tracker, control=control, stop_hook=stop,
    ).run_forever()
    handle.assert_not_called()
    queue.receive.assert_called_once()
    queue.release.assert_not_called()
    assert tracker.is_uncertain("late")
    assert shutdown.requested
    stop.assert_called_once()


def test_escalation_during_batch_stops_next_receive():
    control = WorkerControl()
    received = ReceivedWorkItem(item=None, receipt_handle="active", receive_count=1, raw_body="{}")
    queue = _queue_with([received])
    loop = PropertyWorkerLoop(
        queue=queue, handle_batch=lambda items: control.signal_ownership_uncertain(),
        shutdown=ShutdownSignal(), logger=logging.getLogger(__name__), max_messages=1,
        control=control,
    )
    loop.run_forever()
    queue.receive.assert_called_once()
    queue.release.assert_not_called()
    assert loop.ownership_tracker.is_uncertain("active")


def test_escalation_during_receive_backoff_stops_polling():
    control = WorkerControl()
    shutdown = ShutdownSignal()
    queue = MagicMock()
    queue.receive.side_effect = TransientWorkQueueError("timeout")

    def wait(_delay):
        control.signal_ownership_uncertain()
        return False

    shutdown.wait = wait
    PropertyWorkerLoop(
        queue=queue, handle_batch=MagicMock(), shutdown=shutdown,
        logger=logging.getLogger(__name__), max_messages=1, control=control,
    ).run_forever()
    queue.receive.assert_called_once()
    assert shutdown.requested


def test_poll_backoff_stays_capped_through_thousands_of_failures(monkeypatch):
    monkeypatch.setattr("scrapers.sources.baank_net.listener.loop.random.uniform", lambda low, high: high)
    shutdown = ShutdownSignal()
    shutdown.wait = lambda _: False
    queue = MagicMock()
    logger = MagicMock()
    failures = 0

    def receive(**kwargs):
        nonlocal failures
        failures += 1
        if failures <= 5000:
            raise TransientWorkQueueError("offline")
        shutdown.request()
        return []

    queue.receive.side_effect = receive
    PropertyWorkerLoop(
        queue=queue, handle_batch=MagicMock(), shutdown=shutdown, logger=logger,
        max_messages=1, max_backoff_seconds=10,
    ).run_forever()
    delays = [call.args[2] for call in logger.warning.call_args_list]
    assert len(delays) == 5000
    assert delays[:6] == [2, 3, 5, 9, 10, 10]
    assert all(0 < delay <= 10 for delay in delays)
    assert delays[-1] == 10


def test_poll_backoff_resets_after_empty_success(monkeypatch):
    monkeypatch.setattr("scrapers.sources.baank_net.listener.loop.random.uniform", lambda *_: 0)
    shutdown = ShutdownSignal()
    shutdown.wait = lambda _: False
    queue = MagicMock()
    logger = MagicMock()
    queue.receive.side_effect = [
        TransientWorkQueueError("a"), TransientWorkQueueError("b"), [],
        TransientWorkQueueError("c"),
        [ReceivedWorkItem(item=None, receipt_handle="h", receive_count=1, raw_body="{}")],
    ]
    PropertyWorkerLoop(
        queue=queue, handle_batch=lambda _: shutdown.request(), shutdown=shutdown,
        logger=logger, max_messages=1,
    ).run_forever()
    delays = [call.args[2] for call in logger.warning.call_args_list
              if call.args[0].startswith("Queue receive failed")]
    assert delays == [1, 2, 1]


@pytest.mark.parametrize("maximum", [0, -1, float("inf"), float("nan")])
def test_poll_backoff_requires_finite_positive_cap(maximum):
    with pytest.raises(ValueError):
        PropertyWorkerLoop(queue=MagicMock(), handle_batch=MagicMock(),
                           shutdown=ShutdownSignal(), logger=MagicMock(),
                           max_messages=1, max_backoff_seconds=maximum)
