from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

from services.auctra_api import (
    ApiContractError,
    ApiEnvelopeError,
    ApiResponseError,
    ApiTransportError,
    AuctraApiError,
)
from utils.http_client import DEFAULT_RETRYABLE_STATUS_CODES, HttpError


# Decides whether an error is retryable or terminal.
class HandoffAction(str, Enum):
    RETRY = "retry"
    FAIL = "fail"


@dataclass(frozen=True)
class HandoffDecision:
    action: HandoffAction
    error_code: str
    message: str
    retryable: bool


# Codes that indicate a permanent error.
_PERMANENT_ENVELOPE_CODES = frozenset(
    {
        "UNAUTHORIZED",
        "FORBIDDEN",
        "SOURCE_NOT_ALLOWED",
        "SCRAPER_DISABLED",
        "INVALID_REQUEST_BODY",
        "MALFORMED_ENVELOPE",
        "UNSUPPORTED_CONTRACT_VERSION",
        "IDEMPOTENCY_KEY_REUSED",
        "RUN_ID_REUSED",
        "RUN_NOT_FOUND",
        "RUN_STATE_CONFLICT",
        "RUN_COUNT_MISMATCH",
        "DUPLICATE_RECORD_KEY",
    }
)


# A retry of the same idempotency key succeeds or gets the stored reply; true even
# against an API that still marks these non-retryable.
_RETRYABLE_ENVELOPE_CODES = frozenset(
    {
        "IDEMPOTENCY_REQUEST_IN_PROGRESS",
        "IDEMPOTENCY_ALREADY_COMPLETED",
        "CONCURRENT_WRITE_CONFLICT",
    }
)


# Map transport/API failures to retry or terminal handoff behavior.
def classify_handoff_error(exc: Exception) -> HandoffDecision:
    if isinstance(exc, ApiEnvelopeError):
        retryable = exc.code in _RETRYABLE_ENVELOPE_CODES or (
            exc.retryable and exc.code not in _PERMANENT_ENVELOPE_CODES
        )
        return HandoffDecision(
            action=HandoffAction.RETRY if retryable else HandoffAction.FAIL,
            error_code=exc.code,
            message=str(exc),
            retryable=retryable,
        )

    if isinstance(exc, ApiTransportError):
        return HandoffDecision(
            action=HandoffAction.RETRY if exc.retryable else HandoffAction.FAIL,
            error_code="TRANSPORT_ERROR",
            message=str(exc),
            retryable=exc.retryable,
        )

    if isinstance(exc, (ApiContractError, ApiResponseError)):
        return HandoffDecision(
            action=HandoffAction.FAIL,
            error_code=type(exc).__name__,
            message=str(exc),
            retryable=False,
        )

    if isinstance(exc, HttpError):
        retryable = exc.status_code in DEFAULT_RETRYABLE_STATUS_CODES
        return HandoffDecision(
            action=HandoffAction.RETRY if retryable else HandoffAction.FAIL,
            error_code=f"HTTP_{exc.status_code or 'UNKNOWN'}",
            message=str(exc),
            retryable=retryable,
        )

    if isinstance(exc, AuctraApiError):
        return HandoffDecision(
            action=HandoffAction.FAIL,
            error_code=type(exc).__name__,
            message=str(exc),
            retryable=False,
        )

    return HandoffDecision(
        action=HandoffAction.FAIL,
        error_code=type(exc).__name__,
        message=str(exc),
        retryable=False,
    )
