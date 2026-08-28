"""Discovery and pagination tests for BaankNet (issue #8)."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import (
    BaankNetScraper,
    _guard_unseen_discovery_page,
    _next_discovery_page,
    _source_continuation_exhausted,
)
from utils.http_client import HttpResponse

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"


def _load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def _mock_urlopen_response(status: int = 200, body: bytes = b"{}"):
    from unittest.mock import MagicMock

    mock_response = MagicMock()
    mock_response.__enter__ = lambda s: s
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_response.status = status
    mock_response.read.return_value = body
    mock_response.headers = {"Content-Type": "application/json"}
    return mock_response


@pytest.fixture
def discovery_settings() -> Settings:
    # Page size matches the synthetic pagination fixtures (2 hits per page).
    return Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=None,
        baank_net_fetch_detail=False,  # discovery tests isolate pagination (#8)
        _env_file=None,
    )


def test_continuation_exhausted_on_last_page():
    assert _source_continuation_exhausted(
        current_page=2, total_pages=2, hit_count=2, page_size=2
    )


def test_continuation_exhausted_on_empty_hits():
    assert _source_continuation_exhausted(
        current_page=3, total_pages=5, hit_count=0, page_size=2
    )


def test_continuation_exhausted_on_short_page():
    assert _source_continuation_exhausted(
        current_page=2, total_pages=5, hit_count=1, page_size=2
    )


def test_continuation_not_exhausted_on_full_middle_page():
    assert not _source_continuation_exhausted(
        current_page=1, total_pages=2, hit_count=2, page_size=2
    )


def test_parse_discovery_page_from_page1_fixture(discovery_settings):
    scraper = BaankNetScraper(discovery_settings)
    page = scraper._parse_discovery_page(_load_fixture("listing_page1_envelope.json"), 1)

    assert page.current_page == 1
    assert page.total_pages == 2
    assert page.hit_count == 2
    assert not page.continuation_exhausted
    assert [ref.property_detail_id for ref in page.listing_refs] == ["1001", "1002"]
    assert page.listing_refs[0].source_url.endswith("/property-detail/1001")
    assert page.listing_refs[0].discovered_on_page == 1


def test_parse_discovery_page_last_short_page(discovery_settings):
    scraper = BaankNetScraper(discovery_settings)
    page = scraper._parse_discovery_page(_load_fixture("listing_last_short_page.json"), 2)

    assert page.current_page == 2
    assert page.hit_count == 2
    assert page.continuation_exhausted
    assert [ref.property_detail_id for ref in page.listing_refs] == ["2001", "2002"]


def test_parse_discovery_page_empty_past_end(discovery_settings):
    scraper = BaankNetScraper(discovery_settings)
    page = scraper._parse_discovery_page(_load_fixture("listing_empty_past_end.json"), 3)

    assert page.hit_count == 0
    assert page.listing_refs == []
    assert page.continuation_exhausted


def test_parse_discovery_page_rejects_page_mismatch(discovery_settings):
    scraper = BaankNetScraper(discovery_settings)
    body = _load_fixture("listing_page1_envelope.json")

    with pytest.raises(ScrapeError, match="pagination envelope mismatch"):
        scraper._parse_discovery_page(body, requested_page=2)


def test_parse_discovery_page_rejects_missing_pagination_fields(discovery_settings):
    scraper = BaankNetScraper(discovery_settings)
    body = {"data": {"data": []}}

    with pytest.raises(ScrapeError, match="currentPage"):
        scraper._parse_discovery_page(body, requested_page=1)


@patch("utils.http_client.urlopen")
def test_discover_walks_pages_until_source_termination(
    mock_urlopen, discovery_settings, tmp_path
):
    page1 = json.dumps(_load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(_load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = [
        _mock_urlopen_response(body=page1),
        _mock_urlopen_response(body=page2),
    ]

    scraper = BaankNetScraper(discovery_settings)
    scraper.output_file = str(tmp_path / "out.json")

    result = scraper.discover()

    assert mock_urlopen.call_count == 2
    assert result.pages_visited == 2
    assert result.run_state == "complete"
    assert result.is_complete is True
    assert result.stop_reason == "source_termination"
    assert [ref.property_detail_id for ref in result.listing_refs] == [
        "1001",
        "1002",
        "2001",
        "2002",
    ]


@patch("utils.http_client.urlopen")
def test_discover_stops_at_page_limit(mock_urlopen, tmp_path):
    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=1,
        _env_file=None,
    )
    page1 = json.dumps(_load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = _mock_urlopen_response(body=page1)

    scraper = BaankNetScraper(settings)
    scraper.output_file = str(tmp_path / "out.json")

    result = scraper.discover()

    assert mock_urlopen.call_count == 1
    assert result.pages_visited == 1
    assert result.run_state == "limited"
    assert result.is_complete is False
    assert result.stop_reason == "page_limit"
    assert len(result.listing_refs) == 2


@patch("utils.http_client.urlopen")
def test_scrape_writes_discovery_summary(mock_urlopen, discovery_settings, tmp_path):
    page1 = json.dumps(_load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(_load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = [
        _mock_urlopen_response(body=page1),
        _mock_urlopen_response(body=page2),
    ]
    output_path = tmp_path / "baank_net_properties.json"

    scraper = BaankNetScraper(discovery_settings)
    scraper.output_file = str(output_path)
    auctions = scraper.scrape()

    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["runMode"] == "COMPLETE"
    assert payload["runState"] == "complete"
    assert payload["isComplete"] is True
    assert payload["stopReason"] == "source_termination"
    assert payload["pagesVisited"] == 2
    assert payload["pageSize"] == 2
    assert payload["pageLimit"] is None
    assert payload["count"] == 4
    assert payload["durationSeconds"] >= 0
    assert payload["error"] is None
    assert len(payload["listingRefs"]) == 4
    assert payload["listingRefs"][0]["propertyDetailId"] == "1001"
    assert len(auctions) == 4


def test_parse_response_empty_hits_is_not_error(tmp_path):
    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page=3,
        baank_net_page_limit=None,
        _env_file=None,
    )
    scraper = BaankNetScraper(settings)
    scraper.output_file = str(tmp_path / "out.json")
    response = HttpResponse(
        status_code=200,
        text="",
        body=_load_fixture("listing_empty_past_end.json"),
    )

    auctions = scraper.parse_response(response)

    assert auctions == []


def test_guard_unseen_discovery_page_allows_new_page():
    _guard_unseen_discovery_page({1}, 2)


def test_guard_unseen_discovery_page_rejects_repeat():
    with pytest.raises(ScrapeError, match="pagination loop"):
        _guard_unseen_discovery_page({1}, 1)


def test_next_discovery_page_rejects_already_visited():
    with pytest.raises(ScrapeError, match="pagination loop"):
        _next_discovery_page(1, {1, 2})


@patch("scrapers.sources.baank_net._next_discovery_page", return_value=1)
@patch("utils.http_client.urlopen")
def test_discover_fails_on_repeated_page_state(
    mock_urlopen, _mock_next, discovery_settings, tmp_path
):
    page1 = json.dumps(_load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = _mock_urlopen_response(body=page1)
    output_path = tmp_path / "out.json"

    scraper = BaankNetScraper(discovery_settings)
    scraper.output_file = str(output_path)

    with pytest.raises(ScrapeError, match="pagination loop"):
        scraper.discover()

    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["runMode"] == "FAILED"
    assert payload["runState"] == "failed"
    assert payload["isComplete"] is False
    assert payload["stopReason"] == "pagination_loop"
    assert payload["pagesVisited"] == 1
    assert payload["count"] == 2
    assert payload["durationSeconds"] >= 0
    assert "pagination loop" in payload["error"]


@patch("utils.http_client.urlopen")
def test_discover_skips_duplicate_ids_across_pages(
    mock_urlopen, discovery_settings, tmp_path
):
    page1 = _load_fixture("listing_page1_envelope.json")
    page2 = json.loads(json.dumps(page1))
    page2["data"]["currentPage"] = 2
    page2["data"]["totalPages"] = 2
    mock_urlopen.side_effect = [
        _mock_urlopen_response(body=json.dumps(page1).encode()),
        _mock_urlopen_response(body=json.dumps(page2).encode()),
    ]

    scraper = BaankNetScraper(discovery_settings)
    scraper.output_file = str(tmp_path / "out.json")
    result = scraper.discover()

    assert result.pages_visited == 2
    assert [ref.property_detail_id for ref in result.listing_refs] == ["1001", "1002"]


@patch("utils.http_client.urlopen")
def test_scrape_writes_failed_summary_on_http_error(mock_urlopen, tmp_path):
    from io import BytesIO
    from urllib.error import HTTPError as UrllibHTTPError

    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=None,
        http_retries=0,
        _env_file=None,
    )
    fp = BytesIO(b"internal error")
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://baanknet.com/api/v1/property/detail/property-filter",
        code=500,
        msg="Internal Server Error",
        hdrs={},  # type: ignore[arg-type]
        fp=fp,  # type: ignore[arg-type]
    )
    output_path = tmp_path / "out.json"

    scraper = BaankNetScraper(settings)
    scraper.output_file = str(output_path)

    with pytest.raises(ScrapeError, match="HTTP request failed"):
        scraper.scrape()

    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["runMode"] == "FAILED"
    assert payload["runState"] == "failed"
    assert payload["isComplete"] is False
    assert payload["stopReason"] == "transport_error"
    assert payload["pagesVisited"] == 0
    assert payload["count"] == 0
    assert payload["durationSeconds"] >= 0
    assert payload["error"]
