# HTTP client with retries and backoff. JSON and text/HTML responses.

from __future__ import annotations

import http.client
import json
import logging
import math
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import TypeVar
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from utils.bounded_read import (
    DEFAULT_DIAGNOSTIC_MAX_BYTES,
    DEFAULT_RESPONSE_MAX_BYTES,
    ResponseTooLargeError,
    read_bounded,
    read_error_diagnostic,
    validate_byte_limit,
)
from utils.http_headers import header_value
from utils.json_types import JsonValue
from utils.logger import get_logger, redact_secrets, redact_url
from utils.retry import retry_after_delay

# urllib wraps only connect-time failures in URLError; a connection dropped while
# reading the response surfaces as one of the others.
TRANSIENT_NETWORK_ERRORS: tuple[type[Exception], ...] = (
    URLError,
    TimeoutError,
    ConnectionError,
    http.client.HTTPException,
)

DEFAULT_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset(
    {408, 425, 429, 500, 502, 503, 504}
)

__all__ = [
    "DEFAULT_RETRYABLE_STATUS_CODES",
    "TRANSIENT_NETWORK_ERRORS",
    "HttpClient",
    "HttpError",
    "HttpResponse",
    "OversizedResponseError",
    "send_with_retries",
]

T = TypeVar("T")


class HttpError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        body: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.body = body


class OversizedResponseError(HttpError):
    """A successful HTTP response exceeded its configured byte budget."""


@dataclass
class HttpResponse:
    status_code: int
    text: str
    body: JsonValue = None


