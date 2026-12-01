from __future__ import annotations

from scrapers.sources.c1_bankeauction.listing import ListingPage, ListingRow
from scrapers.sources.c1_bankeauction.paging import page_leaf
from scrapers.sources.c1_bankeauction.price_split import Leaf


def _rows(ids: list[str]) -> list[ListingRow]:
    return [ListingRow(event_id=i, product_id=i) for i in ids]


class FakeLeafSite:
    """Serves a leaf's auctions 10 at a time, like the live table."""

    def __init__(self, ids: list[str]) -> None:
        self.ids = ids
        self.offsets: list[int] = []

    def fetch_page(self, lo: int, hi: int, offset: int) -> ListingPage:
        self.offsets.append(offset)
        return ListingPage(count=len(self.ids), rows=_rows(self.ids[offset : offset + 10]))

    def leaf(self) -> Leaf:
        return Leaf(0, 100, len(self.ids), _rows(self.ids[:10]))


def test_pages_from_offset_10_and_stops_at_the_count():
    site = FakeLeafSite([str(i) for i in range(27)])
    result = page_leaf(site.leaf(), site.fetch_page)

    assert site.offsets == [10, 20]
    assert len(result.rows) == 27
    assert result.is_complete


def test_a_page_that_repeats_page_1_is_a_wrap():
    ids = [str(i) for i in range(30)]
    site = FakeLeafSite(ids)

    def wrapping(lo: int, hi: int, offset: int) -> ListingPage:
        if offset == 20:
            return ListingPage(count=30, rows=_rows(ids[:10]))
        return site.fetch_page(lo, hi, offset)

    result = page_leaf(site.leaf(), wrapping)
    assert not result.is_complete
    assert "returned page 1 again" in result.problems[0]


def test_a_shifted_row_is_deduplicated_and_recovered_on_the_second_pass():
    ids = [str(i) for i in range(25)]
    site = FakeLeafSite(ids)
    first_pass = {"done": False}

    def shifting(lo: int, hi: int, offset: int) -> ListingPage:
        # On the first pass, a removal shifts rows: offset 10 repeats id "9" and drops "10".
        if not first_pass["done"] and offset == 10:
            return ListingPage(count=25, rows=_rows(["9"] + ids[11:20]))
        if offset == 20:
            first_pass["done"] = True
        return site.fetch_page(lo, hi, offset)

    result = page_leaf(site.leaf(), shifting)
    assert len(result.rows) == 25
    assert result.is_complete


def test_still_short_after_the_second_pass_is_reported():
    ids = [str(i) for i in range(25)]
    site = FakeLeafSite(ids)

    def missing_one(lo: int, hi: int, offset: int) -> ListingPage:
        page = site.fetch_page(lo, hi, offset)
        page.rows = [row for row in page.rows if row.event_id != "15"]
        return page

    result = page_leaf(site.leaf(), missing_one)
    assert len(result.rows) == 24
    assert "expected 25" in result.problems[0]


def test_a_capped_leaf_never_asks_past_offset_1000():
    site = FakeLeafSite([str(i) for i in range(1200)])
    leaf = Leaf(5, 5, 1200, _rows(site.ids[:10]), capped=True)
    page_leaf(leaf, site.fetch_page)
    assert max(site.offsets) == 1000


def test_real_past_end_response_trips_the_wrap_guard():
    from pathlib import Path

    from scrapers.sources.c1_bankeauction.listing import parse_listing_response

    fixtures = Path(__file__).resolve().parents[3] / "fixtures" / "c1_bankeauction"
    page_1 = parse_listing_response((fixtures / "listing_wide_page1.json").read_text(encoding="utf-8"))
    past_end = parse_listing_response((fixtures / "listing_past_end.json").read_text(encoding="utf-8"))
    assert past_end.event_ids == page_1.event_ids

    leaf = Leaf(0, 1, 30, page_1.rows)
    result = page_leaf(leaf, lambda lo, hi, offset: past_end)
    assert "returned page 1 again" in result.problems[0]
