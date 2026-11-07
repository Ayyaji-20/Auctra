from __future__ import annotations

import logging
from unittest.mock import MagicMock, patch

from scrapers.sources.baank_net.listener.held import HeldMessageQueue
from scrapers.sources.baank_net.listener.worker import _WorkerHandler
from scrapers.sources.baank_net.messages import PropertyWorkItem
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sources.baank_net.work_queue.lease import (
    ReceiptOwnershipTracker,
    ReceiptStage,
    WorkerControl,
)
from scrapers.workqueue.consumer import StopReason
from scrapers.workqueue.message import Done, Hold, Message, Retry
from tests.scrapers.sources.baank_net.helpers import make_settings
from utils.shutdown import ShutdownFlag


def _message(handle: str = "h1", settled: list | None = None) -> Message:
    body = '{"schemaVersion":1,"kind":"property","clientRunId":"run-1","propertyDetailId":"7","discoveredOnPage":1}'
    sink = settled if settled is not None else []
    return Message(
        message_id=f"id-{handle}",
        body=body,
        receive_count=1,
        sent_at=None,
        is_last_attempt=False,
        receipt_handle=handle,
        _settle=lambda message, outcome: sink.append((message.receipt_handle, outcome)),
    )


def _handler(tmp_path, *, inner=None, registry=None):
    control = WorkerControl()
    tracker = ReceiptOwnershipTracker(uncertainty_requested=lambda: control.ownership_uncertain)
    held = HeldMessageQueue(inner or MagicMock())
    shutdown = ShutdownFlag()
    handler = _WorkerHandler(
        held=held,
        registry=registry or MagicMock(),
        control=control,
        tracker=tracker,
        shutdown=shutdown,
        settings=make_settings(ingestion_checkpoint_dir=str(tmp_path)),
        checkpoint_store=MagicMock(load=MagicMock(return_value=None)),
        poison_metrics=RunMetrics(),
        worker_metrics=RunMetrics(),
        recoverable_client_run_ids=lambda: [],
        logger=logging.getLogger("test"),
    )
    return handler, held, tracker, control, shutdown


def test_message_settled_by_the_session_is_not_released_again(tmp_path):
    settled: list = []
    handler, held, *_ = _handler(tmp_path)
    registry = handler._registry
    registry.session_for.return_value.process_received.side_effect = (
        lambda item, **_: held.delete([item.receipt_handle])
    )

    assert handler.handle(_message(settled=settled)) == Hold()
    assert settled == [("h1", Done())]


def test_unowned_receipt_after_unexpected_error_is_released_for_retry(tmp_path):
    settled: list = []
    handler, *_ = _handler(tmp_path)
    handler._registry.session_for.return_value.process_received.side_effect = RuntimeError("boom")

    assert handler.handle(_message(settled=settled)) == Hold()
    assert settled == [("h1", Retry(delay_seconds=30))]


def test_receipt_waiting_in_a_batch_stays_held_after_an_error(tmp_path):
    settled: list = []
    handler, _, tracker, *_ = _handler(tmp_path)

    def park(item, **_):
        tracker.set_stage(item.receipt_handle, ReceiptStage.PENDING_BATCH)
        raise RuntimeError("boom after parking")

    handler._registry.session_for.return_value.process_received.side_effect = park

    handler.handle(_message(settled=settled))
    assert settled == []


def test_an_error_does_not_stop_the_listener(tmp_path):
    handler, _, _, _, shutdown = _handler(tmp_path)
    handler._registry.session_for.return_value.process_received.side_effect = RuntimeError("boom")

    handler.handle(_message())
    assert not shutdown.requested


def test_lost_ownership_stops_and_preserves_sessions(tmp_path):
    handler, held, _, control, shutdown = _handler(tmp_path)
    held.hold(_message("h9"))

    handler.on_lost([_message("h9")])
    handler.on_stop(StopReason.SHUTDOWN)

    assert control.ownership_uncertain
    assert shutdown.requested
    assert not held.is_held("h9")
    handler._registry.preserve_uncertain_sessions.assert_called_once()
    handler._registry.drain_on_shutdown.assert_not_called()


def test_normal_stop_drains_sessions(tmp_path):
    handler, *_ = _handler(tmp_path)
    handler.on_stop(StopReason.SHUTDOWN)
    handler._registry.drain_on_shutdown.assert_called_once()
    handler._registry.preserve_uncertain_sessions.assert_not_called()


def test_idle_checks_runs_for_completion(tmp_path):
    inner = MagicMock()
    inner.pending_count.return_value = 0
    inner.not_visible_count.return_value = 2
    handler, *_ = _handler(tmp_path, inner=inner)

    handler.on_idle()

    kwargs = handler._registry.on_idle.call_args.kwargs
    assert kwargs["queue_pending"] == 0 and kwargs["queue_in_flight"] == 2


def test_held_queue_routes_only_held_receipts_to_settle():
    settled: list = []
    inner = MagicMock()
    held = HeldMessageQueue(inner)
    item = held.hold(_message("h1", settled))
    assert item.item == PropertyWorkItem(client_run_id="run-1", property_detail_id="7", discovered_on_page=1)

    held.release("h1", delay_seconds=5)
    held.delete(["other"])

    assert settled == [("h1", Retry(delay_seconds=5))]
    inner.delete.assert_called_once_with(["other"])
    inner.release.assert_not_called()


def test_cancelled_run_message_is_deleted_through_the_box(tmp_path):
    settled: list = []
    handler, *_ = _handler(tmp_path)
    handler._checkpoint_store.load.return_value = MagicMock(status="cancelled")
    with patch.object(handler._registry, "session_for") as session_for:
        handler.handle(_message(settled=settled))
    session_for.assert_not_called()
    assert settled == [("h1", Done())]


def test_outcome_store_error_pauses_instead_of_cycling_the_message(tmp_path):
    from scrapers.sources.baank_net.listener.stores import OutcomeStoreError

    settled: list = []
    handler, *_ = _handler(tmp_path)
    handler._registry.session_for.side_effect = OutcomeStoreError("store unreadable")

    handler.handle(_message(settled=settled))

    pause = handler._settings.sqs_max_backoff_seconds
    assert settled == [("h1", Retry(delay_seconds=pause, pause_seconds=pause))]
