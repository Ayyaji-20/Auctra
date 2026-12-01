"""Issue #10: durable crawl checkpoints and safe resume for BAANKNET scrape."""

from __future__ import annotations

import json
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint import CheckpointError, CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.run_metrics import RunMetrics
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from scrapers.sources.baank_net.models import BaankNetListingRef
from scrapers.sources.baank_net.run.lifecycle import (
    execute_crawl,
    finish_enumeration,
    on_page_listings,
    open_crawl_run_context,
)
from scrapers.sources.baank_net.messages import PropertyWorkItem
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
    "isAuctionAvailable": True,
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
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(*responses),
    ):
        scraper.scrape()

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
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=side_effect,
    ):
        with pytest.raises(ScrapeError, match="pagination envelope mismatch"):
            scraper.scrape()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    checkpoint = store.load(run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert checkpoint.last_completed_page == 1
    assert checkpoint.next_page == 2
    assert checkpoint.last_accepted_batch_sequence == 2
    assert checkpoint.discovered_count == 2
    discovery = scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "failed"
    assert discovery.is_complete is False
    assert discovery.pages_visited == 1
    assert discovery.discovered_count == 2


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
            expected_ids_state="building",
            enqueued_ids={"1001", "1002"},
            outcomes={"1001": "accepted", "1002": "accepted"},
            discovered_count=2,
        )
    )

    page2 = load_fixture("listing_last_short_page.json")
    settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    scraper = BaankNetScraper(settings, source_config=checkpoint_source_config)

    page2_body = json.dumps(page2).encode()
    side_effect = urlopen_side_effect_for_scrape(page2_body)

    with patch(
        "utils.http_client.urlopen",
        side_effect=side_effect,
    ) as mock_urlopen:
        auctions = scraper.scrape()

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
        scraper.scrape()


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
        scraper.scrape()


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
        scraper.scrape()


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
    discovery = scraper.last_discovery
    assert discovery is not None
    assert discovery.run_state == "aborted"
    assert discovery.is_complete is False
    assert discovery.pages_visited == 1
    assert discovery.discovered_count == 2
    assert checkpoint.discovered_count == 2


def test_resume_accumulates_discovered_count_on_checkpoint(
    checkpoint_settings, checkpoint_source_config, tmp_path
):
    page1 = load_fixture("listing_page1_envelope.json")
    page2 = load_fixture("listing_last_short_page.json")
    store = LocalFileCheckpointStore(
        Path(checkpoint_source_config.output_dir) / "checkpoints"
    )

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

    with patch("utils.http_client.urlopen", side_effect=urlopen_side_effect):
        with pytest.raises(KeyboardInterrupt):
            scraper.scrape()

    assert scraper.last_batch_run is not None
    run_id = scraper.last_batch_run.client_run_id
    interrupted = store.load(run_id)
    assert interrupted is not None
    assert interrupted.discovered_count == 2
    assert interrupted.next_page == 2

    resume_settings = checkpoint_settings.model_copy(
        update={"ingestion_resume_client_run_id": run_id}
    )
    resume_scraper = BaankNetScraper(
        resume_settings, source_config=checkpoint_source_config
    )

    page2_body = json.dumps(page2).encode()
    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(page2_body),
    ):
        resume_scraper.scrape()

    completed = store.load(run_id)
    assert completed is not None
    assert completed.discovered_count == 4
    assert resume_scraper.last_discovery is not None
    assert resume_scraper.last_discovery.discovered_count == 4
    assert resume_scraper.last_discovery.pages_visited == 2
    assert resume_scraper.last_discovery.listing_refs == []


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
            expected_ids_state="building",
        )
    )

    page1_body = json.dumps(page1).encode()
    with patch(
        "utils.http_client.urlopen",
        side_effect=urlopen_side_effect_for_scrape(page1_body),
    ):
        scraper.scrape()

    assert scraper.last_batch_run is not None
    assert scraper.last_batch_run.batch_sequences == [1, 2]


def _enumeration_context(tmp_path):

    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(CrawlCheckpoint.new_run(
        client_run_id="ledger-run", source_name="BAANKNET", crawl_scope=SCOPE,
        start_page=1, contract_version=CONTRACT_VERSION,
    ))
    scraper = SimpleNamespace(
        last_discovery=SimpleNamespace(discovered_count=9, is_complete=False),
        logger=MagicMock(), run_metrics=RunMetrics(),
    )
    ctx = SimpleNamespace(
        client_run_id="ledger-run", checkpoint_store=store, work_queue=MagicMock(),
    )
    return scraper, ctx


def test_enumeration_resolves_ambiguous_enqueue_before_sealing(tmp_path):

    scraper, ctx = _enumeration_context(tmp_path)
    ctx.work_queue.enqueue_many.side_effect = [RuntimeError("send response lost"), None, None]
    ref = BaankNetListingRef("a", "https://example.test/a", 1, raw_source={"id": "a"})
    with pytest.raises(RuntimeError, match="response lost"):
        on_page_listings(scraper, ctx, [])([ref, ref], 1)
    pending = ctx.checkpoint_store.load(ctx.client_run_id)
    assert pending.expected_ids_state == "building"
    assert pending.enqueued_ids == set()
    assert set(pending.pending_enqueues) == {"a"}
    with pytest.raises(CheckpointError, match="unresolved"):
        pending.mark_enumeration_complete()

    def check_marker(items):
        if items[0].is_enumeration_complete():
            sealed = ctx.checkpoint_store.load(ctx.client_run_id)
            assert sealed.enumeration_complete
            assert sealed.expected_ids_state == "sealed"
            assert sealed.expected_unique_count == 1
            assert sealed.enqueued_ids == {"a"}
            assert sealed.pending_enqueues == {}

    ctx.work_queue.enqueue_many.side_effect = check_marker
    finish_enumeration(scraper, ctx)
    sealed = ctx.checkpoint_store.load(ctx.client_run_id)
    assert sealed.discovered_count == 9
    assert sealed.is_complete is False
    assert ctx.work_queue.enqueue_many.call_args_list[0].args[0] == ctx.work_queue.enqueue_many.call_args_list[1].args[0]
    marker = ctx.work_queue.enqueue_many.call_args.args[0][0]
    assert marker.discovered_count == 9


