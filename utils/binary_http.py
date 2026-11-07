from __future__ import annotations

import math
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from email.message import Message
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from utils.bounded_read import (
    DEFAULT_ASSET_MAX_BYTES,
    DEFAULT_DIAGNOSTIC_MAX_BYTES,
    ResponseTooLargeError,
    read_bounded,
    read_error_diagnostic,
    validate_byte_limit,
)
from utils.etag import normalize_etag
from utils.http_client import (
    DEFAULT_RETRYABLE_STATUS_CODES,
    TRANSIENT_NETWORK_ERRORS,
    HttpError,
)
from utils.logger import redact_url
from utils.retry import retry_after_delay

SleepFn = Callable[[float], None]
_DEFAULT_RETRIES = 4
_SKIP_HEAD_STATUS_CODES = frozenset({403, 404, 410})


class OversizedAssetError(Exception):
    """Raised when an asset download exceeds the configured byte limit."""


@dataclass(frozen=True)
class HeadEtagResult:
    """CDN HEAD outcome: skip the file, or an optional ETag."""

    skipped: bool
    etag: str | None
    status_code: int | None = None


def download_bytes(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
    retries: int = _DEFAULT_RETRIES,
    sleep: SleepFn = time.sleep,
    max_bytes: int | None = None,
    diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
) -> bytes:
    return _request_bytes(
        "GET",
        url,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
        diagnostic_max_bytes=diagnostic_max_bytes,
        max_bytes=max_bytes,
    )


def head_etag(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
    retries: int = _DEFAULT_RETRIES,
    sleep: SleepFn = time.sleep,
    diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
) -> HeadEtagResult:
    try:
        status, _payload, response_headers = _send_with_retry(
            "HEAD",
            url,
            headers=headers,
            timeout=timeout,
            retries=retries,
            sleep=sleep,
            diagnostic_max_bytes=diagnostic_max_bytes,
        )
    except HttpError as exc:
        if exc.status_code in _SKIP_HEAD_STATUS_CODES:
            return HeadEtagResult(
                skipped=True,
                etag=None,
                status_code=exc.status_code,
            )
        return HeadEtagResult(skipped=False, etag=None, status_code=exc.status_code)

    return HeadEtagResult(
        skipped=False,
        etag=normalize_etag(_header_value(response_headers, "etag")),
        status_code=status,
    )


def put_bytes(
    url: str,
    body: bytes,
    *,
    headers: dict[str, str],
    timeout: float = 60.0,
    retries: int = _DEFAULT_RETRIES,
    sleep: SleepFn = time.sleep,
    diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
) -> int:
    status, _payload, _headers = _send_with_retry(
        "PUT",
        url,
        data=body,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
        diagnostic_max_bytes=diagnostic_max_bytes,
    )
    return status


def _request_bytes(
    method: str,
    url: str,
    *,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float,
    retries: int,
    sleep: SleepFn,
    max_bytes: int | None = None,
    diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
) -> bytes:
    _status, payload, _headers = _send_with_retry(
        method,
        url,
        data=data,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
        diagnostic_max_bytes=diagnostic_max_bytes,
        max_bytes=max_bytes,
    )
    return payload


def _send_with_retry(
    method: str,
    url: str,
    *,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float,
    retries: int,
    sleep: SleepFn,
    max_bytes: int | None = None,
    diagnostic_max_bytes: int = DEFAULT_DIAGNOSTIC_MAX_BYTES,
) -> tuple[int, bytes, dict[str, str]]:
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("timeout must be greater than 0")
    if not math.isfinite(retries) or retries < 0:
        raise ValueError("retries must be >= 0")
    max_bytes = DEFAULT_ASSET_MAX_BYTES if max_bytes is None else max_bytes
    validate_byte_limit(max_bytes)
    validate_byte_limit(diagnostic_max_bytes)
    safe_url = redact_url(url)
    request_headers = headers or {}

    for attempt in range(retries + 1):
        try:
            request = Request(
                url,
                data=data,
                method=method,
                headers=request_headers,
            )
            with urlopen(request, timeout=timeout) as response:
                resp_headers = _header_map(response.headers)
                # HEAD's Content-Length describes the asset, not a response body.
                if method == "HEAD":
                    body = b""
                else:
                    cl_header = _header_value(resp_headers, "content-length")
                    try:
                        advertised_size = int(cl_header) if cl_header else None
                    except ValueError:
                        advertised_size = None
                    if advertised_size is not None and advertised_size > max_bytes:
                        raise OversizedAssetError(f"Content-Length {cl_header} exceeds limit {max_bytes}")
                    try:
                        body = read_bounded(response, max_bytes)
                    except ResponseTooLargeError as exc:
                        raise OversizedAssetError(str(exc)) from exc
                return int(response.status), body, resp_headers
        except HTTPError as exc:
            body = read_error_diagnostic(exc, diagnostic_max_bytes)
            if exc.code not in DEFAULT_RETRYABLE_STATUS_CODES or attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed with HTTP {exc.code}",
                    status_code=exc.code,
                    body=body,
                ) from exc
            delay = retry_after_delay(attempt, exc)
        except TRANSIENT_NETWORK_ERRORS as exc:
            if attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed after {retries + 1} attempt(s): {exc}"
                ) from exc
            delay = retry_after_delay(attempt, None)

        sleep(delay)

    raise AssertionError("unreachable")


def _header_map(headers: Mapping[str, str] | Message | None) -> dict[str, str]:
    if headers is None:
        return {}
    return {str(key).lower(): str(value) for key, value in headers.items()}


def _header_value(headers: dict[str, str], name: str) -> str | None:
    return headers.get(name.lower())
