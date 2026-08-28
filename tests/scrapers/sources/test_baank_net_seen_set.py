"""BaankNet seen-set integration tests (issue #9)."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.run_state import CrawlRunState
from scrapers.sources.baank_net import BaankNetScraper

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
def seen_settings() -> Settings:
    return Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=None,
        baank_net_fetch_detail=False,
        _env_file=None,
    )


@patch("utils.http_client.urlopen")
def test_discover_reports_same_page_duplicate_count(
    mock_urlopen, tmp_path
):
    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=10,
        baank_net_page_limit=1,
        baank_net_fetch_detail=False,
        _env_file=None,
    )
    body = json.dumps(_load_fixture("listing_page1_duplicate_hit.json")).encode()
    mock_urlopen.return_value = _mock_urlopen_response(body=body)

    scraper = BaankNetScraper(settings)
    scraper.output_file = str(tmp_path / "out.json")
    result = scraper.discover()
    scraper.save_discovery_summary(result)

    assert [ref.property_detail_id for ref in result.listing_refs] == ["1001", "1002"]
    assert result.duplicates_skipped == 1
    assert result.visited_discovery_states == [1]
    assert result.pagination_loop_detected is False

    payload = json.loads((tmp_path / "out.json").read_text(encoding="utf-8"))
    assert payload["duplicatesSkipped"] == 1
    assert payload["visitedDiscoveryStates"] == [1]
    assert payload["paginationLoopDetected"] is False


@patch("utils.http_client.urlopen")
def test_discover_reports_cross_page_duplicate_count(
    mock_urlopen, seen_settings, tmp_path
):
    page1 = _load_fixture("listing_page1_envelope.json")
    page2 = json.loads(json.dumps(page1))
    page2["data"]["currentPage"] = 2
    page2["data"]["totalPages"] = 2
    mock_urlopen.side_effect = [
        _mock_urlopen_response(body=json.dumps(page1).encode()),
        _mock_urlopen_response(body=json.dumps(page2).encode()),
    ]

    scraper = BaankNetScraper(seen_settings)
    scraper.output_file = str(tmp_path / "out.json")
    result = scraper.discover()

    assert result.pages_visited == 2
    assert [ref.property_detail_id for ref in result.listing_refs] == ["1001", "1002"]
    assert result.duplicates_skipped == 2
    assert result.visited_discovery_states == [1, 2]


@patch.object(CrawlRunState, "next_discovery_page", return_value=1)
@patch("utils.http_client.urlopen")
def test_discover_marks_pagination_loop_in_summary(
    mock_urlopen, _mock_next, seen_settings, tmp_path
):
    page1 = json.dumps(_load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = _mock_urlopen_response(body=page1)

    scraper = BaankNetScraper(seen_settings)
    scraper.output_file = str(tmp_path / "out.json")

    with pytest.raises(ScrapeError, match="pagination loop"):
        scraper.discover()

    payload = json.loads((tmp_path / "out.json").read_text(encoding="utf-8"))
    assert payload["runMode"] == "FAILED"
    assert payload["runState"] == "failed"
    assert payload["stopReason"] == "pagination_loop"
    assert payload["paginationLoopDetected"] is True
    assert payload["visitedDiscoveryStates"] == [1]
    assert payload["count"] == 2


@patch("utils.http_client.urlopen")
def test_next_run_revisits_previously_seen_listings(mock_urlopen, tmp_path):
    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=10,
        baank_net_page_limit=1,
        baank_net_fetch_detail=False,
        _env_file=None,
    )
    body = json.dumps(_load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = _mock_urlopen_response(body=body)

    first = BaankNetScraper(settings)
    first.output_file = str(tmp_path / "first.json")
    first_result = first.discover()

    second = BaankNetScraper(settings)
    second.output_file = str(tmp_path / "second.json")
    second_result = second.discover()

    assert [ref.property_detail_id for ref in first_result.listing_refs] == [
        "1001",
        "1002",
    ]
    assert [ref.property_detail_id for ref in second_result.listing_refs] == [
        "1001",
        "1002",
    ]
    assert first_result.duplicates_skipped == 0
    assert second_result.duplicates_skipped == 0
