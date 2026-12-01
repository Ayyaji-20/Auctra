from __future__ import annotations

import pytest

from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow
from scrapers.sources.c1_bankeauction.price_split import (
    DEFAULT_BANDS,
    TOP_PAISE,
    check_bands,
    plan_leaves,
    rupees_to_paise,
    split_range,
)


class FakeSite:
    """Answers first_page(lo, hi) from a list of reserve prices in paise."""

    def __init__(self, prices: list[int]) -> None:
        self.prices = prices
        self.calls: list[tuple[int, int]] = []

    def first_page(self, lo: int, hi: int) -> ListingPage:
        self.calls.append((lo, hi))
        matching = [i for i, price in enumerate(self.prices) if lo <= price <= hi]
        rows = [ListingRow(event_id=str(i), product_id=str(i)) for i in matching[:10]]
        return ListingPage(count=len(matching), rows=rows)


def test_rupees_to_paise():
    assert rupees_to_paise("0") == 0
    assert rupees_to_paise("2000000") == 200000000
    assert rupees_to_paise("2000000.01") == 200000001
    assert rupees_to_paise("41,84,460.50") == 418446050


def test_default_bands_have_no_gaps_or_overlaps():
    check_bands(DEFAULT_BANDS)
    assert DEFAULT_BANDS[-1][1] == TOP_PAISE


def test_rejects_bands_with_a_gap():
    with pytest.raises(ValueError, match="gap"):
        check_bands(((0, 100), (102, 200)))


def test_small_band_is_one_leaf_and_keeps_its_first_rows():
    site = FakeSite([50_00] * 25)
    leaves = split_range(site.first_page, 0, 1_000_000_00)
    assert len(leaves) == 1
    assert leaves[0].count == 25
    assert len(leaves[0].first_rows) == 10


def test_band_over_1000_is_halved_until_every_leaf_fits():
    prices = [i * 100 for i in range(2400)]  # ₹0 to ₹2,399, one auction each
    site = FakeSite(prices)
    leaves = split_range(site.first_page, 0, 1_000_000_00)

    assert sum(leaf.count for leaf in leaves) == 2400
    assert all(leaf.count <= 1000 for leaf in leaves)
    assert not any(leaf.capped for leaf in leaves)


def test_leaves_never_overlap():
    site = FakeSite([i * 100 for i in range(2400)])
    leaves = split_range(site.first_page, 0, 1_000_000_00)
    for left, right in zip(leaves, leaves[1:]):
        assert right.lo_paise == left.hi_paise + 1


def test_more_than_1000_at_one_price_is_capped_and_reported():
    site = FakeSite([5_000_000_00] * 1200)
    plan = plan_leaves(site.first_page, total=1200)

    capped = [leaf for leaf in plan.leaves if leaf.capped]
    assert len(capped) == 1
    assert capped[0].lo_paise == capped[0].hi_paise == 5_000_000_00
    assert not plan.is_complete
    assert "one price" in plan.problems[0]


def test_plan_is_complete_when_leaves_sum_to_the_total():
    prices = [i * 1_000_00 for i in range(1500)]
    site = FakeSite(prices)
    plan = plan_leaves(site.first_page, total=1500)
    assert plan.leaf_total == 1500
    assert plan.is_complete


def test_plan_reports_a_moved_total_instead_of_retrying():
    site = FakeSite([10_00] * 20)
    plan = plan_leaves(site.first_page, total=25)
    assert not plan.is_complete
    assert "sum to 20, total is 25" in plan.problems[0]


def test_plan_tolerates_a_small_drift_from_auctions_closing_between_probes():
    site = FakeSite([10_00] * 20)
    plan = plan_leaves(site.first_page, total=22)
    assert plan.is_complete
