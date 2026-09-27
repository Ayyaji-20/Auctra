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
    _visited_discovery_states: set[int] = field(default_factory=set, repr=False)
    _emitted_listing_identities: set[str] = field(default_factory=set, repr=False)
    
    #Creates a unique identity for a listing.
    def listing_identity(self, external_id: str) -> str:
        return namespaced_source_id(self.source_name, external_id)

    @property
    def visited_discovery_states(self) -> list[int]:
        return sorted(self._visited_discovery_states)
    
    #Record one discovery continuation value (for BAANKNET: page number).
    def begin_discovery_state(self, state: int) -> None:
        if state in self._visited_discovery_states:
            self._fail_pagination_loop(state)
        self._visited_discovery_states.add(state)
        

    #Return the next page to request. Loop detection runs on begin_discovery_state.
    def next_discovery_page(self, current_page: int) -> int:
        return current_page + 1



    #Return True when this listing identity is admitted once for the run.
    def try_admit_listing(self, external_id: str) -> bool:
        identity = self.listing_identity(external_id)
        if identity in self._emitted_listing_identities:
            self.duplicates_skipped += 1
            return False
        self._emitted_listing_identities.add(identity)
        return True


    #Restore in-memory dedupe and pagination state from a prior discovery JSON.
    def restore_prior_progress(
        self,
        *,
        visited_discovery_states: list[int],
        emitted_external_ids: list[str],
        duplicates_skipped: int = 0,
        pagination_loop_detected: bool = False,
    ) -> None:
        self._visited_discovery_states.update(visited_discovery_states)
        for external_id in emitted_external_ids:
            self._emitted_listing_identities.add(self.listing_identity(external_id))
        self.duplicates_skipped = duplicates_skipped
        self.pagination_loop_detected = pagination_loop_detected

    def _fail_pagination_loop(self, state: int) -> None:
        self.pagination_loop_detected = True
        raise ScrapeError(
            f"{self.source_name} pagination loop: repeated discovery state "
            f"page={state} without continuation progress"
        )
