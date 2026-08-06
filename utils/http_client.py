# Standard-library HTTP client with retry and exponential backoff.

from __future__ import annotations

import json
import random
import sys
import time
from dataclasses import dataclass
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


# HTTP errors that are usually safe to retry.
DEFAULT_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset(
    {408, 425, 429, 500, 502, 503, 504}
)


class HttpError(RuntimeError):
    # Represents an HTTP request failure.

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


@dataclass
class HttpResponse:
    # Stores the HTTP status and decoded response body.
    status_code: int
    body: Any


class HttpClient:
    # Handles HTTP requests, errors, and automatic retries.

    def __init__(
        self,
        base_url: str = "",
        *,
        default_headers: dict[str, str] | None = None,
        timeout: float = 30.0,
        retries: int = 4,
        retryable_status_codes: frozenset[int] = DEFAULT_RETRYABLE_STATUS_CODES,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.default_headers: dict[str, str] = default_headers or {}
        self.timeout = timeout
        self.retries = retries
        self.retryable_status_codes = retryable_status_codes

    # Send a GET request.
    def get(
        self,
        path: str,
        *,
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        return self._request("GET", path, headers=headers)

    # Send a POST request with an optional JSON body.
    def post(
        self,
        path: str,
        *,
        body: Any = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        return self._request("POST", path, json_body=body, headers=headers)

    # Send a request and retry temporary failures.
    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        url = self._build_url(path)
        data, request_headers = self._build_request_parts(json_body, headers)

        last_error: Exception | None = None

        for attempt in range(self.retries + 1):
            req = Request(
                url,
                data=data,
                method=method,
                headers=request_headers,
            )

            try:
                with urlopen(req, timeout=self.timeout) as response:
                    raw = response.read()

                    return HttpResponse(
                        status_code=response.status,
                        body=json.loads(raw) if raw else None,
                    )

            except HTTPError as exc:
                body_text = exc.read().decode(
                    "utf-8",
                    errors="replace",
                )

                if (
                    exc.code not in self.retryable_status_codes
                    or attempt == self.retries
                ):
                    raise HttpError(
                        f"{method} {url} failed with HTTP {exc.code}: {body_text}",
                        status_code=exc.code,
                        body=body_text,
                    ) from exc

                last_error = exc
                delay = _backoff_delay(attempt, exc)

            except (
                URLError,
                TimeoutError,
                json.JSONDecodeError,
            ) as exc:

                if attempt == self.retries:
                    raise HttpError(
                        f"{method} {url} failed after "
                        f"{self.retries + 1} attempt(s): {exc}"
                    ) from exc

                last_error = exc
                delay = _backoff_delay(attempt, None)

            print(
                f"[HttpClient] {method} {url} failed ({last_error}); "
                f"retrying in {delay:.1f}s "
                f"(attempt {attempt + 1}/{self.retries})...",
                file=sys.stderr,
            )

            time.sleep(delay)

        raise AssertionError("unreachable")


    # Combine the base URL and request path.
    def _build_url(self, path: str) -> str:
        if not path:
            return self.base_url

        separator = "" if path.startswith("/") else "/"

        return f"{self.base_url}{separator}{path}"


    # Prepare request headers and JSON body.
    def _build_request_parts(
        self,
        json_body: Any,
        extra_headers: dict[str, str] | None,
    ) -> tuple[bytes | None, dict[str, str]]:

        headers = {
            "Accept": "application/json",
            **self.default_headers,
            **(extra_headers or {}),
        }

        data: bytes | None = None

        if json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            headers["Content-Type"] = "application/json"

        return data, headers


# Calculate how long to wait before retrying.
def _backoff_delay(
    attempt: int,
    error: HTTPError | None,
) -> float:

    retry_after = (
        getattr(error, "headers", {}).get("Retry-After")
        if error is not None
        else None
    )

    if retry_after and retry_after.isdigit():
        return float(retry_after)

    return (2 ** attempt) + random.uniform(0.25, 1.0)