def test_failed_enqueue_replay_does_not_seal(tmp_path):

    scraper, ctx = _enumeration_context(tmp_path)
    item = PropertyWorkItem(ctx.client_run_id, "a", 1, listing={})
    ctx.checkpoint_store.update(ctx.client_run_id, lambda current: current.with_pending_enqueues({"a": item.to_wire()}))
    ctx.work_queue.enqueue_many.side_effect = RuntimeError("queue unavailable")
    with pytest.raises(RuntimeError):
        finish_enumeration(scraper, ctx)
    checkpoint = ctx.checkpoint_store.load(ctx.client_run_id)
    assert not checkpoint.enumeration_complete
    assert checkpoint.expected_ids_state == "building"
    assert checkpoint.expected_unique_count is None


def test_finalization_refuses_unknown_legacy_ledger(tmp_path):

    scraper, ctx = _enumeration_context(tmp_path)
    wire = ctx.checkpoint_store.load(ctx.client_run_id).to_wire()
    for key in ("checkpointFormatVersion", "expectedIdsState", "expectedUniqueCount", "enqueuedIds"):
        del wire[key]
    wire.update(discoveredCount=4, enumerationComplete=True)
    ctx.checkpoint_store.path_for(ctx.client_run_id).write_text(json.dumps(wire))
    with pytest.raises(CheckpointError, match="authoritative"):
        finish_enumeration(scraper, ctx)
    ctx.work_queue.enqueue_many.assert_not_called()
    assert ctx.checkpoint_store.load(ctx.client_run_id).outcomes == {}


def test_marker_send_failure_preserves_sealed_checkpoint(tmp_path):

    scraper, ctx = _enumeration_context(tmp_path)
    ctx.work_queue.enqueue_many.side_effect = RuntimeError("marker response lost")
    with pytest.raises(RuntimeError, match="marker response lost"):
        finish_enumeration(scraper, ctx)
    checkpoint = ctx.checkpoint_store.load(ctx.client_run_id)
    assert checkpoint.enumeration_complete
    assert checkpoint.expected_ids_state == "sealed"
    assert checkpoint.expected_unique_count == 0


def test_unexpected_discovery_failure_does_not_seal_in_teardown(tmp_path):

    scraper, ctx = _enumeration_context(tmp_path)
    scraper._active_queue_processor = None
    scraper._begin_crawl_run = MagicMock()
    scraper.discover = MagicMock(side_effect=RuntimeError("enqueue failed"))
    ctx.identity = SimpleNamespace(start_page=1, starting_batch_sequence=1)
    ctx.drain_queue = False
    with patch(
        "scrapers.sources.baank_net.run.lifecycle.open_crawl_run_context", return_value=ctx,
    ), pytest.raises(RuntimeError, match="enqueue failed"):
        execute_crawl(scraper, drain_queue=False)
    checkpoint = ctx.checkpoint_store.load(ctx.client_run_id)
    assert not checkpoint.enumeration_complete
    assert checkpoint.expected_ids_state == "building"
    ctx.work_queue.enqueue_many.assert_not_called()


def test_inline_resume_blocks_on_uncertain_submission_evidence(tmp_path):
    store = LocalFileCheckpointStore(tmp_path)
    key = sha256(b"run-uncertain").hexdigest()
    recovery = tmp_path / "worker-recovery" / key / "previous.json"
    recovery.parent.mkdir(parents=True)
    recovery.write_text("{}")
    scraper = MagicMock()
    scraper._create_checkpoint_store.return_value = store
    scraper._resolve_run_identity.return_value.client_run_id = "run-uncertain"
    with pytest.raises(ScrapeError, match="requires reconciliation"):
        open_crawl_run_context(scraper, drain_queue=True)
    scraper._create_batch_sink.assert_not_called()


def test_daemon_is_not_blocked_by_the_listeners_in_flight_hand_off(tmp_path):
    store = LocalFileCheckpointStore(tmp_path)
    key = sha256(b"run-busy").hexdigest()
    journal = tmp_path / "worker-recovery" / key / "batch-00000003.json"
    journal.parent.mkdir(parents=True)
    journal.write_text("{}")
    scraper = MagicMock()
    scraper._create_checkpoint_store.return_value = store
    scraper._resolve_run_identity.return_value.client_run_id = "run-busy"
    scraper._create_batch_sink.side_effect = RuntimeError("reached sink")
    with pytest.raises(RuntimeError, match="reached sink"):
        open_crawl_run_context(scraper, drain_queue=False)


def test_one_shot_run_is_blocked_by_its_own_leftover_hand_off(tmp_path):
    store = LocalFileCheckpointStore(tmp_path)
    key = sha256(b"run-crashed").hexdigest()
    journal = tmp_path / "worker-recovery" / key / "batch-00000003.json"
    journal.parent.mkdir(parents=True)
    journal.write_text("{}")
    scraper = MagicMock()
    scraper._create_checkpoint_store.return_value = store
    scraper._resolve_run_identity.return_value.client_run_id = "run-crashed"
    with pytest.raises(ScrapeError, match="checkpointctl --source baanknet reconcile --run-id run-crashed"):
        open_crawl_run_context(scraper, drain_queue=True)
