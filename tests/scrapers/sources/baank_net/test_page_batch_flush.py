"""Page-boundary batch flush and checkpoint/API sequence alignment."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
)


class RecordingBatchSink:
    def __init__(self, *, server_last_accepted_sequence: int = 0) -> None:
        self.sequences: list[int] = []
        self.record_counts: list[int] = []
        self._server_last_accepted_sequence = server_last_accepted_sequence

    @property
    def crawl_run_id(self) -> str:
        return "00000000-0000-4000-8000-000000000099"

    @property
    def max_batch_records(self) -> int:
        return 100

    @property
    def server_last_accepted_sequence(self) -> int:
        return self._server_last_accepted_sequence

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        self.sequences.append(meta.sequence)
        self.record_counts.append(meta.record_count)

    def write_run_summary(self, summary) -> None:
        return None


@pytest.fixture
def flush_settings(tmp_path) -> Settings:
    return make_settings(
        ingestion_batch_size=100,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        ingestion_checkpoint_dir=str(tmp_path / "checkpoints"),
    )


@pytest.fixture
def flush_source_config() -> BaankNetConfig:
    return make_source_config(limit=2, page_limit=1, fetch_detail=False)


def test_page_boundary_flush_sends_partial_batch_and_updates_checkpoint(
    flush_settings, flush_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    sink = RecordingBatchSink()
    scraper = BaankNetScraper(
        flush_settings,
        source_config=flush_source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(Path(flush_settings.ingestion_checkpoint_dir))

    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=json.dumps(page1).encode()),
    ):
        scraper.run()

    assert sink.sequences == [1]
    assert sink.record_counts == [2]
    assert scraper.last_batch_run is not None
    checkpoint = store.load(scraper.last_batch_run.client_run_id)
    assert checkpoint is not None
    assert checkpoint.last_accepted_batch_sequence == 1


def test_abort_flush_updates_checkpoint_batch_sequence(
    flush_settings, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    sink = RecordingBatchSink()
    source_config = make_source_config(limit=2, page_limit=None, fetch_detail=False)
    scraper = BaankNetScraper(
        flush_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(Path(flush_settings.ingestion_checkpoint_dir))
    call_count = 0

    def urlopen_side_effect(*_args, **_kwargs):
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return mock_urlopen_response(body=json.dumps(page1).encode())
        raise KeyboardInterrupt()

    with patch("utils.http_client.urlopen", side_effect=urlopen_side_effect):
        with pytest.raises(KeyboardInterrupt):
            scraper.scrape()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    checkpoint = store.load(run_id)
    assert checkpoint is not None
    assert checkpoint.last_accepted_batch_sequence == 1
    assert checkpoint.next_page == 2
    assert sink.sequences == [1]


def test_resume_aligns_starting_sequence_with_server(
    flush_settings, flush_source_config, tmp_path
):
    run_id = "00000000-0000-4000-8000-000000000001"
    store = LocalFileCheckpointStore(Path(flush_settings.ingestion_checkpoint_dir))
    page2 = load_fixture("listing_last_short_page.json")

    from ingestion.v1.constants import CONTRACT_VERSION
    from scrapers.crawl.checkpoint import CrawlCheckpoint
    from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX

    store.save(
        CrawlCheckpoint(
            client_run_id=run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope={
                "cityId": 3974,
                "cityName": "Bengaluru",
                "bankId": 11,
                "bankName": "Union Bank of India",
                "pageSize": 2,
                "pageLimit": 1,
                "startPage": 1,
            },
            next_page=2,
            last_completed_page=1,
            last_accepted_batch_sequence=0,
            contract_version=CONTRACT_VERSION,
            status="active",
            updated_at="2026-08-31T00:00:00+00:00",
            crawl_run_id="00000000-0000-4000-8000-000000000099",
        )
    )

    sink = RecordingBatchSink(server_last_accepted_sequence=1)
    settings = flush_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(
        settings,
        source_config=flush_source_config,
        batch_sink_factory=lambda _client_run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        return_value=mock_urlopen_response(body=json.dumps(page2).encode()),
    ):
        scraper.run()

    assert sink.sequences == [2]
    checkpoint = store.load(run_id)
    assert checkpoint is not None
    assert checkpoint.last_accepted_batch_sequence == 2
