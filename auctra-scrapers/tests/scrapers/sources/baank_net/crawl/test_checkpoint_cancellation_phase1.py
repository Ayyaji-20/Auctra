from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.checkpoint import (
    CheckpointError,
    CrawlCheckpoint,
    checkpoint_last_progress_at,
    reconcile_checkpoint_transition,
)
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.checkpoint_policy import checkpoint_age, is_checkpoint_expired

SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 10,
    "startPage": 1,
}


def test_checkpoint_cancellation_fields_defaults_and_roundtrip():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at="2026-10-12T00:00:00+00:00",
    )
    assert checkpoint.status == "active"
    assert checkpoint.run_started_at == "2026-10-12T00:00:00+00:00"
    assert checkpoint.discovery_progress_at == "2026-10-12T00:00:00+00:00"
    assert checkpoint.processing_progress_at == "2026-10-12T00:00:00+00:00"
    assert checkpoint.cancellation_requested_at is None
    assert checkpoint.cancellation_reason is None
    assert checkpoint.backend_cancellation_confirmed is False
    assert not checkpoint.is_terminal
    assert not checkpoint.is_cancelling
    assert not checkpoint.is_cancelled

    wire = checkpoint.to_wire()
    assert wire["discoveryProgressAt"] == "2026-10-12T00:00:00+00:00"
    assert wire["processingProgressAt"] == "2026-10-12T00:00:00+00:00"
    assert wire["cancellationRequestedAt"] is None
    assert wire["cancellationReason"] is None
    assert wire["backendCancellationConfirmed"] is False

    restored = CrawlCheckpoint.from_wire(wire)
    assert restored == checkpoint


def test_legacy_checkpoint_migration_seeds_progress_once():
    # Legacy payload with runStartedAt but missing progress fields
    legacy_payload = {
        "clientRunId": "legacy-run-1",
        "sourceName": "BAANKNET",
        "crawlScope": SCOPE,
        "nextPage": 2,
        "lastCompletedPage": 1,
        "lastAcceptedBatchSequence": 1,
        "contractVersion": CONTRACT_VERSION,
        "status": "active",
        "updatedAt": "2026-10-10T12:00:00+00:00",
        "runStartedAt": "2026-10-10T08:00:00+00:00",
    }
    migrated = CrawlCheckpoint.from_wire(legacy_payload)
    assert migrated.discovery_progress_at == "2026-10-10T08:00:00+00:00"
    assert migrated.processing_progress_at == "2026-10-10T08:00:00+00:00"
    assert migrated.run_started_at == "2026-10-10T08:00:00+00:00"

    # Legacy payload missing runStartedAt altogether
    legacy_no_started = {
        "clientRunId": "legacy-run-2",
        "sourceName": "BAANKNET",
        "crawlScope": SCOPE,
        "nextPage": 1,
        "lastAcceptedBatchSequence": 0,
        "contractVersion": CONTRACT_VERSION,
        "status": "active",
        "updatedAt": "2026-10-09T05:00:00+00:00",
    }
    migrated_no_started = CrawlCheckpoint.from_wire(legacy_no_started)
    assert migrated_no_started.run_started_at == "2026-10-09T05:00:00+00:00"
    assert migrated_no_started.discovery_progress_at == "2026-10-09T05:00:00+00:00"
    assert migrated_no_started.processing_progress_at == "2026-10-09T05:00:00+00:00"


def test_meaningful_progress_updates():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at="2026-10-10T00:00:00+00:00",
    )
    initial_proc = checkpoint.processing_progress_at

    # after_page_enumerated updates discovery_progress_at
    enumerated = checkpoint.after_page_enumerated(completed_page=1)
    assert enumerated.discovery_progress_at != checkpoint.discovery_progress_at
    assert enumerated.processing_progress_at == initial_proc

    # with_outcomes with new outcomes advances processing_progress_at
    with_new = enumerated.with_outcomes({"prop-1": "ACCEPTED"})
    assert with_new.processing_progress_at != initial_proc
    first_proc_ts = with_new.processing_progress_at

    # with_outcomes with only existing outcomes does NOT advance processing_progress_at
    repeated = with_new.with_outcomes({"prop-1": "ACCEPTED"})
    assert repeated.processing_progress_at == first_proc_ts


def test_timezone_aware_progress_reconciliation():
    base = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at="2026-10-12T00:00:00+00:00",
    )

    # 10:00 UTC represented in IST (+05:30) is 15:30+05:30
    ist_update = base.with_discovery_progress("2026-10-12T15:30:00+05:30")
    # 09:00 UTC represented in UTC (+00:00) is 09:00:00+00:00
    earlier_utc_update = base.with_discovery_progress("2026-10-12T09:00:00+00:00")

    # Reconciliation between the two must select the later parsed UTC time (10:00 UTC)
    reconciled = reconcile_checkpoint_transition(earlier_utc_update, ist_update)
    assert reconciled.discovery_progress_at == "2026-10-12T15:30:00+05:30"

    reconciled_rev = reconcile_checkpoint_transition(ist_update, earlier_utc_update)
    assert reconciled_rev.discovery_progress_at == "2026-10-12T15:30:00+05:30"


