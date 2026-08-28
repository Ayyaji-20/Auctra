from __future__ import annotations

from dataclasses import dataclass, field

from scrapers.base.exceptions import ScrapeError


@dataclass
class CrawlRunState:
    """In-memory, run-scoped crawl state. Discarded when the run finishes."""

    source_name: str
    duplicates_skipped: int = 0
    pagination_loop_detected: bool = False
    _visited_discovery_states: set[int] = field(default_factory=set, repr=False)
    _emitted_listing_identities: set[str] = field(default_factory=set, repr=False)

    def listing_identity(self, external_id: str) -> str:
        normalized_source = self.source_name.replace("_", "").upper()
        return f"{normalized_source}:{external_id}"

    @property
    def visited_discovery_states(self) -> list[int]:
        return sorted(self._visited_discovery_states)

    def begin_discovery_state(self, state: int) -> None:
        """Record one discovery continuation value (for BAANKNET: page number)."""
        if state in self._visited_discovery_states:
            self._fail_pagination_loop(state)
        self._visited_discovery_states.add(state)

    def next_discovery_page(self, current_page: int) -> int:
        """Return the next page to request. Loop detection runs on begin_discovery_state."""
        return current_page + 1

    def try_admit_listing(self, external_id: str) -> bool:
        """Return True when this listing identity is admitted once for the run."""
        identity = self.listing_identity(external_id)
        if identity in self._emitted_listing_identities:
            self.duplicates_skipped += 1
            return False
        self._emitted_listing_identities.add(identity)
        return True

    def _fail_pagination_loop(self, state: int) -> None:
        self.pagination_loop_detected = True
        raise ScrapeError(
            f"{self.source_name} pagination loop: repeated discovery state "
            f"page={state} without continuation progress"
        )
