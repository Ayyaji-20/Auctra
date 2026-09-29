#Discovery walk progress and stop conditions (not queue/run completion).

from __future__ import annotations

from dataclasses import dataclass, field

from scrapers.sources.baank_net.models import BaankNetListingRef, RunState
from utils.json_types import JsonValue


@dataclass
class DiscoveryProgress:
    #Mutable state for one discovery walk.
    listing_refs: list[BaankNetListingRef] = field(default_factory=list)
    raw_properties: list[dict[str, JsonValue]] = field(default_factory=list)
    pages_visited: int = 0
    start_page: int = 1


@dataclass(frozen=True)
class DiscoveryStop:
    #Terminal discovery-walk result.
    stop_reason: str
    run_state: RunState
    is_complete: bool


SOURCE_EXHAUSTED = DiscoveryStop("source_termination", "complete", True)
PAGE_LIMIT_REACHED = DiscoveryStop("page_limit", "limited", False)
