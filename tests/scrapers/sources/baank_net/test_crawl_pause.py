"""A runtime-policy pause must read as an incomplete run, never as a failure."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from scrapers.base.exceptions import CrawlPausedError
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
)


@pytest.fixture
def paused_scraper(tmp_path) -> BaankNetScraper:
    settings = make_settings(
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
    )
    source_config = make_source_config(
        page_size=2,
        max_pages=None,
        fetch_detail=False,
        output_dir=str(tmp_path / "baank_net"),
    )
    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.output_file = str(tmp_path / "out.json")
    return scraper


def _scrape_until_paused(scraper: BaankNetScraper) -> None:
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode("utf-8")
    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=page1),
    ):
        with pytest.raises(CrawlPausedError):
            scraper.scrape(should_continue=lambda: False)


def test_pause_marks_discovery_limited_not_failed(paused_scraper):
    _scrape_until_paused(paused_scraper)

    discovery = paused_scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "limited"
    assert discovery.is_complete is False
    assert discovery.stop_reason == "paused_by_policy"
    assert discovery.error is None

    summary = json.loads(
        Path(paused_scraper.output_file).read_text(encoding="utf-8")
    )
    assert summary["runMode"] == "LIMITED"
    assert summary["error"] is None


def test_pause_reports_partial_run_without_error(paused_scraper):
    _scrape_until_paused(paused_scraper)

    batch_run = paused_scraper.last_batch_run
    assert batch_run is not None
    assert batch_run.run_state == "partial"
    assert batch_run.error is None
    assert batch_run.is_complete is False


def test_pause_keeps_checkpoint_active_for_resume(paused_scraper):
    _scrape_until_paused(paused_scraper)

    batch_run = paused_scraper.last_batch_run
    assert batch_run is not None
    store = LocalFileCheckpointStore(paused_scraper.checkpoint_dir)
    checkpoint = store.load(batch_run.client_run_id)

    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2
