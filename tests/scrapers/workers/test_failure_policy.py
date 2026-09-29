from __future__ import annotations

from scrapers.base.exceptions import ScrapeError
from scrapers.workers.failure_policy import (
    WorkFailureAction,
    classify_work_failure,
    parse_poison_body,
)
from services.auctra_api import ApiEnvelopeError, ApiTransportError
from utils.http_client import HttpError


def test_classify_http_503_as_retry():
    decision = classify_work_failure(HttpError("down", status_code=503))
    assert decision.action is WorkFailureAction.RETRY
    assert decision.error_code == "HTTP_503"


def test_classify_http_404_as_dead_letter():
    decision = classify_work_failure(HttpError("missing", status_code=404))
    assert decision.action is WorkFailureAction.DEAD_LETTER


def test_classify_missing_listing_payload_as_dead_letter():
    decision = classify_work_failure(
        ScrapeError("no listing payload for propertyDetailId=1001")
    )
    assert decision.action is WorkFailureAction.DEAD_LETTER
    assert decision.error_code == "LISTING_PAYLOAD_MISSING"


def test_classify_run_level_envelope_as_abort():
    decision = classify_work_failure(
        ApiEnvelopeError(
            "disabled",
            code="SCRAPER_DISABLED",
            retryable=False,
        )
    )
    assert decision.action is WorkFailureAction.ABORT_RUN
    assert decision.error_code == "SCRAPER_DISABLED"


def test_classify_retryable_transport_error():
    decision = classify_work_failure(ApiTransportError("timeout"))
    assert decision.action is WorkFailureAction.RETRY
    assert decision.error_code == "TRANSPORT_ERROR"


def test_classify_api_envelope_retryable():
    decision = classify_work_failure(
        ApiEnvelopeError(
            "down",
            code="DEPENDENCY_UNAVAILABLE",
            retryable=True,
        )
    )
    assert decision.action is WorkFailureAction.RETRY


def test_parse_poison_body_rejects_invalid_json():
    item, error = parse_poison_body("not-json")
    assert item is None
    assert error == "message body is not valid JSON"


def test_parse_poison_body_rejects_missing_fields():
    item, error = parse_poison_body('{"schemaVersion":1}')
    assert item is None
    assert error is not None
