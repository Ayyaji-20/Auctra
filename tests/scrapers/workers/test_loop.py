"""Tests for the property worker polling loop."""

from __future__ import annotations

import logging
from unittest.mock import MagicMock

import pytest

from scrapers.handoff import HandoffError, HandoffFailure
from scrapers.workers.loop import PropertyWorkerLoop
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workers.shutdown import ShutdownSignal


def _loop(handle_batch, queue) -> PropertyWorkerLoop:
    return PropertyWorkerLoop(
        queue=queue,
        handle_batch=handle_batch,
        shutdown=ShutdownSignal(),
        logger=logging.getLogger("test.worker.loop"),
        max_messages=10,
    )


def _queue_with(received: list[ReceivedWorkItem]) -> MagicMock:
    queue = MagicMock()
    queue.receive.return_value = received
    queue.pending_count.return_value = 0
    queue.not_visible_count.return_value = 0
    return queue


def test_loop_stops_on_unexpected_batch_error():
    received = [
        ReceivedWorkItem(
            item=None,
            receipt_handle="h1",
            receive_count=1,
            raw_body="{}",
        )
    ]

    def handle_batch(_items: list[ReceivedWorkItem]) -> None:
        raise RuntimeError("unexpected")

    with pytest.raises(RuntimeError, match="unexpected"):
        _loop(handle_batch, _queue_with(received)).run_forever()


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
