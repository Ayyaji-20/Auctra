"""Tests for worker session registry lifecycle."""

from __future__ import annotations

from unittest.mock import MagicMock

from scrapers.workers.session import WorkerSessionRegistry
from scrapers.workqueue.shutdown import ShutdownSignal


def _registry(session: MagicMock) -> WorkerSessionRegistry:
    return WorkerSessionRegistry(
        open_session=lambda _client_run_id: session,
        logger=MagicMock(),
        shutdown=ShutdownSignal(),
    )


def test_on_idle_evicts_session_after_run_complete():
    session = MagicMock()
    session.try_report_run_complete.return_value = True
    registry = _registry(session)
    registry.session_for("run-1")

    registry.on_idle(queue_pending=0, queue_in_flight=0)

    assert registry.all_sessions() == []
    session.flush_pending_batches.assert_called_once()


def test_on_idle_keeps_session_when_run_is_still_open():
    session = MagicMock()
    session.try_report_run_complete.return_value = False
    registry = _registry(session)
    registry.session_for("run-1")

    registry.on_idle(queue_pending=1, queue_in_flight=0)

    assert registry.all_sessions() == [session]
