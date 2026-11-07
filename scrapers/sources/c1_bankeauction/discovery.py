"""Resumable discovery: state by state, price split above 1000, offset paging.

All progress lives in the C1Checkpoint, saved after every page, so a restart repeats at most
one page. `record` is called with each page's new rows; it must persist them before returning.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from scrapers.sources.c1_bankeauction.checkpoint import C1Checkpoint, LeafState, StateProgress
from scrapers.sources.c1_bankeauction.constants import MAX_LEAF_COUNT, PAGE_SIZE, STATES
from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow
from scrapers.sources.c1_bankeauction.paging import LeafProgress, page_leaf
from scrapers.sources.c1_bankeauction.price_split import (
    TOP_PAISE,
    Leaf,
    plan_leaves,
    within_tolerance,
)

DEVELOPMENT = "DEVELOPMENT"
NO_STATE_GAP_FLOOR = 5


class ListingSite(Protocol):
    """What discovery needs from the scraper (C1Scraper implements it)."""

    def live_total(self) -> int: ...

    def state_page(self, state_id: str, offset: int) -> ListingPage: ...

    def listing_page(
        self, lo_paise: int, hi_paise: int, offset: int, *, state: str = "null"
    ) -> ListingPage: ...


class _Stop(Exception):
    pass


@dataclass
class Discovery:
    site: ListingSite
    checkpoint: C1Checkpoint
    record: Callable[[list[ListingRow], str], None]
    save: Callable[[], None]
    should_stop: Callable[[], bool]
    logger: logging.Logger
    limit: int | None = None

    def run(self) -> bool:
        """Walk until done (True) or until should_stop() (False, progress saved)."""
        checkpoint = self.checkpoint
        if checkpoint.live_total_at_start is None:
            checkpoint.live_total_at_start = self.site.live_total()
            self.save()
        try:
            for state_id, state_name in STATES:
                progress = checkpoint.states.setdefault(state_id, StateProgress(name=state_name))
                if not progress.done:
                    self._walk_state(state_id, progress)
        except _Stop:
            return checkpoint.capped
        checkpoint.live_total_at_end = self.site.live_total()
        if checkpoint.state_total != checkpoint.live_total_at_end:
            self.logger.warning(
                "States add up to %d auctions, live total was %d at the end",
                checkpoint.state_total,
                checkpoint.live_total_at_end,
            )
        self.save()
        return True

    def _check(self) -> None:
        if self.limit and len(self.checkpoint.ledger) >= self.limit:
            self.checkpoint.capped = True
            self.save()
            raise _Stop
        if self.should_stop():
            raise _Stop

    def _walk_state(self, state_id: str, progress: StateProgress) -> None:
        self._check()
        first_rows: dict[int, list[ListingRow]] = {}
        if progress.leaves is None:
            first_rows = self._plan(state_id, progress)
        for index, leaf_state in enumerate(progress.leaves or []):
            if not leaf_state.done:
                self._walk_leaf(state_id, progress, leaf_state, first_rows.get(index))
        progress.done = True
        self.save()

    def _plan(self, state_id: str, progress: StateProgress) -> dict[int, list[ListingRow]]:
        whole = self.site.state_page(state_id, 0)
        progress.count = whole.count
        if whole.count <= MAX_LEAF_COUNT:
            progress.leaves = (
                [LeafState(0, TOP_PAISE, whole.count, whole_state=True)] if whole.count else []
            )
            self.save()
            return {0: whole.rows}
        plan = plan_leaves(
            lambda lo, hi: self.site.listing_page(lo, hi, 0, state=state_id), whole.count
        )
        progress.problems.extend(plan.problems)
        progress.leaves = [
            LeafState(leaf.lo_paise, leaf.hi_paise, leaf.count, capped=leaf.capped)
            for leaf in plan.leaves
        ]
        self.save()
        return {index: leaf.first_rows for index, leaf in enumerate(plan.leaves)}

    def _walk_leaf(
        self,
        state_id: str,
        progress: StateProgress,
        leaf_state: LeafState,
        first_rows: list[ListingRow] | None,
    ) -> None:
        def fetch(lo: int, hi: int, offset: int) -> ListingPage:
            if leaf_state.whole_state:
                return self.site.state_page(state_id, offset)
            return self.site.listing_page(lo, hi, offset, state=state_id)

        if leaf_state.next_offset == 0:
            if first_rows is None:
                first_rows = fetch(leaf_state.lo_paise, leaf_state.hi_paise, 0).rows
            self._record(first_rows, progress.name)
            leaf_state.first_ids = [row.event_id for row in first_rows]
            leaf_state.seen_ids = list(leaf_state.first_ids)
            leaf_state.next_offset = PAGE_SIZE
            self.save()
            self._check()

        leaf = Leaf(leaf_state.lo_paise, leaf_state.hi_paise, leaf_state.count, capped=leaf_state.capped)
        walk = LeafProgress(
            first_ids=frozenset(leaf_state.first_ids),
            seen_ids=set(leaf_state.seen_ids),
            pass_no=leaf_state.pass_no,
            next_offset=leaf_state.next_offset,
            malformed=leaf_state.malformed,
        )

        def on_page(pass_no: int, next_offset: int, new_rows: list[ListingRow]) -> None:
            self._record(new_rows, progress.name)
            leaf_state.pass_no, leaf_state.next_offset = pass_no, next_offset
            leaf_state.seen_ids = sorted(walk.seen_ids)
            leaf_state.malformed = walk.malformed
            self.save()
            self._check()

        result = page_leaf(leaf, fetch, progress=walk, on_page=on_page)
        progress.problems.extend(result.problems)
        leaf_state.done = True
        self.save()

    def _record(self, rows: list[ListingRow], state_name: str) -> None:
        if self.limit:
            rows = rows[: max(0, self.limit - len(self.checkpoint.ledger))]
        if rows:
            self.record(rows, state_name)


def discovery_problems(checkpoint: C1Checkpoint) -> list[str]:
    problems = list(checkpoint.problems)
    for progress in checkpoint.states.values():
        problems.extend(f"{progress.name}: {problem}" for problem in progress.problems)
    end_total = checkpoint.live_total_at_end
    if end_total is not None:
        gap = end_total - checkpoint.state_total
        if not within_tolerance(gap, end_total, floor=NO_STATE_GAP_FLOOR):
            problems.append(
                f"states add up to {checkpoint.state_total}, live total {end_total} "
                f"(gap {gap}, above tolerance)"
            )
    return problems


def is_discovery_complete(checkpoint: C1Checkpoint) -> bool:
    return (
        checkpoint.mode != DEVELOPMENT
        and not checkpoint.capped
        and checkpoint.live_total_at_end is not None
        and all(progress.done for progress in checkpoint.states.values())
        and len(checkpoint.states) == len(STATES)
        and not discovery_problems(checkpoint)
    )
