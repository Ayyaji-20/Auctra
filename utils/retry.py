"""HTTP retry delay: honor Retry-After, else exponential backoff."""

from __future__ import annotations

import random
from urllib.error import HTTPError


def retry_after_delay(attempt: int, error: HTTPError | None) -> float:
    """Honor a numeric Retry-After header; otherwise exponential backoff with jitter."""
    retry_after = _retry_after_header(error)
    if retry_after.isdigit():
        return float(retry_after)
    return (2**attempt) + random.uniform(0.25, 1.0)


def _retry_after_header(error: HTTPError | None) -> str:
    headers = getattr(error, "headers", None)
    if headers is None:
        return ""
    getter = getattr(headers, "get", None)
    if not callable(getter):
        return ""
    value = getter("Retry-After")
    if not isinstance(value, str) or value == "":
        value = getter("retry-after")
    return value.strip() if isinstance(value, str) else ""
