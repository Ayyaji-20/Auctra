from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from utils.json_types import JsonValue

#LifeCycle status of a crawl
RunState = Literal["running", "complete", "limited", "partial", "failed", "aborted"]


# Resolved identity for a new or resumed crawl run.
@dataclass(frozen=True)
class CrawlRunIdentity:

    client_run_id: str
    start_page: int
    starting_batch_sequence: int
    run_started_at: datetime


# One discovered listing reference. Page position is never identity.
@dataclass
class BaankNetListingRef:
    property_detail_id: str
    source_url: str
    discovered_on_page: int
    auction_id: str | None = None
    raw_source: dict[str, JsonValue] = field(default_factory=dict)


# Outcome of parsing a single listing page envelope.
@dataclass
class DiscoveryPageResult:

    requested_page: int
    current_page: int
    total_pages: int
    total: int
    hit_count: int
    malformed_count: int
    valid_id_count: int
    listing_refs: list[BaankNetListingRef]
    continuation_exhausted: bool
    is_anomalous: bool = False
    id_fingerprint: frozenset[str] = field(default_factory=frozenset)


# Outcome of a full discovery walk across listing pages.
@dataclass
class DiscoveryRunResult:

    filters: dict[str, JsonValue]
    page_size: int
    max_pages: int | None
    end_page: int | None
    start_page: int
    pages_visited: int
    listing_refs: list[BaankNetListingRef]
    run_state: RunState
    is_complete: bool
    stop_reason: str
    discovered_count: int = 0
    raw_properties: list[dict[str, JsonValue]] = field(default_factory=list)
    duration_seconds: float = 0.0
    error: str | None = None
    duplicates_skipped: int = 0
    visited_discovery_states: list[int] = field(default_factory=list)
    pagination_loop_detected: bool = False
    page_hits: int = 0
    enqueued_count: int = 0
