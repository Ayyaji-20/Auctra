"""Discovery OOM/memory contract: page-local progress, no discoveries catalogue."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetScraper
from scrapers.sources.baank_net.run.lifecycle import on_page_accepted, on_page_listings
from scrapers.sources.baank_net.work_queue.errors import WorkQueueError
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    urlopen_side_effect_for_scrape,
)


@patch("utils.http_client.urlopen")
def test_discover_does_not_write_discoveries_catalogue(mock_urlopen, tmp_path):
    settings = make_settings()
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=str(tmp_path / "baank_net"),
    )
    body = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=body)

    scraper = BaankNetScraper(settings, source_config=source_config)
    result = scraper.discover()

    assert result.discovered_count == 2
    assert result.listing_refs == []
    assert result.raw_properties == []
    discoveries = tmp_path / "baank_net" / "discoveries"
    assert not discoveries.exists() or not any(discoveries.glob("*.json"))


@patch("utils.http_client.urlopen")
def test_progress_does_not_retain_prior_page_listing_refs(mock_urlopen):
    settings = make_settings()
    source_config = make_source_config(page_size=2, max_pages=None)
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    page2 = json.dumps(load_fixture("listing_last_short_page.json")).encode()
    mock_urlopen.side_effect = [
        mock_urlopen_response(body=page1),
        mock_urlopen_response(body=page2),
    ]

    scraper = BaankNetScraper(settings, source_config=source_config)
    page_counts: list[int] = []

    def on_page(refs, page):
        del page
        page_counts.append(len(refs))
        assert scraper.last_discovery is not None
        assert scraper.last_discovery.listing_refs == []

    result = scraper.discover(on_page_listings=on_page)

    assert result.discovered_count == 4
    assert result.listing_refs == []
    assert page_counts == [2, 2]


@patch("utils.http_client.urlopen")
def test_failed_enqueue_does_not_advance_checkpoint(mock_urlopen, tmp_path):
    settings = make_settings()
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=str(tmp_path / "baank_net"),
    )
    body = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=body)

    scraper = BaankNetScraper(settings, source_config=source_config)
    store = LocalFileCheckpointStore(Path(source_config.output_dir) / "checkpoints")
    identity = scraper._resolve_run_identity(store)
    scraper._active_client_run_id = identity.client_run_id
    scraper.last_checkpoint = store.load(identity.client_run_id)
    assert scraper.last_checkpoint is not None
    before = scraper.last_checkpoint

    queue = MagicMock()
    queue.enqueue_many.side_effect = WorkQueueError("enqueue failed")

    from datetime import datetime, timezone

    from scrapers.sources.baank_net.run.context import CrawlRunContext

    ctx = CrawlRunContext(
        checkpoint_store=store,
        identity=identity,
        batch_sink=MagicMock(),
        batch_buffer=MagicMock(),
        handoff=MagicMock(),
        observed_at=datetime.now(timezone.utc),
        work_queue=queue,
        drain_queue=False,
    )

    with pytest.raises(WorkQueueError, match="enqueue failed"):
        scraper.discover(
            start_page=identity.start_page,
            on_page_listings=on_page_listings(scraper, ctx, []),
            on_page_accepted=on_page_accepted(scraper, ctx, None, []),
        )

    after = store.load(identity.client_run_id)
    assert after is not None
    assert after.next_page == before.next_page
    assert after.last_completed_page == before.last_completed_page
    assert after.discovered_count == before.discovered_count


@patch("utils.http_client.urlopen")
def test_successful_enqueue_advances_checkpoint_discovered_count(
    mock_urlopen, tmp_path
):
    settings = make_settings()
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=str(tmp_path / "baank_net"),
    )
    body = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    mock_urlopen.side_effect = urlopen_side_effect_for_scrape(body)

    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.scrape()

    store = LocalFileCheckpointStore(Path(source_config.output_dir) / "checkpoints")
    assert scraper.last_batch_run is not None
    checkpoint = store.load(scraper.last_batch_run.client_run_id)
    assert checkpoint is not None
    assert checkpoint.discovered_count == 2
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2
