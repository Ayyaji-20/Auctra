"""BaankNet page-local dedupe tests."""

from __future__ import annotations

import json
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.run_state import CrawlRunState
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    urlopen_side_effect_for_scrape,
)


@pytest.fixture
def seen_settings() -> Settings:
    return make_settings()


@pytest.fixture
def seen_source_config() -> BaankNetConfig:
    return make_source_config(page_size=2, max_pages=None)


@patch("utils.http_client.urlopen")
def test_discover_reports_same_page_duplicate_count(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(
        page_size=10,
        max_pages=1,
    )
    page_data = load_fixture("listing_page1_duplicate_hit.json")
    page_data["data"]["totalPages"] = 1
    page_data["data"]["total"] = 3
    body = json.dumps(page_data).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=body)

    scraper = BaankNetScraper(settings, source_config=source_config)
    result = scraper.discover()

    assert result.discovered_count == 2
    assert result.listing_refs == []
    assert result.duplicates_skipped == 1
    assert result.visited_discovery_states == [1]
    assert result.pagination_loop_detected is False
    assert not (tmp_path / "out.json").exists()


@patch("utils.http_client.urlopen")
def test_discover_does_not_dedupe_across_pages(
    mock_urlopen, seen_settings, seen_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = json.loads(json.dumps(page1))
    page2["data"]["currentPage"] = 2
    page2["data"]["totalPages"] = 2
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2)

    scraper = BaankNetScraper(seen_settings, source_config=seen_source_config)
    result = scraper.discover()

    assert result.pages_visited == 2
    assert result.page_hits == 4
    assert result.discovered_count == 2
    assert result.duplicates_skipped == 0
    assert result.visited_discovery_states == [1, 2]


@patch.object(CrawlRunState, "next_discovery_page", return_value=1)
@patch("utils.http_client.urlopen")
def test_discover_marks_pagination_loop_in_memory(
    mock_urlopen, _mock_next, seen_settings, seen_source_config, tmp_path
):
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=page1)

    scraper = BaankNetScraper(seen_settings, source_config=seen_source_config)

    with pytest.raises(ScrapeError, match="pagination loop"):
        scraper.discover()

    discovery = scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "failed"
    assert discovery.stop_reason == "pagination_loop"
    assert discovery.pagination_loop_detected is True
    assert discovery.visited_discovery_states == [1]
    assert discovery.discovered_count == 2
    assert not (tmp_path / "out.json").exists()


@patch("utils.http_client.urlopen")
def test_next_run_revisits_previously_seen_listings(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(
        page_size=10,
        max_pages=1,
    )
    page_data = load_fixture("listing_page1_envelope.json")
    page_data["data"]["totalPages"] = 1
    page_data["data"]["total"] = 2
    body = json.dumps(page_data).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=body)

    first = BaankNetScraper(settings, source_config=source_config)
    first_result = first.discover()

    second = BaankNetScraper(settings, source_config=source_config)
    second_result = second.discover()

    assert first_result.discovered_count == 2
    assert second_result.discovered_count == 2
    assert first_result.duplicates_skipped == 0
    assert second_result.duplicates_skipped == 0


@patch("utils.http_client.urlopen")
def test_duplicate_content_followed_by_new_content_continues_crawl(
    mock_urlopen, seen_settings
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = json.loads(json.dumps(page1))
    page2["data"]["currentPage"] = 2
    page2["data"]["totalPages"] = 3

    page3 = load_fixture("listing_last_short_page.json")
    page3["data"]["currentPage"] = 3
    page3["data"]["totalPages"] = 3

    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2, page3)

    source_config = make_source_config(page_size=2, max_pages=None, repetition_threshold=2)
    scraper = BaankNetScraper(seen_settings, source_config=source_config)
    result = scraper.discover()

    assert result.pages_visited == 3
    assert result.page_hits == 6
    assert result.discovered_count == 4
    assert result.is_complete is True
    assert result.run_state == "complete"


@patch("utils.http_client.urlopen")
def test_repeated_content_indefinitely_stops_safely(
    mock_urlopen, seen_settings
):
    page1 = load_fixture("listing_page1_envelope.json")
    page1["data"]["totalPages"] = 10

    page2 = json.loads(json.dumps(page1))
    page2["data"]["currentPage"] = 2

    page3 = json.loads(json.dumps(page1))
    page3["data"]["currentPage"] = 3

    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(page1, page2, page3)

    source_config = make_source_config(page_size=2, max_pages=None, repetition_threshold=2)
    scraper = BaankNetScraper(seen_settings, source_config=source_config)
    result = scraper.discover()

    assert result.is_complete is False
    assert result.run_state == "partial"
    assert result.stop_reason == "repeated_content"
