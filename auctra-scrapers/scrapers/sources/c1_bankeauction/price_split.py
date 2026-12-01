from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation

from scrapers.sources.c1_bankeauction.constants import MAX_LEAF_COUNT
from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow

# ₹10,00,00,00,00,000 in paise. An empty maximum returns 0 results, so always send one.
TOP_PAISE = 10_000_000_000_000 * 100

DEFAULT_BANDS: tuple[tuple[int, int], ...] = (
    (0, 1_000_000_00),                       # up to ₹10 L
    (1_000_000_01, 2_500_000_00),            # ₹10 L – ₹25 L
    (2_500_000_01, 5_000_000_00),            # ₹25 L – ₹50 L
    (5_000_000_01, 10_000_000_00),           # ₹50 L – ₹1 Cr
    (10_000_000_01, 50_000_000_00),          # ₹1 Cr – ₹5 Cr
    (50_000_000_01, TOP_PAISE),              # ₹5 Cr and above
)

# first_page(lo_paise, hi_paise) -> the offset-0 page of that price range
FirstPage = Callable[[int, int], ListingPage]


def rupees_to_paise(value: str) -> int:
    try:
        amount = Decimal(value.replace(",", "").strip())
    except InvalidOperation as exc:
        raise ValueError(f"not a rupee amount: {value!r}") from exc
    return int((amount * 100).to_integral_value())


@dataclass
class Leaf:
    lo_paise: int
    hi_paise: int
    count: int
    first_rows: list[ListingRow] = field(default_factory=list)
    capped: bool = False


@dataclass
class SplitPlan:
    total: int
    leaves: list[Leaf]
    problems: list[str] = field(default_factory=list)

    @property
    def leaf_total(self) -> int:
        return sum(leaf.count for leaf in self.leaves)

    @property
    def is_complete(self) -> bool:
        return not self.problems


def split_range(first_page: FirstPage, lo_paise: int, hi_paise: int) -> list[Leaf]:
    """Halve the range until every part has at most MAX_LEAF_COUNT auctions."""
    page = first_page(lo_paise, hi_paise)
    if page.count <= MAX_LEAF_COUNT:
        return [Leaf(lo_paise, hi_paise, page.count, page.rows)]
    if lo_paise == hi_paise:
        return [Leaf(lo_paise, hi_paise, page.count, page.rows, capped=True)]
    mid = (lo_paise + hi_paise) // 2
    return split_range(first_page, lo_paise, mid) + split_range(
        first_page, mid + 1, hi_paise
    )


def check_bands(bands: tuple[tuple[int, int], ...]) -> None:
    """Bands must start at 0 and be contiguous in paise, with no gaps or overlaps."""
    if not bands or bands[0][0] != 0:
        raise ValueError("price bands must start at 0")
    for (lo, hi), (next_lo, _) in zip(bands, bands[1:]):
        if lo > hi:
            raise ValueError(f"band {lo}..{hi} is reversed")
        if next_lo != hi + 1:
            raise ValueError(f"bands leave a gap or overlap after {hi}")
    if bands[-1][0] > bands[-1][1]:
        raise ValueError("last band is reversed")


def plan_leaves(
    first_page: FirstPage,
    total: int,
    bands: tuple[tuple[int, int], ...] = DEFAULT_BANDS,
) -> SplitPlan:
    check_bands(bands)
    leaves: list[Leaf] = []
    for lo, hi in bands:
        leaves.extend(split_range(first_page, lo, hi))

    plan = SplitPlan(total=total, leaves=leaves)
    for leaf in leaves:
        if leaf.capped:
            plan.problems.append(
                f"{leaf.count} auctions at one price ({leaf.lo_paise} paise); "
                "only the first 1000 are reachable"
            )
    if not within_tolerance(plan.leaf_total - total, total, floor=2):
        plan.problems.append(
            f"leaf counts sum to {plan.leaf_total}, total is {total}"
        )
    return plan


def within_tolerance(difference: int, total: int, *, floor: int) -> bool:
    """Auctions open and close between probes, so small count drifts are expected."""
    return abs(difference) <= max(floor, total // 100)
