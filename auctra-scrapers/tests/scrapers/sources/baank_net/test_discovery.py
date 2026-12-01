"""Discovery and pagination tests for BaankNet (issue #8)."""

import json
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.mapping.json_guards import source_continuation_exhausted
from scrapers.sources.baank_net.urls import source_detail_url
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
        current_page=2, total_pages=2, hit_count=2, total=10
    )


def test_continuation_exhausted_on_empty_hits():
    assert source_continuation_exhausted(
        current_page=3, total_pages=5, hit_count=0, total=10
    )


def test_continuation_not_exhausted_on_short_page():
    assert not source_continuation_exhausted(
        current_page=2, total_pages=5, hit_count=1, total=10
    )


def test_continuation_not_exhausted_on_full_middle_page():
    assert not source_continuation_exhausted(
        current_page=1, total_pages=2, hit_count=2, total=10
    )


def test_parse_discovery_page_from_page1_fixture(discovery_settings, discovery_source_config):
    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_page1_envelope.json"), 1)

    assert page.current_page == 1
    assert page.total_pages == 2
    assert page.hit_count == 2
    assert not page.continuation_exhausted
    assert [ref.property_detail_id for ref in page.listing_refs] == ["1001", "1002"]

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

    result = scraper.discover()

    assert mock_urlopen.call_count == 2
    assert result.pages_visited == 2
    assert result.run_state == "complete"
    assert result.is_complete is True
    assert result.stop_reason == "source_termination"
    assert result.discovered_count == 4
    assert result.listing_refs == []


