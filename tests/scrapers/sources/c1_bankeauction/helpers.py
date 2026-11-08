"""Offline fake of the C1 Bankeauctions site, shared by the C1 tests."""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from scrapers.sources.c1_bankeauction.config import C1Config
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


def make_row(event_id: int, price_rupees: int, category: str = "Immovable", sub: str = "Land") -> list:
    return [
        "/logo.png", str(event_id), "Test Bank", "Plot No. 1, Test Nagar", "Pune",
        "16 Oct 2026", f"{price_rupees}.00", "1000.00", "SARFAESI", "--",
        str(event_id + 100000), "0", category, sub, "0",
    ]


class FakeSite:
    """Behaves like the live list: 10 per page, inclusive price bounds, a state filter,
    offsets past 1000 wrap to page 1. Rows are in Maharashtra (15) unless `states` says otherwise."""

    def __init__(self, rows: list[list], states: dict[str, str] | None = None) -> None:
        self.rows = rows
        self.states = states or {}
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
        if query["state"] != "null":
            matching = [r for r in matching if self.states.get(r[1], "15") == query["state"]]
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
        product_id = int(path.rsplit("-", 1)[-1])
        return HttpResponse(status_code=200, text=DETAIL_HTML.replace("241942", str(product_id - 100000)))


def fake_scraper(settings, site: FakeSite, config: C1Config = FAST) -> C1Scraper:
    scraper = C1Scraper(settings, source_config=config)
    scraper.http = site  # type: ignore[assignment]
    return scraper
