from __future__ import annotations

from scrapers.base.exceptions import ScrapeError
from utils.json_types import JsonValue

# Low-level parsing utility file.


# True when the source itself says there is nothing left to walk.
def source_continuation_exhausted(
    *,
    current_page: int,
    total_pages: int,
    hit_count: int,
    page_size: int,
) -> bool:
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


def unwrap_hits(hits: list[JsonValue]) -> list[dict[str, JsonValue]]:
    """Prefer each hit's `_source`, falling back to the hit itself."""
    properties: list[dict[str, JsonValue]] = []
    for hit in hits:
        if not isinstance(hit, dict):
            continue
        source = hit.get("_source")
        properties.append(source if isinstance(source, dict) else hit)
    return properties


def require_listing_data(body: JsonValue) -> dict[str, JsonValue]:
    if not isinstance(body, dict):
        raise ScrapeError("BaankNet response must be a JSON object")
    data = body.get("data")
    if not isinstance(data, dict):
        raise ScrapeError("BaankNet response missing data object")
    return data


def require_detail_data(body: JsonValue) -> dict[str, JsonValue]:
    """Extract the detail payload object from a detail API envelope."""
    return require_listing_data(body)


def extract_properties(body: JsonValue) -> list[dict[str, JsonValue]]:
    """Pull the property list out of a listing envelope, ignoring pagination."""
    if not isinstance(body, dict):
        raise ScrapeError("BaankNet response must be a JSON object")
    data = body.get("data")
    hits = data.get("data") if isinstance(data, dict) else data
    if not isinstance(hits, list):
        raise ScrapeError("BaankNet response did not include a property list")
    return unwrap_hits(hits)
