from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

from scrapers.sources.c1_bankeauction.constants import MAX_OFFSET, PAGE_SIZE
from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow
from scrapers.sources.c1_bankeauction.price_split import Leaf

# fetch_page(lo_paise, hi_paise, offset) -> one listing page
FetchPage = Callable[[int, int, int], ListingPage]


@dataclass
class LeafResult:
    leaf: Leaf
    rows: list[ListingRow]
    problems: list[str] = field(default_factory=list)

    @property
    def is_complete(self) -> bool:
        return not self.problems


def _reachable(leaf: Leaf) -> int:
    return min(leaf.count, MAX_OFFSET + PAGE_SIZE)


def _collect(leaf: Leaf, fetch_page: FetchPage, rows: dict[str, ListingRow]) -> str | None:
    """Page the leaf from offset 10 (offset 0 came with the probe). Returns a problem or None."""
    first_ids = frozenset(row.event_id for row in leaf.first_rows)
    for offset in range(PAGE_SIZE, _reachable(leaf), PAGE_SIZE):
        page = fetch_page(leaf.lo_paise, leaf.hi_paise, offset)
        if first_ids and page.event_ids == first_ids:
            return f"offset {offset} returned page 1 again"
        for row in page.rows:
            rows.setdefault(row.event_id, row)
    return None


def page_leaf(leaf: Leaf, fetch_page: FetchPage) -> LeafResult:
    rows = {row.event_id: row for row in leaf.first_rows}
    result = LeafResult(leaf=leaf, rows=[])

    wrapped = _collect(leaf, fetch_page, rows)
    if wrapped:
        result.problems.append(wrapped)
    elif len(rows) < _reachable(leaf):
        # Rows can shift while paging; one more pass usually picks up the stragglers.
        wrapped = _collect(leaf, fetch_page, rows)
        if wrapped:
            result.problems.append(wrapped)
        elif len(rows) < _reachable(leaf):
            result.problems.append(
                f"collected {len(rows)} unique auctions, expected {_reachable(leaf)}"
            )

    result.rows = list(rows.values())
    return result
