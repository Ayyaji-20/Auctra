"""Discovery and pagination tests for BaankNet (issue #8)."""

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.mapping.json_guards import source_continuation_exhausted
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    urlopen_side_effect_for_scrape,
)
from utils.http_client import HttpResponse


@pytest.fixture
def discovery_settings() -> Settings:
    return make_settings()


@pytest.fixture
def discovery_source_config() -> BaankNetConfig:
    return make_source_config(page_size=2, max_pages=None)


def test_continuation_exhausted_on_last_page():
    assert source_continuation_exhausted(
        current_page=2, total_pages=2, hit_count=2, page_size=2
    )


def test_continuation_exhausted_on_empty_hits():
    assert source_continuation_exhausted(
        current_page=3, total_pages=5, hit_count=0, page_size=2
    )


def test_continuation_exhausted_on_short_page():
    assert source_continuation_exhausted(
        current_page=2, total_pages=5, hit_count=1, page_size=2
    )


def test_continuation_not_exhausted_on_full_middle_page():
    assert not source_continuation_exhausted(
        current_page=1, total_pages=2, hit_count=2, page_size=2
    )


def test_parse_discovery_page_from_page1_fixture(discovery_settings, discovery_source_config):
    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_page1_envelope.json"), 1)

    assert page.current_page == 1
    assert page.total_pages == 2
    assert page.hit_count == 2
    assert not page.continuation_exhausted
    assert [ref.property_detail_id for ref in page.listing_refs] == ["1001", "1002"]
    from scrapers.sources.baank_net.urls import source_detail_url

    assert page.listing_refs[0].source_url == source_detail_url(1001)
    assert page.listing_refs[0].discovered_on_page == 1


def test_parse_discovery_page_last_short_page(discovery_settings, discovery_source_config):
    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_last_short_page.json"), 2)

    assert page.current_page == 2
    assert page.hit_count == 2
    assert page.continuation_exhausted
    assert [ref.property_detail_id for ref in page.listing_refs] == ["2001", "2002"]


def test_parse_discovery_page_empty_past_end(discovery_settings, discovery_source_config):
    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_empty_past_end.json"), 3)

    assert page.hit_count == 0
    assert page.listing_refs == []
    assert page.continuation_exhausted


def test_parse_discovery_page_rejects_page_mismatch(discovery_settings, discovery_source_config):
    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    body = load_fixture("listing_page1_envelope.json")

    with pytest.raises(ScrapeError, match="pagination envelope mismatch"):
        scraper._parse_discovery_page(body, requested_page=2)


def test_parse_discovery_page_rejects_missing_pagination_fields(discovery_settings, discovery_source_config):
    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    body = {"data": {"data": []}}

    with pytest.raises(ScrapeError, match="currentPage"):
        scraper._parse_discovery_page(body, requested_page=1)


@patch("utils.http_client.urlopen")
def test_discover_walks_pages_until_source_termination(
    mock_urlopen, discovery_settings, discovery_source_config, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = [
        mock_urlopen_response(body=page1),
        mock_urlopen_response(body=page2),
    ]

    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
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
def test_discover_stops_at_max_pages(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(page_size=2, max_pages=1)
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=page1)

    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.output_file = str(tmp_path / "out.json")

    result = scraper.discover()

    assert mock_urlopen.call_count == 1
    assert result.pages_visited == 1
    assert result.run_state == "limited"
    assert result.is_complete is False
    assert result.stop_reason == "page_limit"
    assert result.max_pages == 1
    assert result.end_page is None
    assert len(result.listing_refs) == 2


@patch("utils.http_client.urlopen")
def test_discover_stops_at_end_page(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(start_page=1, page_size=2, end_page=1)
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = [
        mock_urlopen_response(body=page1),
        mock_urlopen_response(body=page2),
    ]

    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.output_file = str(tmp_path / "out.json")

    result = scraper.discover()

    assert mock_urlopen.call_count == 1
    assert result.end_page == 1
    assert result.run_state == "limited"
    assert result.stop_reason == "page_limit"


@patch("utils.http_client.urlopen")
def test_discover_stops_at_end_page_spanning_multiple_pages(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(start_page=1, page_size=2, end_page=2)
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = [
        mock_urlopen_response(body=page1),
        mock_urlopen_response(body=page2),
    ]

    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.output_file = str(tmp_path / "out.json")

    result = scraper.discover()

    assert mock_urlopen.call_count == 2
    assert result.pages_visited == 2
    assert result.end_page == 2
    assert result.run_state == "limited"
    assert result.stop_reason == "page_limit"


@patch("utils.http_client.urlopen")
def test_scrape_writes_discovery_summary(
    mock_urlopen, discovery_settings, discovery_source_config, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2)
    output_path = tmp_path / "baank_net_properties.json"

    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    scraper.output_file = str(output_path)
    auctions = scraper.scrape()

    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["runMode"] == "COMPLETE"
    assert payload["runState"] == "complete"
    assert payload["isComplete"] is True
    assert payload["stopReason"] == "source_termination"
    assert payload["pagesVisited"] == 2
    assert payload["pageSize"] == 2
    assert payload["maxPages"] is None
    assert payload["endPage"] is None
    assert payload["count"] == 4
    assert payload["durationSeconds"] >= 0
    assert payload["error"] is None
    assert payload["duplicatesSkipped"] == 0
    assert payload["visitedDiscoveryStates"] == [1, 2]
    assert payload["paginationLoopDetected"] is False
    assert len(payload["listingRefs"]) == 4
    assert payload["listingRefs"][0]["propertyDetailId"] == "1001"
    assert payload["listingRefs"][0]["recordKey"] == "BAANKNET:1001"
    assert payload["uniqueDiscoveredCount"] == 4
    assert "properties" not in payload
    assert not (Path(discovery_source_config.output_dir) / "listings").exists()
    assert not (Path(discovery_source_config.output_dir) / "processed").exists()
    assert len(auctions) == 4


def test_parse_response_empty_hits_is_not_error(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(
        page_size=2,
        start_page=3,
        max_pages=None,
    )
    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.output_file = str(tmp_path / "out.json")
    response = HttpResponse(
        status_code=200,
        text="",
        body=load_fixture("listing_empty_past_end.json"),
    )

    auctions = scraper.parse_response(response)

    assert auctions == []


@patch("utils.http_client.urlopen")
def test_scrape_writes_failed_summary_on_http_error(mock_urlopen, tmp_path):
    from io import BytesIO
    from urllib.error import HTTPError as UrllibHTTPError

    settings = Settings(
        scraper_request_delay_seconds=0.01,
        http_retries=0,
        _env_file=None,
    )
    source_config = make_source_config(
        page_size=2,
        max_pages=None,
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

    scraper = BaankNetScraper(settings, source_config=source_config)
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
