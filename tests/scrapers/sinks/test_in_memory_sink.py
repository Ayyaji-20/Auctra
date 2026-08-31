from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sinks.in_memory import InMemoryBatchSink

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


def test_injected_in_memory_sink_receives_batches_without_filesystem(tmp_path):
    page1 = _load_fixture("listing_page1_envelope.json")
    sink = InMemoryBatchSink()
    settings = Settings(
        scraper_request_delay_seconds=0.01,
        ingestion_batch_size=1,
        _env_file=None,
    )
    source_config = BaankNetConfig(
        _env_file=None,
        limit=2,
        page_limit=1,
        fetch_detail=False,
    )
    scraper = BaankNetScraper(
        settings,
        source_config=source_config,
        batch_sink_factory=lambda _client_run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(page1).encode("utf-8")),
    ):
        scraper.run()

    assert len(sink.batches) == 2
    assert sink.batches[0][1].sequence == 1
    assert sink.batches[1][1].sequence == 2
    assert len(sink.summaries) == 1
    assert sink.summaries[0].batch_count == 2
    assert sink.summaries[0].run_state == "partial"
