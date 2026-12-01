from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sinks.in_memory import InMemoryBatchSink

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"


def _load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def _mock_urlopen_response(status: int = 200, body: bytes = b"{}"):

    mock_response = MagicMock()
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_response.status = status
    def enter_response(*_args):
        # Each urlopen context represents a fresh response, even when this fake is reused.
        mock_response.read.side_effect = BytesIO(body).read
        return mock_response

    mock_response.read.side_effect = BytesIO(body).read
    mock_response.__enter__ = enter_response
    mock_response.headers = {"Content-Type": "application/json"}
    return mock_response


def test_injected_in_memory_sink_receives_batches_without_filesystem(tmp_path):
    page1 = _load_fixture("listing_page1_envelope.json")
    sink = InMemoryBatchSink()
    settings = Settings(
        scraper_request_delay_seconds=0.01,
        ingestion_batch_size=1,
        _env_file=None,
    )
    source_config = BaankNetConfig(
        page_size=2,
        max_pages=1,
        listing_request_delay_seconds=0.01,
        detail_request_delay_seconds=0.01,
        jitter_min_seconds=0.0,
        jitter_max_seconds=0.0,
    )
    scraper = BaankNetScraper(
        settings,
        source_config=source_config,
        batch_sink_factory=lambda _client_run_id: sink,
    )

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(page1).encode("utf-8")),
    ):
        scraper.scrape()

    assert len(sink.batches) == 2
    assert sink.batches[0][1].sequence == 1
    assert sink.batches[1][1].sequence == 2
    assert len(sink.summaries) == 1
    assert sink.summaries[0].batch_count == 2
    assert sink.summaries[0].run_state == "partial"


def test_in_memory_sink_returns_batch_accept_result():

    sink = InMemoryBatchSink()
    meta = BatchMeta(
        client_run_id="run-mem",
        source_name="BAANKNET",
        scope={},
        sequence=1,
        record_count=1,
        idempotency_key="run-mem:0001",
        batch_id="run-mem:0001",
    )
    batch = {
        "contractVersion": "1.0",
        "batchId": "run-mem:0001",
        "sequence": 1,
        "records": [{"recordKey": "BAANKNET:123"}],
    }

    result = sink.accept_batch(batch, meta=meta)
    assert result.sequence == 1
    assert result.created is True
    assert result.is_replay is False
    assert result.valid_count == 1
    assert result.invalid_count == 0
    assert len(result.results) == 1
    assert result.results[0].record_key == "BAANKNET:123"
    assert result.results[0].status == "VALID"

    # Replay
    replay = sink.accept_batch(batch, meta=meta)
    assert replay.sequence == 1
    assert replay.created is False
    assert replay.is_replay is True
