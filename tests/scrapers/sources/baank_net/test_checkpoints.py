"""Issue #10: durable crawl checkpoints and safe resume for BAANKNET scrape."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.checkpoint import CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    urlopen_side_effect_for_scrape,
)

SCOPE = {
    "pageSize": 2,
    "startPage": 1,
}


@pytest.fixture
def checkpoint_settings(tmp_path) -> Settings:
    return make_settings(
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        ingestion_checkpoint_dir=str(tmp_path / "checkpoints"),
    )


@pytest.fixture
def checkpoint_source_config(tmp_path) -> BaankNetConfig:
    return make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=str(tmp_path / "baank_net"),
    )


def test_scrape_creates_and_finalizes_checkpoint_on_success(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = load_fixture("listing_last_short_page.json")
    responses = [json.dumps(page1).encode(), json.dumps(page2).encode()]

    scraper = BaankNetScraper(checkpoint_settings, source_config=checkpoint_source_config)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(*responses),
    ):
        scraper.run()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    finalized = store.load(run_id)
    assert finalized is not None
    assert finalized.status == "completed"
    assert store.path_for(run_id).exists()


def test_scrape_keeps_checkpoint_when_discovery_fails(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    bad_page = load_fixture("listing_empty_past_end.json")
    responses = [json.dumps(page1).encode(), json.dumps(bad_page).encode()]
    side_effect = urlopen_side_effect_for_scrape(responses[0]) + [
        mock_urlopen_response(body=responses[1])
    ]

    scraper = BaankNetScraper(checkpoint_settings, source_config=checkpoint_source_config)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=side_effect,
    ):
        with pytest.raises(ScrapeError, match="pagination envelope mismatch"):
            scraper.run()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    checkpoint = store.load(run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2
    assert checkpoint.last_accepted_batch_sequence == 2
    discovery = json.loads(
        Path(scraper.output_file).read_text(encoding="utf-8")
    )
    assert discovery["runState"] == "failed"
    assert discovery["isComplete"] is False
    assert discovery["pagesVisited"] == 1
    assert discovery["count"] == 2


def test_resume_continues_from_saved_checkpoint(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    store = LocalFileCheckpointStore(
        Path(checkpoint_source_config.output_dir) / "checkpoints"
    )
    run_id = "00000000-0000-4000-8000-000000000001"
    store.save(
        CrawlCheckpoint(
            client_run_id=run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope=SCOPE,
            next_page=2,
            last_completed_page=1,
            last_accepted_batch_sequence=2,
            contract_version=CONTRACT_VERSION,
            status="active",
            updated_at="2026-08-30T00:00:00+00:00",
        )
    )

    page2 = load_fixture("listing_last_short_page.json")
    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(settings, source_config=checkpoint_source_config)
    scraper.output_file = str(tmp_path / "discovery.json")

    page2_body = json.dumps(page2).encode()
    side_effect = urlopen_side_effect_for_scrape(page2_body)

    with patch(
        "utils.http_client.urlopen",
        side_effect=side_effect,
    ) as mock_urlopen:
        auctions = scraper.run()

    assert mock_urlopen.call_count == len(side_effect)
    assert len(auctions) == 2
    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.client_run_id == run_id
    assert scraper.last_batch_run.batch_sequences == [3, 4]
    finalized = store.load(run_id)
    assert finalized is not None
    assert finalized.status == "completed"


def test_resume_rejects_missing_checkpoint(
    checkpoint_settings, checkpoint_source_config
):
    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": "missing-run-id"}
    )
    scraper = BaankNetScraper(settings, source_config=checkpoint_source_config)
    with pytest.raises(ScrapeError, match="no checkpoint"):
        scraper.run()


def test_resume_rejects_corrupt_checkpoint(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    store = LocalFileCheckpointStore(
        Path(checkpoint_source_config.output_dir) / "checkpoints"
    )
    run_id = "corrupt-run"
    store.path_for(run_id).write_text("{bad", encoding="utf-8")

    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(settings, source_config=checkpoint_source_config)
    with pytest.raises(ScrapeError, match="Cannot resume crawl run"):
        scraper.run()


def test_resume_rejects_incompatible_scope(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    store = LocalFileCheckpointStore(
        Path(checkpoint_source_config.output_dir) / "checkpoints"
    )
    run_id = "scope-mismatch-run"
    store.save(
        CrawlCheckpoint.new_run(
            client_run_id=run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope={**SCOPE, "cityId": 9999},
            start_page=2,
            contract_version=CONTRACT_VERSION,
        )
    )

    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(settings, source_config=checkpoint_source_config)
    with pytest.raises(ScrapeError, match="crawl scope"):
        scraper.run()


def test_scrape_keeps_checkpoint_on_keyboard_interrupt(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page1_body = json.dumps(page1).encode()
    listing_responses = urlopen_side_effect_for_scrape(page1_body)
    call_count = 0

    def urlopen_side_effect(*_args, **_kwargs):
        nonlocal call_count
        call_count += 1
        if call_count <= len(listing_responses):
            return listing_responses[call_count - 1]
        raise KeyboardInterrupt()

    scraper = BaankNetScraper(checkpoint_settings, source_config=checkpoint_source_config)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(
        Path(checkpoint_source_config.output_dir) / "checkpoints"
    )

    with patch("utils.http_client.urlopen", side_effect=urlopen_side_effect):
        with pytest.raises(KeyboardInterrupt):
            scraper.scrape()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    assert scraper.last_batch_run.run_state == "aborted"
    checkpoint = store.load(run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2
    assert checkpoint.last_accepted_batch_sequence == 2

    summary_path = (
        scraper.batch_output_dir
        / run_id
        / "run-summary.json"
    )
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary["runState"] == "aborted"
    discovery = json.loads(
        Path(scraper.output_file).read_text(encoding="utf-8")
    )
    assert discovery["runState"] == "aborted"
    assert discovery["runMode"] == "ABORTED"
    assert discovery["isComplete"] is False
    assert discovery["pagesVisited"] == 1
    assert discovery["count"] == 2


def test_resume_accumulates_discovery_json_count(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = load_fixture("listing_last_short_page.json")
    output_file = tmp_path / "discovery.json"

    page1_body = json.dumps(page1).encode()
    listing_responses = urlopen_side_effect_for_scrape(page1_body)
    call_count = 0

    def urlopen_side_effect(*_args, **_kwargs):
        nonlocal call_count
        call_count += 1
        if call_count <= len(listing_responses):
            return listing_responses[call_count - 1]
        raise KeyboardInterrupt()

    scraper = BaankNetScraper(checkpoint_settings, source_config=checkpoint_source_config)
    scraper.output_file = str(output_file)

    with patch("utils.http_client.urlopen", side_effect=urlopen_side_effect):
        with pytest.raises(KeyboardInterrupt):
            scraper.scrape()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    interrupted = json.loads(output_file.read_text(encoding="utf-8"))
    assert interrupted["count"] == 2
    assert interrupted["clientRunId"] == run_id

    resume_settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    resume_scraper = BaankNetScraper(
        resume_settings, source_config=checkpoint_source_config
    )
    resume_scraper.output_file = str(output_file)

    page2_body = json.dumps(page2).encode()
    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(page2_body),
    ):
        resume_scraper.run()

    merged = json.loads(output_file.read_text(encoding="utf-8"))
    assert merged["count"] == 4
    assert len(merged["listingRefs"]) == 4
    assert "properties" not in merged
    assert merged["clientRunId"] == run_id
    assert merged["pagesVisited"] == 2


def test_resume_replays_same_page_with_original_batch_sequences(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    """When checkpoint was not advanced, resume replays the page from sequence 1."""
    store = LocalFileCheckpointStore(
        Path(checkpoint_source_config.output_dir) / "checkpoints"
    )
    run_id = "00000000-0000-4000-8000-000000000002"

    page1 = load_fixture("listing_page1_envelope.json")
    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=checkpoint_source_config.output_dir,
    )
    scraper = BaankNetScraper(settings, source_config=source_config)
    store.save(
        CrawlCheckpoint(
            client_run_id=run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope=scraper._batch_crawl_scope(),
            next_page=1,
            last_completed_page=None,
            last_accepted_batch_sequence=0,
            contract_version=CONTRACT_VERSION,
            status="active",
            updated_at="2026-08-30T00:00:00+00:00",
        )
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    page1_body = json.dumps(page1).encode()
    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(page1_body),
    ):
        scraper.run()

    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_sequences == [1, 2]
