from __future__ import annotations

import json
from pathlib import Path

import pytest

from scrapers.sources.c1_bankeauction.listing import (
    ListingFormatError,
    listing_form,
    listing_query,
    parse_listing_response,
)

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "c1_bankeauction"


def _listing_text() -> str:
    return (FIXTURES / "listing_page.json").read_text(encoding="utf-8")


def test_reads_rows_by_column_name():
    page = parse_listing_response(json.loads(_listing_text()))

    assert page.count == 1272
    assert len(page.rows) == 10
    assert page.malformed_count == 0
    first = page.rows[1]
    assert first.event_id == "241942"
    assert first.product_id == "240756"
    assert first.bank_name == "HDB Financial Services Limited"
    assert first.city == "Bhavnagar"
    assert first.reserve_price == "4184460.00"
    assert first.emd_amount == "418446.00"
    assert first.event_type == "SARFAESI"
    assert first.category == "Immovable"
    assert first.sub_category == "Commerical"


def test_accepts_the_body_as_text_because_the_server_says_text_html():
    page = parse_listing_response(_listing_text())
    assert len(page.rows) == 10


def test_keeps_the_full_multi_lot_description():
    page = parse_listing_response(_listing_text())
    multi = next(row for row in page.rows if row.event_id == "241347")
    assert "LOT No : 1" in (multi.description or "")
    assert "Lot No. 45" in (multi.description or "")


def test_single_row_state_fixture():
    text = (FIXTURES / "listing_state_small.json").read_text(encoding="utf-8")
    page = parse_listing_response(text)
    assert page.count == 1
    assert [row.event_id for row in page.rows] == ["242619"]


def test_still_reads_rows_when_the_site_reorders_columns():
    body = json.loads(_listing_text())
    names = body["sColumns"].split(",")
    order = list(reversed(range(len(names))))
    body["sColumns"] = ",".join(names[i] for i in order)
    body["aaData"] = [[row[i] for i in order] for row in body["aaData"]]

    first = parse_listing_response(body).rows[1]
    assert first.event_id == "241942"
    assert first.product_id == "240756"
    assert first.reserve_price == "4184460.00"


def test_fails_when_a_column_disappears():
    body = json.loads(_listing_text())
    body["sColumns"] = body["sColumns"].replace("a.productID", "a.renamed")
    with pytest.raises(ListingFormatError, match="a.productID"):
        parse_listing_response(body)


def test_fails_on_html_instead_of_json():
    with pytest.raises(ListingFormatError):
        parse_listing_response("<h3>Invalid: Unauthorize Access</h3>")


def test_skips_rows_without_an_event_id():
    body = json.loads(_listing_text())
    body["aaData"][0][1] = ""
    body["aaData"][1] = ["too", "short"]
    page = parse_listing_response(body)
    assert len(page.rows) == 8
    assert page.malformed_count == 2


def test_request_uses_tmpact_0_and_explicit_price_bounds():
    query = listing_query(0, 200000001)
    assert query["tmpAct"] == "0"
    assert query["reservePriceMinRange"] == "0.00"
    assert query["reservePriceMaxRange"] == "2000000.01"
    assert listing_form(20)["iDisplayStart"] == "20"
    assert listing_form(20)["iDisplayLength"] == "10"
