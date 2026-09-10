from __future__ import annotations

import random
import time
from collections.abc import Callable
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from utils.http_client import DEFAULT_RETRYABLE_STATUS_CODES, HttpError
from utils.logger import redact_url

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
            delay = _backoff_delay(attempt, exc)
        except (URLError, TimeoutError) as exc:
            if attempt >= retries:
                raise HttpError(
                    f"{method} {safe_url} failed after {retries + 1} attempt(s): {exc}"
                ) from exc
            delay = _backoff_delay(attempt, None)

        sleep(delay)

    raise AssertionError("unreachable")


def _backoff_delay(attempt: int, error: HTTPError | None) -> float:
    retry_after = ""
    if error is not None:
        headers = getattr(error, "headers", None)
        if headers is not None:
            getter = getattr(headers, "get", None)
            if callable(getter):
                value = getter("Retry-After") or getter("retry-after")
                if isinstance(value, str):
                    retry_after = value.strip()
    if retry_after.isdigit():
        return float(retry_after)
    return (2 ** attempt) + random.uniform(0.25, 1.0)
