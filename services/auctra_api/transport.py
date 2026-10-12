from __future__ import annotations

import json
import logging

from services.auctra_api.config import ApiClientConfig
from services.auctra_api.errors import (
    ApiEnvelopeError,
    ApiResponseError,
    ApiTransportError,
    AuctraApiError,
    parse_error_details,
)
from services.auctra_api.models import ApiResponse
from utils.http_client import HttpClient, HttpError
from utils.json_types import JsonObject, JsonValue, as_json_object
from utils.logger import get_logger, redact_secrets

SUCCESS_STATUS_CODES = frozenset({200, 201})


class ApiTransport:
    """Envelope-aware HTTP transport shared by every Auctra API service."""

    def __init__(
        self,
        config: ApiClientConfig,
        *,
        http_client: HttpClient | None = None,
        logger: logging.Logger | None = None,
    ) -> None:
        self.contract_validator = config.validator
        self._logger = logger or get_logger("auctra_api")
        self._http = http_client or HttpClient(
            config.normalized_base_url,
            default_headers={"Authorization": config.authorization_header},
            timeout=config.timeout,
            retries=config.retries,
            max_response_bytes=config.max_response_bytes,
            diagnostic_max_bytes=config.diagnostic_max_bytes,
            logger=self._logger,
        )

    def get(self, path: str, *, context: str) -> ApiResponse:
        return self._send("GET", path, context=context)

    def post(
        self,
        path: str,
        *,
        body: JsonObject,
        idempotency_key: str,
        context: str,
    ) -> ApiResponse:
        if not idempotency_key.strip():
            raise ValueError("idempotency_key must not be empty")
        return self._send(
            "POST",
            path,
            body=body,
            headers={"Idempotency-Key": idempotency_key},
            context=context,
        )

    def _send(
        self,
        method: str,
        path: str,
        *,
        body: JsonObject | None = None,
        headers: dict[str, str] | None = None,
        context: str,
    ) -> ApiResponse:
        try:
            if method == "GET":
                response = self._http.get(path, headers=headers)
            else:
                response = self._http.post(path, body=body, headers=headers)
        except HttpError as exc:
            raise self._as_api_error(exc, context=context) from exc

        if response.status_code not in SUCCESS_STATUS_CODES:
            raise ApiResponseError(
                f"{context} returned unexpected status {response.status_code}"
            )

        return ApiResponse(
            status_code=response.status_code,
            data=_success_data(response.body, context=context),
        )

    def _as_api_error(self, exc: HttpError, *, context: str) -> AuctraApiError:
        envelope = _decode_error_envelope(exc.body)
        if envelope is not None:
            error = _envelope_error(
                envelope, status_code=exc.status_code, context=context
            )
            self._logger.warning(
                "%s rejected: %s", context, redact_secrets(str(error))
            )
            return error

        return ApiTransportError(
            f"{context} failed: {redact_secrets(str(exc))}",
            status_code=exc.status_code,
        )


def _decode_error_envelope(body: str | None) -> JsonObject | None:
    if not body:
        return None
    try:
        loaded: object = json.loads(body)
    except json.JSONDecodeError:
        return None
    parsed = as_json_object(loaded)
    if parsed is not None and parsed.get("success") is False:
        return parsed
    return None


def _success_data(body: JsonValue, *, context: str) -> JsonObject:
    if not isinstance(body, dict):
        raise ApiResponseError(f"{context} returned a non-object JSON body")

    success = body.get("success")
    if success is True:
        parsed = as_json_object(body.get("data"))
        if parsed is None:
            raise ApiResponseError(f"{context} envelope is missing the data object")
        return parsed

    if success is False:
        raise _envelope_error(body, status_code=None, context=context)

    raise ApiResponseError(f"{context} returned a malformed envelope")


def _envelope_error(
    body: JsonObject,
    *,
    status_code: int | None,
    context: str,
) -> AuctraApiError:
    error = body.get("error")
    if not isinstance(error, dict):
        return ApiResponseError(f"{context} error envelope is missing the error object")

    meta = body.get("meta")
    request_id = meta.get("requestId") if isinstance(meta, dict) else None

    return ApiEnvelopeError(
        str(error.get("message") or f"{context} failed"),
        code=str(error.get("code") or "UNKNOWN"),
        retryable=bool(error.get("retryable", False)),
        status_code=status_code,
        request_id=str(request_id) if isinstance(request_id, str) else None,
        details=parse_error_details(error.get("details")),
    )
