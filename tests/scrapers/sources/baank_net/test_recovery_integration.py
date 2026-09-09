"""Issue #15: crash, replay, and recovery integration tests (mocked HTTP only).

Acceptance matrix (offline, deterministic):

| Scenario | Test |
|---|---|
| Crash after backend acceptance, before page checkpoint | test_crash_after_acceptance_before_page_checkpoint |
| Crash before backend acceptance | test_handoff_failure_preserves_unaccepted_checkpoint |
| Repeated pagination state | test_scrape_fails_on_pagination_loop |
| Duplicate listing within one run | test_scrape_skips_duplicate_listing_in_one_run |
| Timeout/5xx during batch submission | test_scrape_retries_503_with_same_idempotency_key, test_scrape_retries_timeout_with_same_idempotency_key |
| Mid-page batch failure before checkpoint | test_mid_page_handoff_failure_preserves_checkpoint |
| Unaccepted work retried after restart | test_resume_after_handoff_failure_retries_same_idempotency_key |
| Malformed record mixed with valid | test_scrape_keeps_valid_records_when_one_listing_malformed |
| Restart from durable checkpoint | test_restart_from_checkpoint_skips_completed_page |
| Idempotent replay of accepted batches | test_resume_replays_accepted_batches_with_same_idempotency_keys |

Controlled HTTP command (no live BAANKNET):

    pytest tests/scrapers/sources/baank_net/test_recovery_integration.py -q
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta
from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.base.exceptions import ScrapeError
from scrapers.crawl.checkpoint import CrawlCheckpoint
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.crawl.run_state import CrawlRunState
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from services.auctra_api import ApiTransportError
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    urlopen_side_effect_for_scrape,
)


class IdempotencyRecordingSink:
    """Captures batch submissions for replay assertions."""

    def __init__(self) -> None:
        self.submissions: list[tuple[str, str, int, int]] = []

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        self.submissions.append(
            (meta.idempotency_key, meta.batch_id, meta.sequence, meta.record_count)
        )

    def write_run_summary(self, summary) -> None:
        return None


class _ServerSequenceSink(IdempotencyRecordingSink):
    """HTTP-like sink: resume learns last accepted sequence from the server."""

    def __init__(self, *, server_last_accepted_sequence: int) -> None:
        super().__init__()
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


class Flaky503BatchSink:
    """Fails the first N accept attempts per sequence, then succeeds."""

    def __init__(self, *, failures_before_success: int = 1) -> None:
        self.failures_before_success = failures_before_success
        self._attempts: dict[int, int] = {}
        self.keys_by_sequence: dict[int, list[str]] = {}

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        attempt = self._attempts.get(meta.sequence, 0) + 1
        self._attempts[meta.sequence] = attempt
        self.keys_by_sequence.setdefault(meta.sequence, []).append(meta.idempotency_key)
        if attempt <= self.failures_before_success:
            raise ApiTransportError("backend unavailable", status_code=503)

    def write_run_summary(self, summary) -> None:
        return None


class FlakyTimeoutBatchSink:
    """Simulates unknown-acceptance timeout failures, then succeeds."""

    def __init__(self, *, failures_before_success: int = 1) -> None:
        self.failures_before_success = failures_before_success
        self._attempts: dict[int, int] = {}
        self.keys_by_sequence: dict[int, list[str]] = {}

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        attempt = self._attempts.get(meta.sequence, 0) + 1
        self._attempts[meta.sequence] = attempt
        self.keys_by_sequence.setdefault(meta.sequence, []).append(meta.idempotency_key)
        if attempt <= self.failures_before_success:
            raise ApiTransportError("request timed out")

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


class _HandoffFailSink:
    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        raise ApiTransportError("backend unavailable", status_code=503)

    def write_run_summary(self, summary) -> None:
        return None


def _mixed_valid_invalid_page() -> dict[str, Any]:
    page = load_fixture("listing_page1_envelope.json")
    valid = page["data"]["data"][0]
    invalid = copy.deepcopy(valid)
    invalid["_id"] = "bad"
    invalid["_source"]["propertyDetailId"] = 888001
    invalid["_source"]["propertyUniqueId"] = "TEST-888001"
    invalid["_source"]["bankName"] = ""
    page["data"]["data"] = [valid, invalid]
    page["data"]["total"] = 2
    page["data"]["totalPages"] = 1
    return page


def _page_with_listing_count(count: int) -> dict[str, Any]:
    page = load_fixture("listing_page1_envelope.json")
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


@pytest.fixture
def recovery_settings(tmp_path) -> Settings:
    return make_settings(
        ingestion_batch_size=1,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        ingestion_checkpoint_dir=str(tmp_path / "checkpoints"),
        ingestion_handoff_max_attempts=3,
        ingestion_handoff_base_delay_seconds=0.001,
        ingestion_handoff_max_delay_seconds=0.001,
        sqs_final_drain_timeout_seconds=1,
        sqs_wait_time_seconds=1,
        sqs_empty_receive_streak=1,
        sqs_heartbeat_interval_seconds=1,
    )


@pytest.fixture
def recovery_source_config(tmp_path) -> BaankNetConfig:
    return make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=str(tmp_path / "baank_net"),
    )


def test_crash_after_acceptance_before_page_checkpoint(
    recovery_settings, recovery_source_config, tmp_path
):
    """Batches are accepted during the page, then the process stops before page checkpoint."""
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = load_fixture("listing_last_short_page.json")
    inner = LocalFileCheckpointStore(
        Path(recovery_source_config.output_dir) / "checkpoints"
    )
    sink = IdempotencyRecordingSink()
    source_config = make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=recovery_source_config.output_dir,
    )
    def interrupt_before_batch_sequence_checkpoint(*args, **kwargs):
        raise KeyboardInterrupt()

    scraper = BaankNetScraper(
        recovery_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(
            json.dumps(page1).encode(),
            json.dumps(page2).encode(),
        ),
    ), patch.object(
        BaankNetScraper,
        "_sync_checkpoint_batch_sequence",
        side_effect=interrupt_before_batch_sequence_checkpoint,
    ):
        with pytest.raises(KeyboardInterrupt):
            scraper.scrape()

    run_id = scraper.last_batch_run.client_run_id
    checkpoint = inner.load(run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.next_page == 2
    assert checkpoint.last_completed_page == 1
    assert checkpoint.last_accepted_batch_sequence == 0
    assert sink.submissions == [
        (f"{run_id}:0001", f"{run_id}:0001", 1, 1),
        (f"{run_id}:0002", f"{run_id}:0002", 2, 1),
    ]

    resume_settings = recovery_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    resume_sink = _ServerSequenceSink(server_last_accepted_sequence=2)
    resume_scraper = BaankNetScraper(
        resume_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: resume_sink,
    )
    resume_scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(
            json.dumps(page2).encode(),
        ),
    ):
        resume_scraper.run()

    assert resume_sink.submissions[0][2] == 3
    replayed_keys = {submission[0] for submission in resume_sink.submissions}
    assert f"{run_id}:0001" not in replayed_keys
    assert f"{run_id}:0002" not in replayed_keys
    assert all(key == batch_id for key, batch_id, _seq, _count in resume_sink.submissions)
    finalized = inner.load(run_id)
    assert finalized is not None
    assert finalized.status == "completed"


def test_handoff_failure_preserves_unaccepted_checkpoint(
    recovery_settings, recovery_source_config, tmp_path
):
    settings = recovery_settings.model_copy(update={"ingestion_handoff_max_attempts": 1})
    page1 = load_fixture("listing_page1_envelope.json")
    scraper = BaankNetScraper(
        settings,
        source_config=recovery_source_config,
        batch_sink_factory=lambda _run_id: _HandoffFailSink(),
    )
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page1).encode()),
    ):
        with pytest.raises(ScrapeError):
            scraper.run()

    checkpoint = store.load(scraper.last_checkpoint.client_run_id)
    assert checkpoint is not None
    assert checkpoint.next_page == 2
    assert checkpoint.last_completed_page == 1
    assert checkpoint.last_accepted_batch_sequence == 0


def test_scrape_retries_503_with_same_idempotency_key(
    recovery_settings, recovery_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = load_fixture("listing_last_short_page.json")
    sink = Flaky503BatchSink(failures_before_success=2)
    scraper = BaankNetScraper(
        recovery_settings,
        source_config=recovery_source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(
            json.dumps(page1).encode(),
            json.dumps(page2).encode(),
        ),
    ):
        scraper.run()

    run_id = scraper.last_batch_run.client_run_id
    first_batch_key = f"{run_id}:0001"
    assert sink.keys_by_sequence[1] == [first_batch_key, first_batch_key, first_batch_key]
    assert scraper.last_batch_run.batch_sequences == [1, 2, 3, 4]


def test_scrape_retries_timeout_with_same_idempotency_key(
    recovery_settings, recovery_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    sink = FlakyTimeoutBatchSink(failures_before_success=1)
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=recovery_source_config.output_dir,
    )
    scraper = BaankNetScraper(
        recovery_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page1).encode()),
    ):
        scraper.run()

    run_id = scraper.last_batch_run.client_run_id
    first_batch_key = f"{run_id}:0001"
    assert sink.keys_by_sequence[1] == [first_batch_key, first_batch_key]
    assert scraper.last_batch_run.batch_sequences == [1, 2]


def test_mid_page_handoff_failure_preserves_checkpoint(
    recovery_settings, recovery_source_config, tmp_path
):
    """Batch 1 accepted, batch 2 fails: checkpoint stays before the page completes."""
    page = _page_with_listing_count(5)
    sink = _SecondBatchFailsSink()
    settings = recovery_settings.model_copy(
        update={"ingestion_batch_size": 2, "ingestion_handoff_max_attempts": 1},
    )
    source_config = make_source_config(
        page_size=10,
        max_pages=1,
        output_dir=recovery_source_config.output_dir,
    )
    scraper = BaankNetScraper(
        settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page).encode()),
    ):
        with pytest.raises(ScrapeError):
            scraper.run()

    assert sink.sequences == [1, 2]
    assert 3 not in sink.sequences
    checkpoint = store.load(scraper.last_checkpoint.client_run_id)
    assert checkpoint is not None
    assert checkpoint.next_page == 2
    assert checkpoint.last_completed_page == 1
    assert checkpoint.last_accepted_batch_sequence == 0


def test_resume_after_handoff_failure_retries_same_idempotency_key(
    recovery_settings, recovery_source_config, tmp_path
):
    from scrapers.workqueue.in_memory import InMemoryPropertyWorkQueue

    settings = recovery_settings.model_copy(update={"ingestion_handoff_max_attempts": 1})
    page1 = load_fixture("listing_page1_envelope.json")
    sink = IdempotencyRecordingSink()
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=recovery_source_config.output_dir,
    )
    shared_queue = InMemoryPropertyWorkQueue()
    queue_factory = lambda: shared_queue

    fail_scraper = BaankNetScraper(
        settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: _HandoffFailSink(),
        property_work_queue_factory=queue_factory,
    )
    fail_scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(fail_scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page1).encode()),
    ):
        with pytest.raises(ScrapeError):
            fail_scraper.run()

    run_id = fail_scraper.last_checkpoint.client_run_id
    checkpoint = store.load(run_id)
    assert checkpoint is not None
    assert checkpoint.last_accepted_batch_sequence == 0

    resume_settings = settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    resume_scraper = BaankNetScraper(
        resume_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
        property_work_queue_factory=queue_factory,
    )
    resume_scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page1).encode()),
    ):
        resume_scraper.run()

    expected_keys = [f"{run_id}:0001", f"{run_id}:0002"]
    assert [submission[0] for submission in sink.submissions] == expected_keys


@patch.object(CrawlRunState, "next_discovery_page", return_value=1)
def test_scrape_fails_on_pagination_loop(
    _mock_next, recovery_settings, recovery_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    scraper = BaankNetScraper(recovery_settings, source_config=recovery_source_config)
    scraper.output_file = str(tmp_path / "discovery.json")
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page1).encode()),
    ):
        with pytest.raises(ScrapeError, match="pagination loop"):
            scraper.run()

    checkpoint = store.load(scraper.last_checkpoint.client_run_id)
    assert checkpoint is not None
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2

    payload = json.loads(Path(scraper.output_file).read_text(encoding="utf-8"))
    assert payload["paginationLoopDetected"] is True
    assert payload["stopReason"] == "pagination_loop"


def test_scrape_skips_duplicate_listing_in_one_run(
    recovery_settings, recovery_source_config, tmp_path
):
    page = load_fixture("listing_page1_duplicate_hit.json")
    sink = IdempotencyRecordingSink()
    source_config = make_source_config(
        page_size=10,
        max_pages=1,
        output_dir=recovery_source_config.output_dir,
    )
    scraper = BaankNetScraper(
        recovery_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page).encode()),
    ):
        scraper.run()

    run_id = scraper.last_batch_run.client_run_id
    assert len(sink.submissions) == 2
    assert {submission[3] for submission in sink.submissions} == {1}
    payload = json.loads(Path(scraper.output_file).read_text(encoding="utf-8"))
    assert payload["duplicatesSkipped"] == 1
    assert payload["uniqueDiscoveredCount"] == 2
    assert payload["count"] == 2
    assert scraper.last_batch_run.locally_rejected_count == 0


def test_scrape_keeps_valid_records_when_one_listing_malformed(
    recovery_settings, recovery_source_config, tmp_path
):
    page = _mixed_valid_invalid_page()
    source_config = make_source_config(
        page_size=2,
        max_pages=None,
        output_dir=str(tmp_path / "baank_net"),
        submit_incomplete_records=True,
    )
    sink = IdempotencyRecordingSink()
    scraper = BaankNetScraper(
        recovery_settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page).encode()),
    ):
        scraper.run()

    assert len(sink.submissions) == 2
    assert {submission[3] for submission in sink.submissions} == {1}
    assert scraper.last_batch_run.locally_rejected_count == 0
    assert scraper.last_batch_run.submitted_record_count == 2
    payload = json.loads(Path(scraper.output_file).read_text(encoding="utf-8"))
    assert payload["count"] == 2
    assert len(payload["mappingErrors"]) == 1
    assert payload["mappingErrors"][0]["propertyDetailId"] == "888001"


def test_restart_from_checkpoint_skips_completed_page(
    recovery_settings, recovery_source_config, tmp_path
):
    store = LocalFileCheckpointStore(
        Path(recovery_source_config.output_dir) / "checkpoints"
    )
    run_id = "00000000-0000-4000-8000-000000000015"
    scope_scraper = BaankNetScraper(
        recovery_settings, source_config=recovery_source_config
    )
    store.save(
        CrawlCheckpoint(
            client_run_id=run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope=scope_scraper._batch_crawl_scope(),
            next_page=2,
            last_completed_page=1,
            last_accepted_batch_sequence=2,
            contract_version=CONTRACT_VERSION,
            status="active",
            updated_at="2026-08-30T00:00:00+00:00",
        )
    )

    page2 = load_fixture("listing_last_short_page.json")
    sink = IdempotencyRecordingSink()
    settings = recovery_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(
        settings,
        source_config=recovery_source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    page2_body = json.dumps(page2).encode()
    side_effect = urlopen_side_effect_for_scrape(page2_body)

    with patch(
        "utils.http_client.urlopen",
        side_effect=side_effect,
    ) as mock_urlopen:
        scraper.run()

    assert mock_urlopen.call_count == len(side_effect)
    assert sink.submissions[0][2] == 3
    finalized = store.load(run_id)
    assert finalized is not None
    assert finalized.status == "completed"


def test_resume_replays_accepted_batches_with_same_idempotency_keys(
    recovery_settings, recovery_source_config, tmp_path
):
    store = LocalFileCheckpointStore(
        Path(recovery_source_config.output_dir) / "checkpoints"
    )
    run_id = "00000000-0000-4000-8000-000000000016"
    source_config = make_source_config(
        page_size=2,
        max_pages=1,
        output_dir=recovery_source_config.output_dir,
    )
    scope_scraper = BaankNetScraper(recovery_settings, source_config=source_config)
    store.save(
        CrawlCheckpoint(
            client_run_id=run_id,
            source_name=SOURCE_LISTING_PREFIX,
            crawl_scope=scope_scraper._batch_crawl_scope(),
            next_page=1,
            last_completed_page=None,
            last_accepted_batch_sequence=0,
            contract_version=CONTRACT_VERSION,
            status="active",
            updated_at="2026-08-30T00:00:00+00:00",
        )
    )

    page1 = load_fixture("listing_page1_envelope.json")
    sink = IdempotencyRecordingSink()
    settings = recovery_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(
        settings,
        source_config=source_config,
        batch_sink_factory=lambda _run_id: sink,
    )
    scraper.output_file = str(tmp_path / "discovery.json")

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(json.dumps(page1).encode()),
    ):
        scraper.run()

    expected_keys = [f"{run_id}:0001", f"{run_id}:0002"]
    assert [submission[0] for submission in sink.submissions] == expected_keys
    assert [submission[1] for submission in sink.submissions] == expected_keys
