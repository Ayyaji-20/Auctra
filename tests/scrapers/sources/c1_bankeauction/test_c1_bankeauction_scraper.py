from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest

from models.auction import AuctionSubmission
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.config import C1Config, load_c1_config
from scrapers.sources.c1_bankeauction.mapping import MappingIssue
from scrapers.sources.c1_bankeauction.scraper import C1Scraper
from utils.http_client import HttpError, HttpResponse

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "c1_bankeauction"
COLUMNS = json.loads((FIXTURES / "listing_page.json").read_text(encoding="utf-8"))["sColumns"]
DETAIL_HTML = (FIXTURES / "detail_normal.html").read_text(encoding="utf-8")
FAST = C1Config(
    listing_request_delay_seconds=0.001,
    detail_request_delay_seconds=0.001,
    jitter_min_seconds=0,
    jitter_max_seconds=0,
)


def _row(event_id: int, price_rupees: int, category: str = "Immovable", sub: str = "Land") -> list:
    return [
        "/logo.png", str(event_id), "Test Bank", "Plot No. 1, Test Nagar", "Pune",
        "16 Oct 2026", f"{price_rupees}.00", "1000.00", "SARFAESI", "--",
        str(event_id + 100000), "0", category, sub, "0",
    ]


class FakeSite:
    """Behaves like the live list: 10 per page, inclusive price bounds, offsets past 1000 wrap to page 1."""

    def __init__(self, rows: list[list]) -> None:
        self.rows = rows
        self.requests: list[tuple[str, str, dict]] = []
        self.status_error: HttpError | None = None

    def post(self, path, *, body=None, form_data=None, headers=None) -> HttpResponse:
        self.requests.append(("POST", path, dict(form_data or {})))
        if self.status_error:
            raise self.status_error
        query = {k: v[0] for k, v in parse_qs(urlsplit(path).query, keep_blank_values=True).items()}
        assert query["tmpAct"] == "0"
        low = float(query["reservePriceMinRange"])
        high = float(query["reservePriceMaxRange"]) if query["reservePriceMaxRange"] else None
        if high is None and low > 0:
            matching = []  # an empty max with a real min returns nothing
        else:
            matching = [r for r in self.rows if low <= float(r[6]) <= (high if high is not None else float("inf"))]
        offset = int((form_data or {}).get("iDisplayStart", 0))
        if offset > 1000:
            offset = 0
        body = {
            "sEcho": 1,
            "iTotalRecords": str(len(matching)),
            "iTotalDisplayRecords": str(len(matching)),
            "aaData": matching[offset : offset + 10],
            "sColumns": COLUMNS,
        }
        return HttpResponse(status_code=200, text=json.dumps(body))

    def get(self, path, *, headers=None) -> HttpResponse:
        self.requests.append(("GET", path, {}))
        product_id = int(path.rsplit("/", 1)[-1])
        return HttpResponse(status_code=200, text=DETAIL_HTML.replace("241942", str(product_id - 100000)))


def _scraper(settings, site: FakeSite, config: C1Config = FAST) -> C1Scraper:
    scraper = C1Scraper(settings, source_config=config)
    scraper.http = site  # type: ignore[assignment]
    return scraper


def test_listing_request_is_a_form_post_with_tmpact_0(settings):
    site = FakeSite([_row(1, 500_000)])
    scraper = _scraper(settings, site)

    page = scraper.listing_page(0, 10_000_000_00, 20)

    method, path, form = site.requests[0]
    assert method == "POST"
    assert path.startswith("/home/liveAuctionDatatable//?")
    assert form["iDisplayStart"] == "20"
    assert form["iDisplayLength"] == "10"
    assert page.count == 1


def test_discovers_every_auction_past_the_1000_offset_cap(settings):
    rows = [_row(i, 1_000 + i * 100) for i in range(1, 1301)]  # 1,300 auctions, all under ₹10 L
    site = FakeSite(rows)
    scraper = _scraper(settings, site)

    result = scraper.discover()

    assert result.total == 1300
    assert len(result.rows) == 1300
    assert len({row.event_id for row in result.rows}) == 1300
    assert result.is_complete, result.problems
    assert max(int(form.get("iDisplayStart", 0)) for _, _, form in site.requests) <= 1000


def test_development_cap_stops_early_and_reports_incomplete(settings):
    rows = [_row(i, 100_000 + i) for i in range(1, 60)]
    scraper = _scraper(settings, FakeSite(rows))

    result = scraper.discover(limit=10)

    assert len(result.rows) == 10
    assert not result.is_complete
    assert "10-listing cap" in result.problems[-1]


def test_process_fetches_the_detail_page_and_maps_it(settings):
    site = FakeSite([_row(241942, 4_184_460, sub="Commerical")])
    scraper = _scraper(settings, site)
    [row] = scraper.discover().rows

    auction = scraper.process(row)

    assert site.requests[-1][:2] == ("GET", f"/property/detail/{241942 + 100000}")
    assert isinstance(auction, AuctionSubmission)
    assert auction.external_id == "241942"
    assert auction.reserve_price == 4_184_460.0
    assert auction.source_url.endswith(f"-{241942 + 100000}")


def test_process_rejects_a_detail_page_for_another_event(settings):
    site = FakeSite([_row(5, 500_000)])
    site.get = lambda path, headers=None: HttpResponse(200, DETAIL_HTML)  # always event 241942
    scraper = _scraper(settings, site)
    [row] = scraper.discover().rows

    assert isinstance(scraper.process(row), MappingIssue)


def test_http_failure_becomes_a_scrape_error(settings):
    site = FakeSite([])
    site.status_error = HttpError("POST /home/liveAuctionDatatable 403 Forbidden")
    scraper = _scraper(settings, site)

    with pytest.raises(ScrapeError):
        scraper.live_total()


def test_html_instead_of_json_becomes_a_scrape_error(settings):
    site = FakeSite([])
    site.post = lambda path, **kwargs: HttpResponse(200, "<h3>Invalid: Unauthorize Access</h3>")
    scraper = _scraper(settings, site)

    with pytest.raises(ScrapeError, match="Unexpected listing response"):
        scraper.live_total()


def test_detail_requests_use_detail_pacing(settings):
    site = FakeSite([_row(7, 500_000)])
    scraper = _scraper(settings, site)
    paces: list[str] = []
    original = scraper.rate_limiter.tiered.wait  # type: ignore[attr-defined]

    def record(*, pace, should_stop=None):
        paces.append(pace)
        original(pace=pace, should_stop=should_stop)

    scraper.rate_limiter.tiered.wait = record  # type: ignore[attr-defined]
    scraper.listing_page(0, 1, 0)
    scraper.fetch_detail("100007")
    assert paces == ["listing", "detail"]


def test_sends_an_honest_user_agent(settings):
    assert "auctra-scrapers" in C1Scraper(settings, source_config=FAST).build_headers()["User-Agent"]


def test_queue_name_can_be_overridden(settings, monkeypatch):
    monkeypatch.setenv("C1_BANKEAUCTION_SQS_QUEUE_NAME", "custom-queue")
    from config.settings import Settings

    assert load_c1_config(Settings()).sqs_queue_name == "custom-queue"
    assert load_c1_config(None).sqs_queue_name == "auctra-c1-bankeauction-properties"
