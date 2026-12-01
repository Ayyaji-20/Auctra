from __future__ import annotations

import pytest

from services.auctra_api import (
    ApiContractError,
    ApiEnvelopeError,
    ApiTransportError,
)
from scrapers.sources.baank_net.handoff.policy import HandoffAction, classify_handoff_error
from utils.http_client import HttpError


def test_classifies_retryable_envelope_error():
    decision = classify_handoff_error(
        ApiEnvelopeError(
            "temporary",
            code="DEPENDENCY_UNAVAILABLE",
            retryable=True,
            status_code=503,
        )
    )
    assert decision.action is HandoffAction.RETRY
    assert decision.retryable is True


def test_classifies_permanent_auth_error():
    decision = classify_handoff_error(
        ApiEnvelopeError(
            "denied",
            code="UNAUTHORIZED",
            retryable=False,
            status_code=401,
        )
    )
    assert decision.action is HandoffAction.FAIL
    assert decision.retryable is False


def test_classifies_retryable_transport_error():
    decision = classify_handoff_error(
        ApiTransportError("timeout", status_code=503)
    )
    assert decision.action is HandoffAction.RETRY


def test_classifies_dropped_connection_as_retryable():
    decision = classify_handoff_error(ApiTransportError("connection reset"))
    assert decision.action is HandoffAction.RETRY


def test_classifies_contract_error_as_permanent():
    decision = classify_handoff_error(ApiContractError("schema mismatch"))
    assert decision.action is HandoffAction.FAIL


def test_classifies_http_429_as_retryable():
    decision = classify_handoff_error(
        HttpError("rate limited", status_code=429, body="")
    )
    assert decision.action is HandoffAction.RETRY


@pytest.mark.parametrize(
    "code",
    ["IDEMPOTENCY_REQUEST_IN_PROGRESS", "IDEMPOTENCY_ALREADY_COMPLETED", "CONCURRENT_WRITE_CONFLICT"],
)
@pytest.mark.parametrize("server_says_retryable", [True, False])
def test_idempotency_conflicts_that_a_retry_resolves_are_retried(code, server_says_retryable):
    decision = classify_handoff_error(
        ApiEnvelopeError("conflict", code=code, retryable=server_says_retryable, status_code=409)
    )
    assert decision.action is HandoffAction.RETRY


def test_reused_idempotency_key_with_a_different_body_stays_permanent():
    decision = classify_handoff_error(
        ApiEnvelopeError("reused", code="IDEMPOTENCY_KEY_REUSED", retryable=True, status_code=409)
    )
    assert decision.action is HandoffAction.FAIL
