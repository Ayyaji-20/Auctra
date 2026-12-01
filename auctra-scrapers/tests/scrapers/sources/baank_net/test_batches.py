"""Issue #6: bounded batch creation during BAANKNET scrape."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.ingestion.v1.conftest import validate_against_schema
from tests.scrapers.sources.baank_net.helpers import (
    LocalOnlySink,
    load_fixture,
    make_scraper,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    urlopen_side_effect_for_scrape,
)


@pytest.fixture
def batch_settings(tmp_path) -> Settings:
    return make_settings(
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
    )


@pytest.fixture
def batch_source_config(tmp_path) -> BaankNetConfig:
    return make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=str(tmp_path / "baank_net"),
    )


def _make_scraper(settings: Settings, source_config: BaankNetConfig) -> BaankNetScraper:
    return BaankNetScraper(settings, source_config=source_config)


def test_scrape_emits_multiple_batches_for_page_larger_than_batch_size(
    batch_settings,
    batch_source_config,
    batch_request_schema,
    tmp_path,
):
    page1 = load_fixture("listing_page1_envelope.json")
    responses = [json.dumps(page1).encode("utf-8")]

    scraper = _make_scraper(batch_settings, batch_source_config)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(*responses),
    ):
        auctions = scraper.scrape()

    assert len(auctions) == 2
    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_count == 2
    assert scraper.last_batch_run.submitted_record_count == 2
    assert scraper.last_batch_run.batch_sequences == [1, 2]

    run_dir = scraper.batch_output_dir / scraper.last_batch_run.client_run_id
    batch_files = sorted(run_dir.glob("batch-*.json"))
    assert len(batch_files) == 2

    first = json.loads(batch_files[0].read_text(encoding="utf-8"))
    second = json.loads(batch_files[1].read_text(encoding="utf-8"))
    assert first["recordCount"] == 1
    assert second["recordCount"] == 1
    validate_against_schema(first["request"], batch_request_schema)
    validate_against_schema(second["request"], batch_request_schema)

    summary = json.loads((run_dir / "run-summary.json").read_text(encoding="utf-8"))
    assert summary["batchCount"] == 2
    assert summary["submittedRecordCount"] == 2
    assert summary["runState"] == "partial"

    checkpoint_path = (
        Path(batch_source_config.output_dir)
        / "checkpoints"
        / f"{scraper.last_batch_run.client_run_id}.json"
    )
    checkpoint = json.loads(checkpoint_path.read_text(encoding="utf-8"))
    assert checkpoint["clientRunId"] == scraper.last_batch_run.client_run_id
    assert checkpoint["lastAcceptedBatchSequence"] == 2
    assert checkpoint["status"] == "completed"
    assert checkpoint["submittedRecordCount"] == 2
    assert checkpoint["discoveredCount"] == 2
    assert "endedAt" in checkpoint


def test_scrape_with_zero_auctions_writes_no_batch_files_and_is_not_complete(tmp_path):
    empty_page = load_fixture("listing_empty_past_end.json")
    empty_page["data"]["currentPage"] = 1
    empty_page["data"]["totalPages"] = 0
    empty_page["data"]["total"] = 0
    empty_page["data"]["data"] = []
    settings = Settings(
        scraper_request_delay_seconds=0.01,
        ingestion_batch_size=10,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
    )
    source_config = make_source_config(
        page_size=10,
        output_dir=str(tmp_path / "baank_net"),
    )
    scraper = BaankNetScraper(settings, source_config=source_config)

    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=json.dumps(empty_page).encode("utf-8")),
    ):
        auctions = scraper.scrape()

    assert auctions == []
    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_count == 0
    assert scraper.last_batch_run.run_state == "partial"
    assert scraper.last_discovery.is_complete is False
    assert scraper.last_discovery.stop_reason == "nothing_discovered"
    run_dir = scraper.batch_output_dir / scraper.last_batch_run.client_run_id
    assert list(run_dir.glob("batch-*.json")) == []
    summary = json.loads((run_dir / "run-summary.json").read_text(encoding="utf-8"))
    assert summary["batchCount"] == 0
    assert summary["runState"] == "partial"


def test_scrape_with_unexpected_empty_page_with_nonzero_total_stops_incomplete(tmp_path):
    anomalous_page = load_fixture("listing_empty_past_end.json")
    anomalous_page["data"]["currentPage"] = 1
    anomalous_page["data"]["totalPages"] = 1
    anomalous_page["data"]["total"] = 12
    anomalous_page["data"]["data"] = []
    settings = Settings(
        scraper_request_delay_seconds=0.01,
        ingestion_batch_size=10,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
    )
    source_config = make_source_config(
        page_size=10,
        output_dir=str(tmp_path / "baank_net"),
    )
    scraper = BaankNetScraper(settings, source_config=source_config)

    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=json.dumps(anomalous_page).encode("utf-8")),
    ):
        with pytest.raises(ScrapeError, match="Persistent anomaly"):
            scraper.scrape()


def test_batch_size_respects_source_override_and_contract_cap():
    scraper = make_scraper(
        app_settings=make_settings(ingestion_batch_size=10),
        source_config=make_source_config(batch_size=250),
    )
    assert scraper._effective_batch_size(LocalOnlySink()) == 100

    scraper = make_scraper(app_settings=make_settings(ingestion_batch_size=10))
    assert scraper._effective_batch_size(LocalOnlySink()) == 10


def test_scrape_writes_run_summary_on_discovery_failure(tmp_path):
    page1 = load_fixture("listing_page1_envelope.json")
    bad_page = load_fixture("listing_empty_past_end.json")
    settings = Settings(
        scraper_request_delay_seconds=0.01,
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
    )
    source_config = make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=str(tmp_path / "baank_net"),
    )
    scraper = BaankNetScraper(settings, source_config=source_config)
    responses = [
        json.dumps(page1).encode("utf-8"),
        json.dumps(bad_page).encode("utf-8"),
    ]
    side_effect = urlopen_side_effect_for_scrape(responses[0]) + [
        mock_urlopen_response(body=responses[1])
    ]

    with patch(
        "utils.http_client.urlopen",
        side_effect=side_effect,
    ):
        with pytest.raises(ScrapeError, match="pagination envelope mismatch"):
            scraper.scrape()

    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_count == 2
    assert scraper.last_batch_run.run_state == "failed"
    assert scraper.last_batch_run.error is not None

    run_dir = scraper.batch_output_dir / scraper.last_batch_run.client_run_id
    assert len(list(run_dir.glob("batch-*.json"))) == 2
    summary = json.loads((run_dir / "run-summary.json").read_text(encoding="utf-8"))
    assert summary["runState"] == "failed"
    assert summary["batchCount"] == 2
    assert summary["error"] is not None
