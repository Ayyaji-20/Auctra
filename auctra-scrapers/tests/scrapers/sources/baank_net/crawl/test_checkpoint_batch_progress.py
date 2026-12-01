from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint, checkpoint_last_progress_at
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore

SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 10,
    "startPage": 1,
}


def _run(client_run_id: str, *, started_hours_ago: float) -> CrawlCheckpoint:
    started = datetime.now(timezone.utc) - timedelta(hours=started_hours_ago)
    return CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=started.isoformat(),
    )


def test_accepted_batch_advances_processing_progress():
    checkpoint = _run("run-1", started_hours_ago=10)

    accepted = checkpoint.with_last_accepted_batch_sequence(1)

    assert accepted.last_accepted_batch_sequence == 1
    assert checkpoint_last_progress_at(accepted) > checkpoint_last_progress_at(
        checkpoint
    )
    assert accepted.discovery_progress_at == checkpoint.discovery_progress_at


def test_repeated_or_older_sequence_does_not_advance_progress():
    checkpoint = _run("run-1", started_hours_ago=10).with_last_accepted_batch_sequence(5)
    frozen = replace(checkpoint, processing_progress_at="2026-01-01T00:00:00+00:00")

    assert (
        frozen.with_last_accepted_batch_sequence(5).processing_progress_at
        == frozen.processing_progress_at
    )
    assert (
        frozen.with_last_accepted_batch_sequence(3).processing_progress_at
        == frozen.processing_progress_at
    )


def test_run_still_uploading_is_not_expired(tmp_path: Path):
    """Pages were read 30h ago, but batches are still being accepted (the production bug)."""
    store = LocalFileCheckpointStore(tmp_path)
    store.create(_run("busy-run", started_hours_ago=30))

    store.update("busy-run", lambda current: current.with_last_accepted_batch_sequence(1))
    checkpoint, transitioned = store.request_cancellation_if_expired(
        "busy-run",
        max_idle_hours=24,
        now=datetime.now(timezone.utc),
    )

    assert checkpoint is not None
    assert checkpoint.status == "active"
    assert transitioned is False


def test_run_without_new_batches_still_expires(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    store.create(_run("idle-run", started_hours_ago=26))

    checkpoint, transitioned = store.request_cancellation_if_expired(
        "idle-run",
        max_idle_hours=24,
        now=datetime.now(timezone.utc),
    )

    assert checkpoint is not None
    assert checkpoint.status == "cancelling"
    assert checkpoint.cancellation_reason == "CHECKPOINT_EXPIRED"
    assert transitioned is True
