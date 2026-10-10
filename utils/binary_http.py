from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from utils.etag import normalize_etag
from utils.http_client import DEFAULT_RETRYABLE_STATUS_CODES, HttpError
from utils.logger import redact_url
from utils.retry import retry_after_delay

SleepFn = Callable[[float], None]
_DEFAULT_RETRIES = 4
_SKIP_HEAD_STATUS_CODES = frozenset({403, 404, 410})

class OversizedAssetError(Exception):
    """Raised when an asset download exceeds the configured byte limit."""
    pass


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
) -> bytes:
    return _request_bytes(
        "GET",
        url,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
        max_bytes=max_bytes,
    )


def head_etag(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
    retries: int = _DEFAULT_RETRIES,
    sleep: SleepFn = time.sleep,
) -> HeadEtagResult:
    try:
        status, _payload, response_headers = _send_with_retry(
            "HEAD",
            url,
            headers=headers,
            timeout=timeout,
            retries=retries,
            sleep=sleep,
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
) -> int:
    status, _payload, _headers = _send_with_retry(
        "PUT",
        url,
        data=body,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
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
) -> bytes:
    _status, payload, _headers = _send_with_retry(
        method,
        url,
        data=data,
        headers=headers,
        timeout=timeout,
        retries=retries,
        sleep=sleep,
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
) -> tuple[int, bytes, dict[str, str]]:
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
                if max_bytes is not None:
                    cl_header = _header_value(resp_headers, "content-length")
                    if cl_header and cl_header.isdigit():
                        if int(cl_header) > max_bytes:
                            raise OversizedAssetError(
                                f"Content-Length {cl_header} exceeds limit {max_bytes}"
                            )
                    
                    chunks = []
                    downloaded = 0
                    while True:
                        chunk = response.read(8192)
                        if not chunk:
                            break
                        downloaded += len(chunk)
                        if downloaded > max_bytes:
                            raise OversizedAssetError(
                                f"Downloaded bytes exceeded limit {max_bytes}"
                            )
                        chunks.append(chunk)
                    body = b"".join(chunks)
                else:
                    body = response.read()
                return int(response.status), body, resp_headers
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


def _header_map(headers: object) -> dict[str, str]:
    items = getattr(headers, "items", None)
    if not callable(items):
        return {}
    return {str(key).lower(): str(value) for key, value in items()}


def _header_value(headers: dict[str, str], name: str) -> str | None:
    return headers.get(name.lower())
