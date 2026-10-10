from __future__ import annotations

import json
from dataclasses import dataclass
from enum import Enum

from scrapers.base.exceptions import ScrapeError
from scrapers.handoff.policy import (
    HandoffAction,
    classify_handoff_error,
)
from scrapers.workqueue.models import PropertyWorkItem
from services.auctra_api import (
    ApiContractError,
    ApiEnvelopeError,
    ApiResponseError,
    ApiTransportError,
    AuctraApiError,
)
from utils.http_client import HttpError


class WorkFailureAction(str, Enum):
    RETRY = "retry"
    DEAD_LETTER = "dead_letter"
    ABORT_RUN = "abort_run"


@dataclass(frozen=True)
class WorkFailureDecision:
    action: WorkFailureAction
    error_code: str
    message: str
    is_mapping_failure: bool = False


_RUN_LEVEL_CODES = frozenset(
    {
        "UNAUTHORIZED",
        "FORBIDDEN",
        "SOURCE_NOT_ALLOWED",
        "SCRAPER_DISABLED",
        "RUN_STATE_CONFLICT",
        "UNSUPPORTED_CONTRACT_VERSION",
        "RUN_NOT_FOUND",
    }
)

_PERMANENT_VALIDATION_CODES = frozenset(
    {
        "INVALID_REQUEST_BODY",
        "MALFORMED_ENVELOPE",
        "DUPLICATE_RECORD_KEY",
    }
)


def classify_work_failure(exc: Exception) -> WorkFailureDecision:
    """Map property-processing failures to queue resolution actions."""
    if isinstance(exc, ValueError) and _looks_like_poison_message(str(exc)):
        return WorkFailureDecision(
            action=WorkFailureAction.DEAD_LETTER,
            error_code="POISON_MESSAGE",
            message=str(exc),
        )

    if isinstance(exc, ScrapeError):
        
        cause = getattr(exc, "__cause__", None)
        if isinstance(cause, HttpError):
            exc = cause
        else:
            message = str(exc)
            if _is_asset_limit_error(message):
                return WorkFailureDecision(
                    action=WorkFailureAction.DEAD_LETTER,
                    error_code="ASSET_LIMIT",
                    message=message,
                )
            if _is_listing_payload_missing(message):
                return WorkFailureDecision(
                    action=WorkFailureAction.DEAD_LETTER,
                    error_code="LISTING_PAYLOAD_MISSING",
                    message=message,
                    is_mapping_failure=False,
                )
            if _is_unmappable(message):
                return WorkFailureDecision(
                    action=WorkFailureAction.DEAD_LETTER,
                    error_code="UNMAPPABLE_RECORD",
                    message=message,
                    is_mapping_failure=True,
                )

    handoff = classify_handoff_error(exc)
    if handoff.error_code in _RUN_LEVEL_CODES:
        return WorkFailureDecision(
            action=WorkFailureAction.ABORT_RUN,
            error_code=handoff.error_code,
            message=handoff.message,
        )

    if handoff.action is HandoffAction.RETRY:
        return WorkFailureDecision(
            action=WorkFailureAction.RETRY,
            error_code=handoff.error_code,
            message=handoff.message,
        )

    if handoff.error_code in _PERMANENT_VALIDATION_CODES:
        return WorkFailureDecision(
            action=WorkFailureAction.DEAD_LETTER,
            error_code=handoff.error_code,
            message=handoff.message,
        )

    if isinstance(exc, HttpError):
        if exc.status_code is None:
            return WorkFailureDecision(
                action=WorkFailureAction.RETRY,
                error_code="HTTP_TRANSPORT_ERROR",
                message=str(exc),
            )
        if exc.status_code in {401, 403}:
            return WorkFailureDecision(
                action=WorkFailureAction.ABORT_RUN,
                error_code=f"HTTP_{exc.status_code}",
                message=str(exc),
            )
        if exc.status_code == 404:
            return WorkFailureDecision(
                action=WorkFailureAction.DEAD_LETTER,
                error_code="HTTP_404",
                message=str(exc),
            )
        if exc.status_code in {408, 425, 429, 500, 502, 503, 504}:
            return WorkFailureDecision(
                action=WorkFailureAction.RETRY,
                error_code=f"HTTP_{exc.status_code}",
                message=str(exc),
            )
        return WorkFailureDecision(
            action=WorkFailureAction.DEAD_LETTER,
            error_code=f"HTTP_{exc.status_code}",
            message=str(exc),
        )

    if isinstance(exc, ApiTransportError) and exc.retryable:
        return WorkFailureDecision(
            action=WorkFailureAction.RETRY,
            error_code="TRANSPORT_ERROR",
            message=str(exc),
        )

    if isinstance(exc, (ApiContractError, ApiResponseError, AuctraApiError)):
        return WorkFailureDecision(
            action=WorkFailureAction.DEAD_LETTER,
            error_code=type(exc).__name__,
            message=str(exc),
        )

    if isinstance(exc, ApiEnvelopeError):
        if exc.code in _RUN_LEVEL_CODES:
            return WorkFailureDecision(
                action=WorkFailureAction.ABORT_RUN,
                error_code=exc.code,
                message=str(exc),
            )
        if exc.retryable and exc.code not in _PERMANENT_VALIDATION_CODES:
            return WorkFailureDecision(
                action=WorkFailureAction.RETRY,
                error_code=exc.code,
                message=str(exc),
            )
        return WorkFailureDecision(
            action=WorkFailureAction.DEAD_LETTER,
            error_code=exc.code,
            message=str(exc),
        )

    return WorkFailureDecision(
        action=WorkFailureAction.RETRY,
        error_code=type(exc).__name__,
        message=str(exc),
    )


def _looks_like_poison_message(message: str) -> bool:
    lowered = message.lower()
    return (
        "schemaversion" in lowered
        or "clientrunid" in lowered
        or "propertydetailid" in lowered
        or "not valid json" in lowered
        or "json object" in lowered
    )


def _is_asset_limit_error(message: str) -> bool:
    return "byte limit" in message.lower() or "asset" in message.lower() and "limit" in message.lower()


def _is_listing_payload_missing(message: str) -> bool:
    return "no listing payload" in message.lower()


def _is_unmappable(message: str) -> bool:
    return "required fields" in message.lower() or "unmappable" in message.lower()


def parse_poison_body(raw_body: str) -> tuple[PropertyWorkItem | None, str | None]:
    try:
        payload = json.loads(raw_body)
    except json.JSONDecodeError:
        return None, "message body is not valid JSON"
    if not isinstance(payload, dict):
        return None, "message body must be a JSON object"
    try:
        return PropertyWorkItem.from_wire(payload), None
    except ValueError as exc:
        return None, str(exc)