class HttpClient:
    def __init__(
        self,
        base_url: str = "",
        *,
        default_headers: dict[str, str] | None = None,
        timeout: float = 30.0,
        retries: int = 4,
        retryable_status_codes: frozenset[int] = DEFAULT_RETRYABLE_STATUS_CODES,
        logger: logging.Logger | None = None,
        on_retry: Callable[[], None] | None = None,
        max_response_bytes: int = DEFAULT_RESPONSE_MAX_BYTES,
        diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
    ) -> None:
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be greater than 0")
        if not math.isfinite(retries) or retries < 0:
            raise ValueError("retries must be >= 0")

        validate_byte_limit(max_response_bytes)
        validate_byte_limit(diagnostic_max_bytes)
        self.max_response_bytes = max_response_bytes
        self.diagnostic_max_bytes = diagnostic_max_bytes
        self.base_url = base_url.rstrip("/")
        self.default_headers: dict[str, str] = default_headers or {}
        self.timeout = timeout
        self.retries = retries
        self.retryable_status_codes = retryable_status_codes
        self.logger = logger or get_logger("http_client")
        self.on_retry = on_retry

    def get(
        self,
        path: str,
        *,
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        return self._request("GET", path, headers=headers)

    def post(
        self,
        path: str,
        *,
        body: JsonValue = None,
        form_data: Mapping[str, object] | None = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        """POST a JSON body (default) or, with form_data, an application/x-www-form-urlencoded body."""
        if body is not None and form_data is not None:
            raise ValueError("Pass either body or form_data, not both")
        return self._request(
            "POST", path, json_body=body, form_data=form_data, headers=headers
        )

    def _send_once(
        self,
        method: str,
        url: str,
        *,
        safe_url: str,
        data: bytes | None,
        headers: dict[str, str],
    ) -> HttpResponse:
        """One attempt. Transport errors propagate for the retry loop to judge."""
        req = Request(url, data=data, method=method, headers=headers)
        with urlopen(req, timeout=self.timeout) as response:
            try:
                raw = read_bounded(response, self.max_response_bytes)
            except ResponseTooLargeError as exc:
                raise OversizedResponseError(
                    f"{method} {safe_url} response exceeded limit {exc.limit}",
                    status_code=response.status,
                ) from exc
            text = raw.decode("utf-8", errors="replace") if raw else ""
            content_type = header_value(response.headers, "Content-Type")
            try:
                parsed = _parse_response_body(text, content_type)
            except json.JSONDecodeError as exc:
                raise HttpError(
                    f"{method} {safe_url} returned invalid JSON",
                    status_code=response.status,
                    body=text,
                ) from exc

            return HttpResponse(
                status_code=response.status,
                text=text,
                body=parsed,
            )

    def _log_retry(
        self,
        *,
        method: str,
        safe_url: str,
        error: Exception,
        delay: float,
        attempt: int,
    ) -> None:
        self.logger.warning(
            "%s %s failed (%s); retrying in %.1fs (attempt %d/%d)...",
            method,
            safe_url,
            redact_secrets(str(error)),
            delay,
            attempt + 1,
            self.retries,
        )

    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: JsonValue = None,
        form_data: Mapping[str, object] | None = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        url = self._build_url(path)
        safe_url = redact_url(url)
        data, request_headers = self._build_request_parts(json_body, form_data, headers)

        def before_retry(error: Exception, delay: float, attempt: int) -> None:
            self._log_retry(
                method=method,
                safe_url=safe_url,
                error=error,
                delay=delay,
                attempt=attempt,
            )
            if self.on_retry is not None:
                self.on_retry()

        return send_with_retries(
            lambda: self._send_once(
                method,
                url,
                safe_url=safe_url,
                data=data,
                headers=request_headers,
            ),
            method=method,
            safe_url=safe_url,
            retries=self.retries,
            retryable_status_codes=self.retryable_status_codes,
            diagnostic_max_bytes=self.diagnostic_max_bytes,
            sleep=lambda delay: time.sleep(delay),
            before_retry=before_retry,
        )

    def _build_url(self, path: str) -> str:
        if not path:
            return self.base_url

        separator = "" if path.startswith("/") else "/"

        return f"{self.base_url}{separator}{path}"

    def _build_request_parts(
        self,
        json_body: JsonValue,
        form_data: Mapping[str, object] | None,
        extra_headers: dict[str, str] | None,
    ) -> tuple[bytes | None, dict[str, str]]:

        headers = {
            "Accept": "*/*",
            **self.default_headers,
            **(extra_headers or {}),
        }

        data: bytes | None = None

        if form_data is not None:
            data = urlencode({key: str(value) for key, value in form_data.items()}).encode("utf-8")
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
        elif json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        return data, headers


def send_with_retries(
    attempt_once: Callable[[], T],
    *,
    method: str,
    safe_url: str,
    retries: int,
    retryable_status_codes: frozenset[int] = DEFAULT_RETRYABLE_STATUS_CODES,
    diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
    sleep: Callable[[float], None],
    before_retry: Callable[[Exception, float, int], None] | None = None,
) -> T:
    """Run one HTTP attempt up to retries+1 times; retry retryable statuses and network errors."""
    for attempt in range(retries + 1):
        try:
            return attempt_once()
        except HTTPError as exc:
            body = read_error_diagnostic(exc, diagnostic_max_bytes)
            if exc.code not in retryable_status_codes or attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed with HTTP {exc.code}",
                    status_code=exc.code,
                    body=body,
                ) from exc
            error: Exception = exc
            delay = retry_after_delay(attempt, exc)
        except TRANSIENT_NETWORK_ERRORS as exc:
            if attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed after {retries + 1} attempt(s): {exc}"
                ) from exc
            error = exc
            delay = retry_after_delay(attempt, None)

        if before_retry is not None:
            before_retry(error, delay, attempt)
        sleep(delay)

    raise AssertionError("unreachable")


def _is_json_content_type(content_type: str) -> bool:
    media_type = content_type.split(";", 1)[0].strip().lower()
    return media_type == "application/json" or media_type.endswith("+json")


def _looks_like_json(text: str) -> bool:
    stripped = text.lstrip()
    return stripped.startswith("{") or stripped.startswith("[")


def _parse_response_body(text: str, content_type: str) -> JsonValue:
    if not text:
        return None

    content_is_json = _is_json_content_type(content_type)
    if not content_is_json and (content_type or not _looks_like_json(text)):
        return None

    return json.loads(text)