@patch("utils.http_client.urlopen")
def test_discover_short_of_source_total_is_incomplete(
    mock_urlopen, discovery_settings, discovery_source_config
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = load_fixture("listing_last_short_page.json")
    for page in (page1, page2):
        page["data"]["total"] = 5
    mock_urlopen.side_effect = [
        mock_urlopen_response(body=json.dumps(page1).encode()),
        mock_urlopen_response(body=json.dumps(page2).encode()),
    ]

    result = BaankNetScraper(discovery_settings, source_config=discovery_source_config).discover()

    assert result.discovered_count == 4
    assert result.is_complete is False
    assert result.run_state == "partial"
    assert result.stop_reason == "short_of_source_total"


@patch("utils.http_client.urlopen")
def test_discover_from_later_start_page_is_never_complete(mock_urlopen, discovery_settings):
    page2 = load_fixture("listing_last_short_page.json")
    page2["data"]["total"] = 2
    mock_urlopen.side_effect = [mock_urlopen_response(body=json.dumps(page2).encode())]
    source_config = make_source_config(page_size=2, max_pages=None, start_page=2)

    result = BaankNetScraper(discovery_settings, source_config=source_config).discover()

    assert result.pages_visited == 1
    assert result.is_complete is False
    assert result.run_state == "limited"


@patch("utils.http_client.urlopen")
def test_discover_stops_at_max_pages(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(page_size=2, max_pages=1)
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=page1)

    scraper = BaankNetScraper(settings, source_config=source_config)

    result = scraper.discover()

    assert mock_urlopen.call_count == 1
    assert result.pages_visited == 1
    assert result.run_state == "limited"
    assert result.is_complete is False
    assert result.stop_reason == "page_limit"
    assert result.max_pages == 1
    assert result.end_page is None
    assert result.discovered_count == 2
    assert result.listing_refs == []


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

    result = scraper.discover()

    assert mock_urlopen.call_count == 2
    assert result.pages_visited == 2
    assert result.end_page == 2
    assert result.run_state == "limited"
    assert result.stop_reason == "page_limit"


@patch("utils.http_client.urlopen")
def test_scrape_keeps_discovery_metadata_in_memory_without_catalogue_file(
    mock_urlopen, discovery_settings, discovery_source_config, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2)

    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    auctions = scraper.scrape()

    discovery = scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "complete"
    assert discovery.is_complete is True
    assert discovery.stop_reason == "source_termination"
    assert discovery.pages_visited == 2
    assert discovery.discovered_count == 4
    assert discovery.listing_refs == []
    assert discovery.duplicates_skipped == 0
    assert discovery.visited_discovery_states == [1, 2]
    assert not (Path(discovery_source_config.output_dir) / "discoveries").exists()
    assert len(auctions) == 4


def test_parse_response_empty_hits_is_not_error(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(
        page_size=2,
        start_page=3,
        max_pages=None,
    )
    scraper = BaankNetScraper(settings, source_config=source_config)
    response = HttpResponse(
        status_code=200,
        text="",
        body=load_fixture("listing_empty_past_end.json"),
    )

    auctions = scraper.parse_response(response)

    assert auctions == []


@patch("utils.http_client.urlopen")
def test_scrape_keeps_failed_discovery_in_memory_on_http_error(mock_urlopen):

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

    scraper = BaankNetScraper(settings, source_config=source_config)

    with pytest.raises(ScrapeError, match="HTTP request failed"):
        scraper.scrape()

    discovery = scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "failed"
    assert discovery.is_complete is False
    assert discovery.stop_reason == "transport_error"
    assert discovery.pages_visited == 0
    assert discovery.discovered_count == 0
    assert discovery.duration_seconds >= 0
    assert discovery.error


@patch("utils.http_client.urlopen")
def test_discovery_metrics_separate_page_hits_unique_ids_and_enqueued_ids(
    mock_urlopen, discovery_settings, discovery_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    # page2 has 1 overlapping property ("1000") and 1 new property ("9999")
    page2 = {
        "status": 200,
        "message": "success",
        "data": {
            "total": 3,
            "totalPages": 2,
            "currentPage": 2,
            "pageSize": 2,
            "data": [
                {
                    "_id": "1001",
                    "_source": {
                        "propertyDetailId": 1001,
                        "propertyTitle": "Overlap Property",
                    },
                },
                {
                    "_id": "9999",
                    "_source": {
                        "propertyDetailId": 9999,
                        "propertyTitle": "Brand New Property",
                    },
                },
            ],
        },
    }
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2)

    scraper = BaankNetScraper(discovery_settings, source_config=discovery_source_config)
    result = scraper.discover()

    assert result.pages_visited == 2
    # page1 had 2 hits, page2 had 2 hits -> total 4 hits
    assert result.page_hits == 4
    # page1 had 2 unique IDs (1000, 1001), page2 had 1 new unique ID (9999) -> 3 unique
    assert result.discovered_count == 3
    assert result.enqueued_count == 0


@patch("utils.http_client.urlopen")
def test_scrape_inline_memory_retention_disabled(
    mock_urlopen, discovery_settings, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2)

    source_config = make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=str(tmp_path / "baank_net"),
        retain_inline_submissions=False,
    )
    scraper = BaankNetScraper(discovery_settings, source_config=source_config)
    auctions = scraper.scrape()

    # Memory retention is disabled; returned list is empty
    assert len(auctions) == 0
    assert len(scraper._drained_auctions) == 0
    assert scraper.last_discovery is not None
    assert scraper.last_discovery.discovered_count == 4
    assert scraper.last_discovery.page_hits == 4


@patch("utils.http_client.urlopen")
def test_scrape_inline_memory_retention_capped(
    mock_urlopen, discovery_settings, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2)

    source_config = make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=str(tmp_path / "baank_net"),
        max_inline_submissions=2,
    )
    scraper = BaankNetScraper(discovery_settings, source_config=source_config)
    auctions = scraper.scrape()

    # Memory retention is capped at 2
    assert len(auctions) == 2
    assert len(scraper._drained_auctions) == 0
    assert scraper.last_discovery is not None
    assert scraper.last_discovery.discovered_count == 4
    assert scraper.last_discovery.page_hits == 4
