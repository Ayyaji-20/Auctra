# Discovery walk progress and stop conditions (not queue/run completion).

from __future__ import annotations

from dataclasses import dataclass, field

from scrapers.sources.baank_net.models import RunState


# Tracks live metrics (visited pages, item counts, unique IDs) during a discovery walk.
@dataclass
class DiscoveryProgress:
    discovered_count: int = 0
    pages_visited: int = 0
    start_page: int = 1
    page_hits: int = 0
    unique_ids: set[str] = field(default_factory=set)
    enqueued_count: int = 0
    source_total: int | None = None


# Encapsulates why the discovery walk ended, its run state, and completion flag.
@dataclass(frozen=True)
class DiscoveryStop:
    stop_reason: str
    run_state: RunState
    is_complete: bool


SOURCE_EXHAUSTED = DiscoveryStop("source_termination", "complete", True)
PAGE_LIMIT_REACHED = DiscoveryStop("page_limit", "limited", False)
REPETITION_LIMIT_REACHED = DiscoveryStop("repeated_content", "partial", False)
NOTHING_DISCOVERED = DiscoveryStop("nothing_discovered", "partial", False)
SHORT_OF_SOURCE_TOTAL = DiscoveryStop("short_of_source_total", "partial", False)
