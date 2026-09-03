from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from utils.json_types import JsonValue

RunState = Literal["running", "complete", "limited", "failed", "aborted"]


@dataclass(frozen=True)
class CrawlRunIdentity:
    """Resolved identity for a new or resumed crawl run."""

    client_run_id: str
    start_page: int
    starting_batch_sequence: int
    run_started_at: datetime


@dataclass
class BaankNetListingRef:
    """One discovered listing reference. Page position is never identity."""

    property_detail_id: str
    source_url: str
    discovered_on_page: int
    auction_id: str | None = None
    raw_source: dict[str, JsonValue] = field(default_factory=dict)


@dataclass
class DiscoveryPageResult:
    """Outcome of parsing a single listing page envelope."""

    requested_page: int
    current_page: int
    total_pages: int
    total: int
    hit_count: int
    listing_refs: list[BaankNetListingRef]
    continuation_exhausted: bool


@dataclass(frozen=True)
class DiscoveryResumeState:
    """Prior discovery output reloaded when resuming an interrupted crawl."""

    listing_refs: list[BaankNetListingRef]
    raw_properties: list[dict[str, JsonValue]]
    pages_visited: int
    start_page: int
    visited_discovery_states: list[int]
    duplicates_skipped: int
    pagination_loop_detected: bool


@dataclass
class DiscoveryRunResult:
    """Outcome of a full discovery walk across listing pages."""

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
    raw_properties: list[dict[str, JsonValue]] = field(default_factory=list)
    duration_seconds: float = 0.0
    error: str | None = None
    duplicates_skipped: int = 0
    visited_discovery_states: list[int] = field(default_factory=list)
    pagination_loop_detected: bool = False
