"""Issue #13: BaankNet crawl preserves checkpoint when handoff fails."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetScraper
from services.auctra_api import ApiTransportError

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"


def _load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def _page_with_listing_count(count: int) -> dict:
    page = _load_fixture("listing_page1_envelope.json")
    template = page["data"]["data"][0]
    listings: list[dict[str, Any]] = []
    for index in range(count):
        item = copy.deepcopy(template)
        detail_id = 1001 + index
        item["_id"] = str(detail_id)
        item["_source"]["propertyDetailId"] = detail_id
        item["_source"]["propertyUniqueId"] = f"TEST-{detail_id}"
        listings.append(item)
    page["data"]["data"] = listings
    return page


def _mock_urlopen_response(status: int = 200, body: bytes = b"{}"):
    from unittest.mock import MagicMock

    mock_response = MagicMock()
    mock_response.__enter__ = lambda s: s
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_response.status = status
    mock_response.read.return_value = body
    mock_response.headers = {"Content-Type": "application/json"}
    return mock_response


class _HandoffFailSink:
    def __init__(self) -> None:
        self.calls = 0

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        self.calls += 1
        raise ApiTransportError("backend unavailable", status_code=503)

    def write_run_summary(self, summary) -> None:
        return None


class _SecondBatchFailsSink:
    def __init__(self) -> None:
        self.sequences: list[int] = []

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        self.sequences.append(meta.sequence)
        if meta.sequence == 2:
            raise ApiTransportError("backend unavailable", status_code=503)

    def write_run_summary(self, summary) -> None:
        return None


@pytest.fixture
def handoff_settings(tmp_path) -> Settings:
    return Settings(
        scraper_requests_per_second=100.0,
        baank_net_limit=10,
        baank_net_page_limit=1,
        baank_net_fetch_detail=False,
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        ingestion_checkpoint_dir=str(tmp_path / "checkpoints"),
        ingestion_handoff_max_attempts=1,
        ingestion_handoff_base_delay_seconds=0.001,
        ingestion_handoff_max_delay_seconds=0.001,
        _env_file=None,
    )


def test_handoff_failure_preserves_checkpoint(handoff_settings, tmp_path):
    page1 = _load_fixture("listing_page1_envelope.json")
    scraper = BaankNetScraper(
        handoff_settings,
        batch_sink_factory=lambda _run_id: _HandoffFailSink(),
    )
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(Path(handoff_settings.ingestion_checkpoint_dir))

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(page1).encode()),
    ):
        with pytest.raises(ScrapeError):
            scraper.run()

    assert scraper.last_handoff_failure is not None
    failure = scraper.last_handoff_failure
    assert failure.page == 1
    assert failure.sequence == 1

    assert scraper.last_checkpoint is not None
    checkpoint = store.load(scraper.last_checkpoint.client_run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.last_completed_page is None
    assert checkpoint.next_page == 1
    assert checkpoint.last_accepted_batch_sequence == 0


def test_handoff_failure_does_not_submit_trailing_batches(handoff_settings, tmp_path):
    """Finalize must not skip a failed sequence by flushing a partial tail."""
    page = _page_with_listing_count(5)
    sink = _SecondBatchFailsSink()
    settings = handoff_settings.model_copy(
        update={"ingestion_batch_size": 2},
    )
    scraper = BaankNetScraper(
        settings,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        return_value=_mock_urlopen_response(body=json.dumps(page).encode()),
    ):
        with pytest.raises(ScrapeError):
            scraper.run()

    assert sink.sequences == [1, 2]
    assert 3 not in sink.sequences
    assert scraper.last_handoff_failure is not None
    assert scraper.last_handoff_failure.sequence == 2
