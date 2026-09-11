from __future__ import annotations

import time
from collections.abc import Callable
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from utils.http_client import DEFAULT_RETRYABLE_STATUS_CODES, HttpError
from utils.logger import redact_url
from utils.retry import retry_after_delay

SleepFn = Callable[[float], None]
_DEFAULT_RETRIES = 4


def download_bytes(
    url: str,
    *,
    timeout: float = 60.0,
    retries: int = _DEFAULT_RETRIES,
    sleep: SleepFn = time.sleep,
) -> bytes:
    return _request_bytes(
        "GET",
        url,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
    )


def put_bytes(
    url: str,
    body: bytes,
    *,
    headers: dict[str, str],
    timeout: float = 60.0,
    retries: int = _DEFAULT_RETRIES,
    sleep: SleepFn = time.sleep,
) -> int:
    return _request_status(
        "PUT",
        url,
        data=body,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
    )


def _request_bytes(
    method: str,
    url: str,
    *,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float,
    retries: int,
    sleep: SleepFn,
) -> bytes:
    status, payload = _send_with_retry(
        method,
        url,
        data=data,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
    )
    _ = status
    return payload


def _request_status(
    method: str,
    url: str,
    *,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float,
    retries: int,
    sleep: SleepFn,
) -> int:
    status, _payload = _send_with_retry(
        method,
        url,
        data=data,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
    )
    return status


def _send_with_retry(
    method: str,
    url: str,
    *,
    data: bytes | None,
    headers: dict[str, str] | None,
    timeout: float,
    retries: int,
    sleep: SleepFn,
) -> tuple[int, bytes]:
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
                return int(response.status), response.read()
        except HTTPError as exc:
            body = exc.read().decode("utf-8", errors="replace")
            if exc.code not in DEFAULT_RETRYABLE_STATUS_CODES or attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed with HTTP {exc.code}",
                    status_code=exc.code,
                    body=body,
                ) from exc
            delay = retry_after_delay(attempt, exc)
        except (URLError, TimeoutError) as exc:
            if attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed after {retries + 1} attempt(s): {exc}"
                ) from exc
            delay = retry_after_delay(attempt, None)

        sleep(delay)

    raise AssertionError("unreachable")
