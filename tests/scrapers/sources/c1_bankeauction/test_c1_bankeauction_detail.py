from __future__ import annotations

from pathlib import Path

from scrapers.sources.c1_bankeauction.detail import parse_detail_page
from scrapers.sources.c1_bankeauction.urls import absolute_url, canonical_detail_url, detail_fetch_url

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "c1_bankeauction"


def _read(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def test_reads_every_label_and_value():
    page = parse_detail_page(_read("detail_normal.html"))

    assert page.event_id == "241942"
    assert page.fields["Event Type"] == "SARFAESI"
    assert page.fields["Event Branch"] == "HDB Financial Services Limited, Lower Parel, Mumbai - BO"
    assert page.fields["Reserve Price"] == "41,84,460.00"
    assert page.fields["Auction Start Date and Time"] == "19 Oct 2026 10:30"
    assert page.fields["Auction End Date and Time"] == "19 Oct 2026 16:00"
    assert page.fields["Date of Inspection of Property (From)"] == "Not available"


def test_keeps_the_nit_link():
    page = parse_detail_page(_read("detail_normal.html"))
    links = page.links["View NIT Documents"]
    assert links == ["/public/uploads/event_auction/ce03b0e584a219c1b534ca856f169d19.zip"]


def test_multi_lot_page_is_one_event():
    page = parse_detail_page(_read("detail_multi_lot.html"))
    assert page.event_id == "241347"
    assert "Lot No. 45" in page.fields["Property Description"]


def test_not_found_page_has_no_event():
    page = parse_detail_page(_read("detail_not_found.html"))
    assert page.event_id is None
    assert page.fields == {}


def test_canonical_url_matches_the_sites_own_link():
    assert (
        canonical_detail_url("Immovable", "Commerical", "Bhavnagar", "240756")
        == "https://www.bankeauctions.com/immovable-commerical-bhavnagar-240756"
    )
    assert (
        canonical_detail_url("Immovable and Movable", "Plot", "Navi Mumbai (W)", "1")
        == "https://www.bankeauctions.com/immovable-and-movable-plot-navi-mumbai-w-1"
    )


def test_fetch_and_absolute_urls():
    assert detail_fetch_url("240756") == "https://www.bankeauctions.com/property/detail/240756"
    assert absolute_url("/public/uploads/x.zip") == "https://www.bankeauctions.com/public/uploads/x.zip"
