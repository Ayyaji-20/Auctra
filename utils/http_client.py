# HTTP client with retries and backoff.

from __future__ import annotations

import json
import random
import sys
import time
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from utils.json_types import JsonValue

# Status codes we retry (timeouts, rate limits, server errors).
DEFAULT_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset(
    {408, 425, 429, 500, 502, 503, 504}
)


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


@dataclass
class HttpResponse:
    status_code: int
    body: JsonValue


class HttpClient:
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
        headers: dict[str, str] | None = None,
    ) -> HttpResponse:
        return self._request("POST", path, json_body=body, headers=headers)

    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: JsonValue = None,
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
                    try:
                        parsed: JsonValue = json.loads(raw) if raw else None
                    except json.JSONDecodeError as exc:
                        preview = raw[:200].decode("utf-8", errors="replace")
                        raise HttpError(
                            f"{method} {url} returned non-JSON body: {preview!r}",
                            status_code=getattr(response, "status", None),
                        ) from exc

                    return HttpResponse(
                        status_code=response.status,
                        body=parsed,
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

    def _build_url(self, path: str) -> str:
        if not path:
            return self.base_url

        separator = "" if path.startswith("/") else "/"

        return f"{self.base_url}{separator}{path}"

    def _build_request_parts(
        self,
        json_body: JsonValue,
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


def _backoff_delay(
    attempt: int,
    error: HTTPError | None,
) -> float:
    # Prefer Retry-After when present; otherwise exponential backoff + jitter.
    retry_after = (
        getattr(error, "headers", {}).get("Retry-After")
        if error is not None
        else None
    )

    if retry_after and retry_after.isdigit():
        return float(retry_after)

    return (2 ** attempt) + random.uniform(0.25, 1.0)
