# Serialization and resume-parsing for the per-run discovery summary file.
# Pure functions only: callers own file IO and logging.

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ingestion.v1.identity import namespaced_source_id
from scrapers.sources.baank_net.constants import (
    SOURCE_DETAIL_URL,
    SOURCE_LISTING_PREFIX,
)
from scrapers.sources.baank_net.mapping import optional_id
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    DiscoveryResumeState,
    DiscoveryRunResult,
)
from utils.json_types import JsonValue

_RUN_MODE_BY_STATE = {
    "failed": "FAILED",
    "aborted": "ABORTED",
    "running": "RUNNING",
}


def run_mode_for(discovery: DiscoveryRunResult) -> str:
    """Coarse status label kept in the summary file for human triage."""
    by_state = _RUN_MODE_BY_STATE.get(discovery.run_state)
    if by_state is not None:
        return by_state
    return "COMPLETE" if discovery.is_complete else "LIMITED"


def listing_ref_payload(ref: BaankNetListingRef) -> dict[str, JsonValue]:
    return {
        "propertyDetailId": ref.property_detail_id,
        "recordKey": namespaced_source_id(
            SOURCE_LISTING_PREFIX,
            ref.property_detail_id,
        ),
        "sourceUrl": ref.source_url,
        "discoveredOnPage": ref.discovered_on_page,
        "auctionId": ref.auction_id,
    }


def discovery_summary_payload(
    discovery: DiscoveryRunResult,
    *,
    source: str,
    client_run_id: str | None,
    mapping_errors: list[dict[str, JsonValue]],
) -> dict[str, JsonValue]:
    payload: dict[str, JsonValue] = {
        "source": source,
        "clientRunId": client_run_id,
        "runMode": run_mode_for(discovery),
        "runState": discovery.run_state,
        "isComplete": discovery.is_complete,
        "stopReason": discovery.stop_reason,
        "durationSeconds": discovery.duration_seconds,
        "startPage": discovery.start_page,
        "pageSize": discovery.page_size,
        "maxPages": discovery.max_pages,
        "endPage": discovery.end_page,
        "pagesVisited": discovery.pages_visited,
        "filters": discovery.filters,
        "count": len(discovery.listing_refs),
        "uniqueDiscoveredCount": len(discovery.listing_refs),
        "error": discovery.error,
        "duplicatesSkipped": discovery.duplicates_skipped,
        "visitedDiscoveryStates": discovery.visited_discovery_states,
        "paginationLoopDetected": discovery.pagination_loop_detected,
        "mappingErrors": mapping_errors,
        "listingRefs": [listing_ref_payload(ref) for ref in discovery.listing_refs],
    }
    if discovery.raw_properties:
        payload["properties"] = discovery.raw_properties
    return payload


def read_discovery_payload(path: Path) -> tuple[dict[str, Any] | None, str | None]:
    """Load a prior summary file. Returns (payload, warning) and never raises."""
    if not path.exists():
        return None, None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return None, f"Could not read prior discovery output at {path}: {exc}"
    if not isinstance(payload, dict):
        return None, None
    return payload, None


def resume_payload_mismatch(
    payload: dict[str, Any],
    *,
    client_run_id: str,
    current_filters: dict[str, JsonValue],
) -> str | None:
    """Reject prior output that does not belong to this run or scope."""
    saved_run_id = payload.get("clientRunId")
    if saved_run_id is not None and saved_run_id != client_run_id:
        return (
            f"Skipping discovery merge: saved clientRunId {saved_run_id!r} "
            f"!= resume run {client_run_id!r}"
        )
    saved_filters = payload.get("filters")
    if isinstance(saved_filters, dict) and saved_filters != current_filters:
        return "Skipping discovery merge: saved crawl filters differ from current scope"
    return None


def listing_refs_from_payload(payload: dict[str, Any]) -> list[BaankNetListingRef]:
    refs_payload = payload.get("listingRefs")
    if not isinstance(refs_payload, list):
        return []

    props_by_id = _raw_properties_by_id(payload.get("properties"))
    refs: list[BaankNetListingRef] = []
    for item in refs_payload:
        ref = _listing_ref_from_entry(item, props_by_id)
        if ref is not None:
            refs.append(ref)
    return refs


def build_resume_state(
    payload: dict[str, Any],
    listing_refs: list[BaankNetListingRef],
    *,
    default_start_page: int,
) -> DiscoveryResumeState:
    """Rebuild resume state, deriving any field the prior file did not record."""
    raw_properties = payload.get("properties")
    if not isinstance(raw_properties, list):
        raw_properties = [ref.raw_source for ref in listing_refs if ref.raw_source]

    discovered_pages = {ref.discovered_on_page for ref in listing_refs}
    return DiscoveryResumeState(
        listing_refs=listing_refs,
        raw_properties=[item for item in raw_properties if isinstance(item, dict)],
        pages_visited=_positive_or_zero_int(
            payload.get("pagesVisited"),
            default=len(discovered_pages),
        ),
        start_page=_positive_int(payload.get("startPage"), default=default_start_page),
        visited_discovery_states=_int_list(
            payload.get("visitedDiscoveryStates"),
            default=sorted(discovered_pages),
        ),
        duplicates_skipped=_exact_int(payload.get("duplicatesSkipped"), default=0),
        pagination_loop_detected=_exact_bool(
            payload.get("paginationLoopDetected"),
            default=False,
        ),
    )


def _raw_properties_by_id(properties: Any) -> dict[str, dict[str, JsonValue]]:
    if not isinstance(properties, list):
        return {}
    return {
        str(item["propertyDetailId"]): item
        for item in properties
        if isinstance(item, dict) and item.get("propertyDetailId") is not None
    }


def _listing_ref_from_entry(
    item: Any,
    props_by_id: dict[str, dict[str, JsonValue]],
) -> BaankNetListingRef | None:
    if not isinstance(item, dict):
        return None
    property_detail_id = item.get("propertyDetailId")
    discovered_on_page = item.get("discoveredOnPage")
    if property_detail_id is None or discovered_on_page is None:
        return None
    detail_id = str(property_detail_id)
    return BaankNetListingRef(
        property_detail_id=detail_id,
        source_url=str(
            item.get("sourceUrl")
            or SOURCE_DETAIL_URL.format(property_detail_id=property_detail_id)
        ),
        discovered_on_page=int(discovered_on_page),
        auction_id=optional_id(item.get("auctionId")),
        raw_source=dict(props_by_id.get(detail_id, {})),
    )


def _exact_int(value: Any, *, default: int) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else default


def _exact_bool(value: Any, *, default: bool) -> bool:
    return value if isinstance(value, bool) else default


def _positive_or_zero_int(value: Any, *, default: int) -> int:
    parsed = _exact_int(value, default=-1)
    return default if parsed < 0 else parsed


def _positive_int(value: Any, *, default: int) -> int:
    parsed = _exact_int(value, default=0)
    return default if parsed <= 0 else parsed


def _int_list(value: Any, *, default: list[int]) -> list[int]:
    if not isinstance(value, list):
        return default
    return [item for item in value if isinstance(item, int) and not isinstance(item, bool)]
