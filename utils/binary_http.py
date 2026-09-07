from __future__ import annotations

from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from utils.http_client import HttpError
from utils.logger import redact_url


def download_bytes(url: str, *, timeout: float = 60.0) -> bytes:
    safe_url = redact_url(url)
    try:
        request = Request(url, method="GET")
        with urlopen(request, timeout=timeout) as response:
            return response.read()
    except HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise HttpError(
            f"GET {safe_url} failed with HTTP {exc.code}",
            status_code=exc.code,
            body=body,
        ) from exc
    except URLError as exc:
        raise HttpError(f"GET {safe_url} failed: {exc.reason}") from exc


def put_bytes(
    url: str,
    body: bytes,
    *,
    headers: dict[str, str],
    timeout: float = 60.0,
) -> int:
    safe_url = redact_url(url)
    try:
        request = Request(url, data=body, method="PUT", headers=headers)
        with urlopen(request, timeout=timeout) as response:
            return int(response.status)
    except HTTPError as exc:
        payload = exc.read().decode("utf-8", errors="replace")
        raise HttpError(
            f"PUT {safe_url} failed with HTTP {exc.code}",
            status_code=exc.code,
            body=payload,
        ) from exc
    except URLError as exc:
        raise HttpError(f"PUT {safe_url} failed: {exc.reason}") from exc
