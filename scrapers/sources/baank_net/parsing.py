from __future__ import annotations

from scrapers.base.exceptions import ScrapeError
from utils.json_types import JsonValue


def source_continuation_exhausted(
    *,
    current_page: int,
    total_pages: int,
    hit_count: int,
    page_size: int,
) -> bool:
    """True when the source itself says there is nothing left to walk."""
    if current_page >= total_pages:
        return True
    if hit_count == 0:
        return True
    if hit_count < page_size:
        return True
    return False


def require_positive_int(value: JsonValue, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ScrapeError(
            f"BaankNet response has invalid or missing {field_name}: {value!r}"
        )
    return value


def require_non_negative_int(value: JsonValue, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ScrapeError(
            f"BaankNet response has invalid or missing {field_name}: {value!r}"
        )
    return value
