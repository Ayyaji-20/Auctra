"""Issue #13: BaankNet crawl preserves checkpoint when handoff fails."""

from __future__ import annotations

import copy
import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from services.auctra_api import ApiTransportError
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
)
from utils.json_types import JsonObject


def _page_with_listing_count(count: int) -> dict:
    page = load_fixture("listing_page1_envelope.json")
    template = page["data"]["data"][0]
    listings: list[JsonObject] = []
    for index in range(count):
        item = copy.deepcopy(template)
        detail_id = 1001 + index
        item["_id"] = str(detail_id)
        item["_source"]["propertyDetailId"] = detail_id
        item["_source"]["propertyUniqueId"] = f"TEST-{detail_id}"
        listings.append(item)
    page["data"]["data"] = listings
    page["data"]["total"] = count
    page["data"]["totalPages"] = 1
    return page


class _HandoffFailSink:
    def __init__(self) -> None:
        self.calls = 0

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> None:
        self.calls += 1
        raise ApiTransportError("backend unavailable", status_code=503)

    def write_run_summary(self, summary) -> None:
        return None


class _SecondBatchFailsSink:
    def __init__(self) -> None:
        self.sequences: list[int] = []

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> None:
        self.sequences.append(meta.sequence)
        if meta.sequence == 2:
            raise ApiTransportError("backend unavailable", status_code=503)

    def write_run_summary(self, summary) -> None:
        return None


@pytest.fixture
def handoff_settings(tmp_path) -> Settings:
    return make_settings(
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        ingestion_checkpoint_dir=str(tmp_path / "checkpoints"),
        ingestion_handoff_max_attempts=1,
        ingestion_handoff_base_delay_seconds=0.001,
        ingestion_handoff_max_delay_seconds=0.001,
    )


@pytest.fixture
def handoff_source_config(tmp_path) -> BaankNetConfig:
    return make_source_config(
        page_size=10,
        max_pages=1,
        output_dir=str(tmp_path / "baank_net"),
    )


def test_handoff_failure_preserves_checkpoint(
    handoff_settings, handoff_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page1["data"]["totalPages"] = 1
    page1["data"]["total"] = 2
    scraper = BaankNetScraper(
        handoff_settings,
        source_config=handoff_source_config,
        batch_sink_factory=lambda _run_id: _HandoffFailSink(),
    )
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=json.dumps(page1).encode()),
    ):
        with pytest.raises(ScrapeError):
            scraper.scrape()

    assert scraper.last_handoff_failure is not None
    failure = scraper.last_handoff_failure
    assert failure.page == 1
    assert failure.sequence == 1

    assert scraper.last_checkpoint is not None
    checkpoint = store.load(scraper.last_checkpoint.client_run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2
    assert checkpoint.last_accepted_batch_sequence == 0


def test_handoff_failure_does_not_submit_trailing_batches(
    handoff_settings, handoff_source_config, tmp_path
):
    """Finalize must not skip a failed sequence by flushing a partial tail."""
    page = _page_with_listing_count(5)
    sink = _SecondBatchFailsSink()
    settings = handoff_settings.model_copy(
        update={"ingestion_batch_size": 2},
    )
    scraper = BaankNetScraper(
        settings,
        source_config=handoff_source_config,
        batch_sink_factory=lambda _run_id: sink,
    )

    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=json.dumps(page).encode()),
    ):
        with pytest.raises(ScrapeError):
            scraper.scrape()

    assert sink.sequences == [1, 2]
    assert 3 not in sink.sequences
    assert scraper.last_handoff_failure is not None
    assert scraper.last_handoff_failure.sequence == 2
