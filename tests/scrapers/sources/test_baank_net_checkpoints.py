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
from scrapers.sources.baank_net import BaankNetScraper, SOURCE_LISTING_PREFIX

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"

SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 2,
    "pageLimit": None,
    "startPage": 1,
}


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
def checkpoint_settings(tmp_path) -> Settings:
    return Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=None,
        baank_net_fetch_detail=False,
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        ingestion_checkpoint_dir=str(tmp_path / "checkpoints"),
        _env_file=None,
    )


def test_scrape_creates_and_finalizes_checkpoint_on_success(
    checkpoint_settings, tmp_path
):
    page1 = _load_fixture("listing_page1_envelope.json")
    page2 = _load_fixture("listing_last_short_page.json")
    responses = [json.dumps(page1).encode(), json.dumps(page2).encode()]

    scraper = BaankNetScraper(checkpoint_settings)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))

    with patch(
        "utils.http_client.urlopen",
        side_effect=[_mock_urlopen_response(body=b) for b in responses],
    ):
        scraper.run()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    assert store.load(run_id) is None
    assert not store.path_for(run_id).exists()


def test_scrape_keeps_checkpoint_when_discovery_fails(
    checkpoint_settings, tmp_path
):
    page1 = _load_fixture("listing_page1_envelope.json")
    bad_page = _load_fixture("listing_empty_past_end.json")
    responses = [json.dumps(page1).encode(), json.dumps(bad_page).encode()]

    scraper = BaankNetScraper(checkpoint_settings)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))

    with patch(
        "utils.http_client.urlopen",
        side_effect=[_mock_urlopen_response(body=b) for b in responses],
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


def test_resume_continues_from_saved_checkpoint(checkpoint_settings, tmp_path):
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))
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

    page2 = _load_fixture("listing_last_short_page.json")
    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(settings)
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(page2).encode()),
    ) as mock_urlopen:
        auctions = scraper.run()

    assert mock_urlopen.call_count == 1
    assert len(auctions) == 2
    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.client_run_id == run_id
    assert scraper.last_batch_run.batch_sequences == [3, 4]
    assert store.load(run_id) is None


def test_resume_rejects_missing_checkpoint(checkpoint_settings):
    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": "missing-run-id"}
    )
    scraper = BaankNetScraper(settings)
    with pytest.raises(ScrapeError, match="no checkpoint"):
        scraper.run()


def test_resume_rejects_corrupt_checkpoint(checkpoint_settings, tmp_path):
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))
    run_id = "corrupt-run"
    store.path_for(run_id).write_text("{bad", encoding="utf-8")

    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(settings)
    with pytest.raises(ScrapeError, match="Cannot resume crawl run"):
        scraper.run()


def test_resume_rejects_incompatible_scope(checkpoint_settings, tmp_path):
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))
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
    scraper = BaankNetScraper(settings)
    with pytest.raises(ScrapeError, match="crawl scope"):
        scraper.run()


def test_scrape_keeps_checkpoint_on_keyboard_interrupt(
    checkpoint_settings, tmp_path
):
    page1 = _load_fixture("listing_page1_envelope.json")
    call_count = 0

    def urlopen_side_effect(*_args, **_kwargs):
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return _mock_urlopen_response(body=json.dumps(page1).encode())
        raise KeyboardInterrupt()

    scraper = BaankNetScraper(checkpoint_settings)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))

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
        Path(checkpoint_settings.ingestion_batch_output_dir)
        / run_id
        / "run-summary.json"
    )
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary["runState"] == "aborted"


def test_resume_replays_same_page_with_original_batch_sequences(
    checkpoint_settings, tmp_path
):
    """When checkpoint was not advanced, resume replays the page from sequence 1."""
    store = LocalFileCheckpointStore(Path(checkpoint_settings.ingestion_checkpoint_dir))
    run_id = "00000000-0000-4000-8000-000000000002"

    page1 = _load_fixture("listing_page1_envelope.json")
    settings = checkpoint_settings.model_copy(
        update={
            "ingestion_resume_client_run_id": run_id,
            "baank_net_page_limit": 1,
        }
    )
    scraper = BaankNetScraper(settings)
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

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(page1).encode()),
    ):
        scraper.run()

    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_sequences == [1, 2]
