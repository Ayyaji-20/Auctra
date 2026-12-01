from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

from scrapers.sources.c1_bankeauction.constants import MAX_OFFSET, PAGE_SIZE
from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow
from scrapers.sources.c1_bankeauction.price_split import Leaf

# fetch_page(lo_paise, hi_paise, offset) -> one listing page
FetchPage = Callable[[int, int, int], ListingPage]
# on_page(pass_no, next_offset, new_rows): called after every fetched page, so a caller can
# record the rows and save where to resume.
OnPage = Callable[[int, int, list[ListingRow]], None]


@dataclass
class LeafProgress:
    """Where a leaf walk stands; enough to resume it after a restart."""

    first_ids: frozenset[str]
    seen_ids: set[str] = field(default_factory=set)
    pass_no: int = 1
    next_offset: int = PAGE_SIZE
    malformed: int = 0


@dataclass
class LeafResult:
    leaf: Leaf
    rows: list[ListingRow]
    problems: list[str] = field(default_factory=list)

    @property
    def is_complete(self) -> bool:
        return not self.problems


def reachable(leaf: Leaf) -> int:
    return min(leaf.count, MAX_OFFSET + PAGE_SIZE)


def _walk(
    leaf: Leaf,
    fetch_page: FetchPage,
    progress: LeafProgress,
    rows: list[ListingRow],
    on_page: OnPage | None,
) -> str | None:
    """Page the leaf from progress.next_offset. Returns a problem or None."""
    for offset in range(progress.next_offset, reachable(leaf), PAGE_SIZE):
        page = fetch_page(leaf.lo_paise, leaf.hi_paise, offset)
        if progress.first_ids and page.event_ids == progress.first_ids:
            return f"offset {offset} returned page 1 again"
        progress.malformed += page.malformed_count
        new_rows = [row for row in page.rows if row.event_id not in progress.seen_ids]
        progress.seen_ids.update(row.event_id for row in new_rows)
        rows.extend(new_rows)
        progress.next_offset = offset + PAGE_SIZE
        if on_page is not None:
            on_page(progress.pass_no, progress.next_offset, new_rows)
    return None


def page_leaf(
    leaf: Leaf,
    fetch_page: FetchPage,
    *,
    progress: LeafProgress | None = None,
    on_page: OnPage | None = None,
) -> LeafResult:
    """Page one leaf, starting from progress (resume) or from offset 10 after the probe.

    Rows can shift while paging, so a short leaf gets one more pass. Malformed rows are a
    problem on their own: another pass can't fix them.
    """
    rows: list[ListingRow] = []
    if progress is None:
        progress = LeafProgress(first_ids=frozenset(row.event_id for row in leaf.first_rows))
        rows.extend(row for row in leaf.first_rows if row.event_id not in progress.seen_ids)
        progress.seen_ids.update(row.event_id for row in leaf.first_rows)
    result = LeafResult(leaf=leaf, rows=rows)

    wrapped = _walk(leaf, fetch_page, progress, rows, on_page)
    if wrapped:
        result.problems.append(wrapped)
    elif progress.malformed:
        result.problems.append(f"{progress.malformed} malformed rows")
    elif len(progress.seen_ids) < reachable(leaf):
        if progress.pass_no == 1:
            progress.pass_no, progress.next_offset = 2, PAGE_SIZE
            wrapped = _walk(leaf, fetch_page, progress, rows, on_page)
        if wrapped:
            result.problems.append(wrapped)
        elif len(progress.seen_ids) < reachable(leaf):
            result.problems.append(
                f"collected {len(progress.seen_ids)} unique auctions, expected {reachable(leaf)}"
            )
    return result
