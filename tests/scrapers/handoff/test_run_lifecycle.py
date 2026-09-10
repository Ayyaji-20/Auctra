from __future__ import annotations

import logging
from unittest.mock import MagicMock

import pytest

from scrapers.handoff.run_lifecycle import (
    report_run_complete_with_retry,
    report_run_failure,
)


def test_report_run_failure_calls_sink():
    sink = MagicMock()
    logger = logging.getLogger("test.run_lifecycle")

    report_run_failure(
        sink,
        client_run_id="run-1",
        error_code="TRANSIENT_CIRCUIT_BREAKER",
        message="too many failures",
        logger=logger,
    )

    sink.fail_run.assert_called_once()


def test_report_run_complete_with_retry_succeeds_on_second_attempt():
    sink = MagicMock()
    sink.complete_run.side_effect = [RuntimeError("503"), None]
    logger = logging.getLogger("test.run_lifecycle")

    accepted = report_run_complete_with_retry(
        sink,
        {"summary": {}},
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=3,
        sleep=lambda _seconds: None,
    )

    assert accepted is True
    assert sink.complete_run.call_count == 2


def test_report_run_complete_with_retry_returns_false_when_exhausted():
    sink = MagicMock()
    sink.complete_run.side_effect = RuntimeError("503")
    logger = logging.getLogger("test.run_lifecycle")

    accepted = report_run_complete_with_retry(
        sink,
        {"summary": {}},
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=2,
        sleep=lambda _seconds: None,
    )

    assert accepted is False
    assert sink.complete_run.call_count == 2
