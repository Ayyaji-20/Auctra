"""HTTP retry delay: honor Retry-After, else exponential backoff."""

from __future__ import annotations

import random
from urllib.error import HTTPError

from utils.http_headers import header_value


def retry_after_delay(attempt: int, error: HTTPError | None) -> float:
    """Honor a numeric Retry-After header; otherwise exponential backoff with jitter."""
    retry_after = header_value(getattr(error, "headers", None), "Retry-After")
    if retry_after.isdigit():
        return float(retry_after)
    return (2**attempt) + random.uniform(0.25, 1.0)
