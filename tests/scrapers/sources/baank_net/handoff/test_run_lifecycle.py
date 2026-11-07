from __future__ import annotations

import logging
from unittest.mock import MagicMock

import pytest

from scrapers.sources.baank_net.handoff.run_lifecycle import (
    report_run_complete_with_retry,
    report_run_failure,
)
from services.auctra_api.errors import ApiEnvelopeError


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

    accepted_request = report_run_complete_with_retry(
        sink,
        {"summary": {}},
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=3,
        sleep=lambda _seconds: None,
    )

    assert accepted_request == {"summary": {}}
    assert sink.complete_run.call_count == 2


def test_report_run_complete_with_retry_returns_false_when_exhausted():
    sink = MagicMock()
    sink.complete_run.side_effect = RuntimeError("503")
    logger = logging.getLogger("test.run_lifecycle")

    accepted_request = report_run_complete_with_retry(
        sink,
        {"summary": {}},
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=2,
        sleep=lambda _seconds: None,
    )

    assert accepted_request is None
    assert sink.complete_run.call_count == 2


def test_report_run_complete_does_not_retry_a_permanent_rejection():
    sink = MagicMock()
    sink.complete_run.side_effect = ApiEnvelopeError(
        "Submitted record count mismatch",
        code="RUN_COUNT_MISMATCH",
        retryable=False,
        status_code=409,
    )
    logger = logging.getLogger("test.run_lifecycle")

    accepted_request = report_run_complete_with_retry(
        sink,
        {"lastSequence": 6, "submittedRecordCount": 11},
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=3,
        sleep=lambda _seconds: None,
    )

    assert accepted_request is None
    assert sink.complete_run.call_count == 1


def test_report_run_complete_uses_server_totals():
    sink = MagicMock()
    sink.crawl_run_id = "crawl-1"
    sink.ingestion_service.get_run.return_value = MagicMock(
        last_accepted_sequence=6,
        received_count=30,
    )
    logger = logging.getLogger("test.run_lifecycle")

    accepted_request = report_run_complete_with_retry(
        sink,
        {"lastSequence": 6, "submittedRecordCount": 11},
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=1,
        sleep=lambda _seconds: None,
    )

    assert accepted_request == sink.complete_run.call_args.args[0]
    sent = sink.complete_run.call_args.args[0]
    assert sent["lastSequence"] == 6
    assert sent["submittedRecordCount"] == 30


def test_report_run_complete_downgrades_is_complete_on_coverage_gap():
    sink = MagicMock()
    sink.crawl_run_id = "crawl-1"
    sink.ingestion_service.get_run.return_value = MagicMock(
        last_accepted_sequence=1,
        received_count=1,
    )
    logger = logging.getLogger("test.run_lifecycle")

    accepted_request = report_run_complete_with_retry(
        sink,
        {
            "lastSequence": 1,
            "submittedRecordCount": 0,
            "discoveredCount": 2,
            "locallyRejectedCount": 0,
            "isComplete": True,
        },
        idempotency_key="run-1:complete",
        client_run_id="run-1",
        logger=logger,
        max_attempts=1,
        sleep=lambda _seconds: None,
    )

    assert accepted_request == sink.complete_run.call_args.args[0]
    sent = sink.complete_run.call_args.args[0]
    assert sent["submittedRecordCount"] == 1
    assert sent["discoveredCount"] == 2
    assert sent["isComplete"] is False
    assert accepted_request == sent
