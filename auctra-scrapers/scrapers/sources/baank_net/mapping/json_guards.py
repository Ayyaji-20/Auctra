from __future__ import annotations

from scrapers.base.exceptions import ScrapeError
from utils.json_types import JsonValue

# Determines whether we have reached the very end of the search results.
def source_continuation_exhausted(
    *,
    current_page: int,
    total_pages: int,
    total: int,
    hit_count: int,
) -> bool:
    if total == 0 and total_pages == 0:
        return True
    if current_page >= total_pages and total_pages > 0:
        return True
    if hit_count == 0:
        return True
    return False

# Detects mathematical anomalies or missing records in a pagination envelope.
def is_page_anomalous(
    *,
    current_page: int,
    total_pages: int,
    total: int,
    hit_count: int,
    page_size: int,
    malformed_count: int,
) -> bool:
    if malformed_count > 0:
        return True
    if hit_count < page_size and current_page < total_pages:
        return True
    if total_pages == 0 and total > 0:
        return True
    if hit_count == 0 and total > 0 and current_page <= total_pages:
        return True
    return False

# Ensures a value is a strictly positive integer
def require_positive_int(value: JsonValue, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ScrapeError(
            f"BaankNet response has invalid or missing {field_name}: {value!r}"
        )
    return value

# Ensures a value is a non-negative integer
def require_non_negative_int(value: JsonValue, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ScrapeError(
            f"BaankNet response has invalid or missing {field_name}: {value!r}"
        )
    return value


# Extracts the inner '_source' dictionary from Elasticsearch hit wrappers if present.
def unwrap_hits(hits: list[JsonValue]) -> list[JsonValue]:
    properties: list[JsonValue] = []
    for hit in hits:
        if not isinstance(hit, dict):
            properties.append(hit)
            continue
        source = hit.get("_source")
        properties.append(source if isinstance(source, dict) else hit)
    return properties


# Validates and unwraps the top-level 'data' dictionary from a response envelope.
def require_listing_data(body: JsonValue) -> dict[str, JsonValue]:
    if not isinstance(body, dict):
        raise ScrapeError("BaankNet response must be a JSON object")
    data = body.get("data")
    if not isinstance(data, dict):
        raise ScrapeError("BaankNet response missing data object")
    return data

# Extract the detail payload object from a detail API envelope.
def require_detail_data(body: JsonValue) -> dict[str, JsonValue]:
    return require_listing_data(body)


# Extract and unwrap the raw property list from BaankNet's top-level or nested data envelope.
def extract_properties(body: JsonValue) -> list[JsonValue]:
    if not isinstance(body, dict):
        raise ScrapeError("BaankNet response must be a JSON object")
    data = body.get("data")
    hits = data.get("data") if isinstance(data, dict) else data
    if not isinstance(hits, list):
        raise ScrapeError("BaankNet response did not include a property list")
    return unwrap_hits(hits)
