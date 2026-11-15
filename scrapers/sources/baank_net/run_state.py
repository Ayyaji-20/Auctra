from __future__ import annotations

from dataclasses import dataclass, field

from ingestion.v1.identity import namespaced_source_id
from scrapers.base.exceptions import ScrapeError


#In-memory, run-scoped crawl state. Discarded when the run finishes.
@dataclass
class CrawlRunState:

    source_name: str
    duplicates_skipped: int = 0
    pagination_loop_detected: bool = False
    _visited_discovery_states: set[int] = field(default_factory=set, repr=False) # A set of all page numbers visited during this crawl walk
    seen_fingerprints: set[frozenset[str]] = field(default_factory=set, repr=False)

    def listing_identity(self, external_id: str) -> str:
        return namespaced_source_id(self.source_name, external_id)

    @property
    def visited_discovery_states(self) -> list[int]:
        return sorted(self._visited_discovery_states)

    def begin_discovery_state(self, state: int) -> None:
        if state in self._visited_discovery_states:
            self._fail_pagination_loop(state)
        self._visited_discovery_states.add(state)

    def next_discovery_page(self, current_page: int) -> int:
        return current_page + 1

    def restore_prior_progress(
        self,
        *,
        visited_discovery_states: list[int],
        duplicates_skipped: int = 0,
        pagination_loop_detected: bool = False,
    ) -> None:
        self._visited_discovery_states.update(visited_discovery_states)
        self.duplicates_skipped = duplicates_skipped
        self.pagination_loop_detected = pagination_loop_detected

    def _fail_pagination_loop(self, state: int) -> None:
        self.pagination_loop_detected = True
        raise ScrapeError(
            f"{self.source_name} pagination loop: repeated discovery state "
            f"page={state} without continuation progress"
        )
