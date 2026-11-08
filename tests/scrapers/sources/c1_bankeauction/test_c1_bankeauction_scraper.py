from __future__ import annotations

import logging
from urllib.parse import parse_qs, urlsplit

import pytest
from urllib.parse import urlsplit

from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.config import load_c1_config
from scrapers.sources.c1_bankeauction.mapping import MappingIssue
from scrapers.sources.c1_bankeauction.scraper import C1Scraper
from tests.scrapers.sources.c1_bankeauction.helpers import (
    DETAIL_HTML,
    FAST,
    FakeSite,
    fake_scraper,
    make_row,
)
from utils.http_client import HttpError, HttpResponse

def test_listing_request_is_a_form_post_with_tmpact_0(settings):
    site = FakeSite([make_row(1, 500_000)])
    scraper = fake_scraper(settings, site)

    page = scraper.listing_page(0, 10_000_000_00, 20)

    method, path, form = site.requests[0]
    assert method == "POST"
    assert path.startswith("/home/liveAuctionDatatable//?")
    assert form["iDisplayStart"] == "20"
    assert form["iDisplayLength"] == "10"
    assert page.count == 1


def test_discovers_every_auction_past_the_1000_offset_cap(settings):
    rows = [make_row(i, 1_000 + i * 100) for i in range(1, 1301)]  # 1,300 auctions, all under ₹10 L
    site = FakeSite(rows)
    scraper = fake_scraper(settings, site)

    result = scraper.discover()

    assert result.total == 1300
    assert len(result.rows) == 1300
    assert len({row.event_id for row in result.rows}) == 1300
    assert result.is_complete, result.problems
    assert max(int(form.get("iDisplayStart", 0)) for _, _, form in site.requests) <= 1000
    assert {row.state for row in result.rows} == {"Maharashtra"}  # one state over 1000: price split inside it


def test_development_cap_stops_early_and_reports_incomplete(settings):
    rows = [make_row(i, 100_000 + i) for i in range(1, 60)]
    scraper = fake_scraper(settings, FakeSite(rows))

    result = scraper.discover(limit=10)

    assert len(result.rows) == 10
    assert not result.is_complete
    assert "10-listing cap" in result.problems[-1]


def test_development_cap_stops_paging_once_it_has_enough(settings):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 60)])
    fake_scraper(settings, site).discover(limit=5)

    offsets = [int(form["iDisplayStart"]) for _, _, form in site.requests]
    assert max(offsets) == 0  # the first page of the state was enough; no paging at 60 s each


def test_process_fetches_the_detail_page_and_maps_it(settings):
    site = FakeSite([make_row(241942, 4_184_460, sub="Commerical")])
    scraper = fake_scraper(settings, site)
    [row] = scraper.discover().rows

    auction = scraper.process(row)

    assert site.requests[-1][:2] == ("GET", urlsplit(auction.source_url).path)
    assert auction.source_url.endswith(f"-{241942 + 100000}")
    assert isinstance(auction, AuctionSubmission)
    assert auction.external_id == "241942"
    assert auction.reserve_price == 4_184_460.0
    assert auction.source_url is not None
    assert auction.source_url.endswith(f"-{241942 + 100000}")


def test_process_rejects_a_detail_page_for_another_event(settings):
    site = FakeSite([make_row(5, 500_000)])
    site.get = lambda path, headers=None: HttpResponse(200, DETAIL_HTML)  # always event 241942
    scraper = fake_scraper(settings, site)
    [row] = scraper.discover().rows

    assert isinstance(scraper.process(row), MappingIssue)


def test_http_failure_becomes_a_scrape_error(settings):
    site = FakeSite([])
    site.status_error = HttpError("POST /home/liveAuctionDatatable 403 Forbidden")
    scraper = fake_scraper(settings, site)

    with pytest.raises(ScrapeError):
        scraper.live_total()


def test_html_instead_of_json_becomes_a_scrape_error(settings):
    site = FakeSite([])
    site.post = lambda path, **kwargs: HttpResponse(200, "<h3>Invalid: Unauthorize Access</h3>")
    scraper = fake_scraper(settings, site)

    with pytest.raises(ScrapeError, match="Unexpected listing response"):
        scraper.live_total()


def test_detail_requests_use_detail_pacing(settings):
    site = FakeSite([make_row(7, 500_000)])
    scraper = fake_scraper(settings, site)
    paces: list[str] = []
    original = scraper.rate_limiter.wait

    def record(*, pace, should_stop=None):
        paces.append(pace)
        original(pace=pace, should_stop=should_stop)

    scraper.rate_limiter.wait = record  # type: ignore[method-assign]
    scraper.listing_page(0, 1, 0)
    scraper.fetch_detail("https://www.bankeauctions.com/immovable-flat-pune-100007")
    assert paces == ["listing", "detail"]


def test_sends_an_honest_user_agent(settings):
    assert "auctra-scrapers" in C1Scraper(settings, source_config=FAST).build_headers()["User-Agent"]


def test_queue_name_can_be_overridden(settings, monkeypatch):
    monkeypatch.setenv("C1_BANKEAUCTION_SQS_QUEUE_NAME", "custom-queue")
    from config.settings import Settings

    assert load_c1_config(Settings()).sqs_queue_name == "custom-queue"
    assert load_c1_config(None).sqs_queue_name == "auctra-c1-bankeauction-properties"


def _query(path: str) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(urlsplit(path).query, keep_blank_values=True).items()}


def test_each_row_carries_the_state_it_was_found_under(settings):
    rows = [make_row(i, 100_000 + i) for i in range(1, 6)]
    site = FakeSite(rows, states={"1": "7", "2": "7", "3": "24"})  # the rest stay in Maharashtra (15)
    result = fake_scraper(settings, site).discover()

    states = {row.event_id: row.state for row in result.rows}
    assert states == {
        "1": "Gujarat",
        "2": "Gujarat",
        "3": "Tamil Nadu",
        "4": "Maharashtra",
        "5": "Maharashtra",
    }
    assert result.is_complete, result.problems
    assert result.state_total == result.total == 5


def test_a_state_under_1000_is_paged_without_the_price_split(settings):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 26)])
    fake_scraper(settings, site).discover()

    maharashtra = [_query(path) for _, path, _ in site.requests if _query(path)["state"] == "15"]
    assert len(maharashtra) == 3  # offsets 0, 10, 20
    assert all(q["reservePriceMaxRange"] == "" for q in maharashtra)  # no price bounds


def test_auctions_outside_every_state_are_logged_not_a_problem(settings, caplog):
    site = FakeSite([make_row(1, 100_000), make_row(2, 200_000)], states={"2": "99"})
    with caplog.at_level(logging.WARNING):
        result = fake_scraper(settings, site).discover()

    assert [row.event_id for row in result.rows] == ["1"]
    assert (result.total, result.state_total) == (2, 1)
    assert result.is_complete  # counts drift during a long crawl, so this can't block the run
    assert "States add up to 1 auctions, live total was 2" in caplog.text