def test_terminal_state_rules():
    active = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at="2026-10-12T00:00:00+00:00",
    )

    # 1. active -> cancelling
    cancelling = active.request_cancellation(reason="CHECKPOINT_EXPIRED")
    assert cancelling.status == "cancelling"
    assert cancelling.cancellation_reason == "CHECKPOINT_EXPIRED"
    assert cancelling.is_cancelling

    # 2. cancelling cannot return to active via reconcile_checkpoint_transition
    stale_active = active.after_page_enumerated(completed_page=2)
    merged_with_active = reconcile_checkpoint_transition(cancelling, stale_active)
    assert merged_with_active.status == "cancelling"
    assert merged_with_active.next_page == 3  # progress merged, but status stays cancelling

    # 3. A stale successful-completion cannot overwrite cancelling
    stale_completed = active.mark_completed()
    merged_with_completion = reconcile_checkpoint_transition(cancelling, stale_completed)
    assert merged_with_completion.status == "cancelling"

    # 4. cancelling -> cancelled
    cancelled = cancelling.mark_cancelled(reason="CHECKPOINT_EXPIRED", backend_confirmed=True)
    assert cancelled.status == "cancelled"
    assert cancelled.is_cancelled
    assert cancelled.is_terminal
    assert cancelled.backend_cancellation_confirmed is True

    # 5. cancelled cannot return to active or completed
    merged_cancelled_active = reconcile_checkpoint_transition(cancelled, stale_active)
    assert merged_cancelled_active.status == "cancelled"

    merged_cancelled_completed = reconcile_checkpoint_transition(cancelled, stale_completed)
    assert merged_cancelled_completed.status == "cancelled"

    # 6. Completed run cannot become cancelled
    completed = active.mark_completed()
    assert completed.status == "completed"

    with pytest.raises(CheckpointError, match="Cannot cancel completed checkpoint"):
        completed.request_cancellation()

    with pytest.raises(CheckpointError, match="Cannot mark completed checkpoint"):
        completed.mark_cancelled()

    # Reconciling completed run with proposed cancelling keeps completed
    merged_completed_cancelling = reconcile_checkpoint_transition(completed, cancelling)
    assert merged_completed_cancelling.status == "completed"

    merged_completed_cancelled = reconcile_checkpoint_transition(completed, cancelled)
    assert merged_completed_cancelled.status == "completed"


def test_inactivity_versus_freshness_policy():
    now = datetime(2026, 10, 12, 12, 0, 0, tzinfo=timezone.utc)

    # Run started 7 days ago, but discovery progressed 2 hours ago: ACTIVE & NOT EXPIRED
    progressing_old_run = CrawlCheckpoint.new_run(
        client_run_id="run-old-but-progressing",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(now - timedelta(days=7)).isoformat(),
    ).with_discovery_progress((now - timedelta(hours=2)).isoformat())

    age = checkpoint_age(progressing_old_run, now=now)
    assert age == timedelta(hours=2)
    assert is_checkpoint_expired(progressing_old_run, max_age_hours=24, now=now) is False

    # Run made progress 25 hours ago: EXPIRED
    inactive_run = CrawlCheckpoint.new_run(
        client_run_id="run-inactive",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(now - timedelta(hours=30)).isoformat(),
    ).with_processing_progress((now - timedelta(hours=25)).isoformat())

    assert is_checkpoint_expired(inactive_run, max_age_hours=24, now=now) is True

    # Run exactly at 24h idle boundary: EXPIRED
    boundary_run = CrawlCheckpoint.new_run(
        client_run_id="run-boundary",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(now - timedelta(hours=24)).isoformat(),
    )
    assert is_checkpoint_expired(boundary_run, max_age_hours=24, now=now) is True


def test_locked_expiration_in_store(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    now = datetime(2026, 10, 12, 12, 0, 0, tzinfo=timezone.utc)

    # 1. Fresh run: not expired
    fresh_checkpoint = CrawlCheckpoint.new_run(
        client_run_id="fresh-run",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(now - timedelta(hours=5)).isoformat(),
    )
    store.create(fresh_checkpoint)

    ckpt, transitioned = store.request_cancellation_if_expired(
        "fresh-run",
        max_idle_hours=24,
        now=now,
    )
    assert ckpt is not None
    assert ckpt.status == "active"
    assert transitioned is False

    # 2. Inactive run: expires and transitions to cancelling
    expired_checkpoint = CrawlCheckpoint.new_run(
        client_run_id="expired-run",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(now - timedelta(hours=26)).isoformat(),
    )
    store.create(expired_checkpoint)

    ckpt, transitioned = store.request_cancellation_if_expired(
        "expired-run",
        max_idle_hours=24,
        now=now,
    )
    assert ckpt is not None
    assert ckpt.status == "cancelling"
    assert ckpt.cancellation_reason == "CHECKPOINT_EXPIRED"
    assert transitioned is True

    # Reload from store confirms persisted on disk
    loaded = store.load("expired-run")
    assert loaded is not None
    assert loaded.status == "cancelling"

    # Calling again does not re-transition
    ckpt2, transitioned2 = store.request_cancellation_if_expired(
        "expired-run",
        max_idle_hours=24,
        now=now,
    )
    assert ckpt2.status == "cancelling"
    assert transitioned2 is False

    # 3. Store mark_cancelled advances to cancelled
    cancelled_ckpt = store.mark_cancelled("expired-run", backend_confirmed=True)
    assert cancelled_ckpt is not None
    assert cancelled_ckpt.status == "cancelled"
    assert cancelled_ckpt.backend_cancellation_confirmed is True

    loaded_cancelled = store.load("expired-run")
    assert loaded_cancelled is not None
    assert loaded_cancelled.status == "cancelled"
    assert loaded_cancelled.backend_cancellation_confirmed is True
