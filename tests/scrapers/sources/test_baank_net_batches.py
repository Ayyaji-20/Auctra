"""Issue #6: bounded batch creation during BAANKNET scrape."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetScraper
from tests.ingestion.v1.conftest import validate_against_schema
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
def batch_settings(tmp_path) -> Settings:
    return Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=1,
        baank_net_fetch_detail=False,
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
    )


def test_scrape_emits_multiple_batches_for_page_larger_than_batch_size(
    batch_settings,
    batch_request_schema,
    tmp_path,
):
    page1 = _load_fixture("listing_page1_envelope.json")
    responses = [json.dumps(page1).encode("utf-8")]

    scraper = BaankNetScraper(batch_settings)
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=[_mock_urlopen_response(body=b) for b in responses],
    ):
        auctions = scraper.run()

    assert len(auctions) == 2
    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_count == 2
    assert scraper.last_batch_run.submitted_record_count == 2
    assert scraper.last_batch_run.batch_sequences == [1, 2]

    run_dir = Path(batch_settings.ingestion_batch_output_dir) / scraper.last_batch_run.client_run_id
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


def test_scrape_with_zero_auctions_writes_no_batch_files(tmp_path):
    empty_page = _load_fixture("listing_empty_past_end.json")
    empty_page["data"]["currentPage"] = 1
    empty_page["data"]["totalPages"] = 1
    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=10,
        baank_net_page_limit=1,
        baank_net_fetch_detail=False,
        ingestion_batch_size=10,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
    )
    scraper = BaankNetScraper(settings)
    scraper.output_file = str(tmp_path / "out.json")

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(empty_page).encode("utf-8")),
    ):
        auctions = scraper.run()

    assert auctions == []
    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_count == 0
    assert scraper.last_batch_run.run_state == "complete"
    run_dir = Path(settings.ingestion_batch_output_dir) / scraper.last_batch_run.client_run_id
    assert list(run_dir.glob("batch-*.json")) == []
    summary = json.loads((run_dir / "run-summary.json").read_text(encoding="utf-8"))
    assert summary["batchCount"] == 0
    assert summary["runState"] == "complete"


def test_batch_size_respects_per_scraper_override_and_contract_cap(monkeypatch):
    monkeypatch.setenv("BAANK_NET_BATCH_SIZE", "250")
    settings = Settings(_env_file=None)
    assert settings.get_batch_size("baank_net") == 100

    monkeypatch.delenv("BAANK_NET_BATCH_SIZE", raising=False)
    settings = Settings(ingestion_batch_size=10, _env_file=None)
    assert settings.get_batch_size("baank_net") == 10


def test_scrape_writes_run_summary_on_discovery_failure(tmp_path):
    page1 = _load_fixture("listing_page1_envelope.json")
    bad_page = _load_fixture("listing_empty_past_end.json")
    settings = Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=2,
        baank_net_page_limit=None,
        baank_net_fetch_detail=False,
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
    )
    scraper = BaankNetScraper(settings)
    scraper.output_file = str(tmp_path / "out.json")
    responses = [
        json.dumps(page1).encode("utf-8"),
        json.dumps(bad_page).encode("utf-8"),
    ]

    with patch(
        "utils.http_client.urlopen",
        side_effect=[_mock_urlopen_response(body=b) for b in responses],
    ):
        with pytest.raises(ScrapeError, match="pagination envelope mismatch"):
            scraper.run()

    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_count == 2
    assert scraper.last_batch_run.run_state == "failed"
    assert scraper.last_batch_run.error is not None

    run_dir = Path(settings.ingestion_batch_output_dir) / scraper.last_batch_run.client_run_id
    assert len(list(run_dir.glob("batch-*.json"))) == 2
    summary = json.loads((run_dir / "run-summary.json").read_text(encoding="utf-8"))
    assert summary["runState"] == "failed"
    assert summary["batchCount"] == 2
    assert summary["error"] is not None
