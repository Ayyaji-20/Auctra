from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.cancellation import RunCancellationCoordinator
from scrapers.sources.baank_net.checkpoint import CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from services.auctra_api.models import CrawlRunStatus

SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 10,
    "startPage": 1,
}

NOW = datetime(2026, 10, 12, 12, 0, 0, tzinfo=timezone.utc)


def test_remote_cancellation_without_client_stays_unconfirmed(tmp_path):
    store = LocalFileCheckpointStore(tmp_path)
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="remote-no-client",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(NOW - timedelta(hours=25)).isoformat(),
    ).with_crawl_run_id("remote-run")
    store.create(checkpoint)
    coordinator = RunCancellationCoordinator(store, ingestion_client=None, max_idle_hours=24)

    result = coordinator.process_run(checkpoint.client_run_id, now=NOW)

    assert result.status == "cancelling"
    assert not result.backend_cancellation_confirmed
    assert result.outcomes == {}
    assert store.load(checkpoint.client_run_id).status == "cancelling"


def _make_status(
    status: str = "FAILED",
    crawl_run_id: str = "server-run-1",
    client_run_id: str = "client-run-1",
) -> CrawlRunStatus:
    return CrawlRunStatus(
        crawl_run_id=crawl_run_id,
        client_run_id=client_run_id,
        status=status,
        is_complete=False,
        last_accepted_sequence=0,
        received_count=0,
        valid_count=0,
        invalid_count=0,
        raw={},
    )


def test_coordinator_expired_run_confirmed_closure(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "client-run-1"
    server_run_id = "server-run-1"

    # Started and progressed 25 hours ago
    start_time = (NOW - timedelta(hours=25)).isoformat()
    cp = CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=start_time,
    ).with_crawl_run_id(server_run_id)
    store.create(cp)

    mock_client = MagicMock()
    mock_client.fail_run.return_value = _make_status("FAILED", server_run_id, client_run_id)

    coordinator = RunCancellationCoordinator(
        store,
        ingestion_client=mock_client,
        max_idle_hours=24,
        now_fn=lambda: NOW,
    )

    sidecar_path = coordinator.sidecar_request_path(client_run_id)
    assert not sidecar_path.exists()

    result = coordinator.process_run(client_run_id, now=NOW)

    assert result is not None
    assert result.status == "cancelled"
    assert result.cancellation_reason == "CHECKPOINT_EXPIRED"
    assert result.backend_cancellation_confirmed is True

    # Check fail_run was called with correct envelope and idempotency key
    mock_client.fail_run.assert_called_once()
    call_args = mock_client.fail_run.call_args
    assert call_args[0][0] == server_run_id
    req = call_args[0][1]
    assert req["error"]["code"] == "CHECKPOINT_EXPIRED"
    assert req["error"]["retryable"] is False
    assert "24 hours without meaningful progress" in req["error"]["message"]
    assert call_args[1]["idempotency_key"] == f"{client_run_id}:cancel:CHECKPOINT_EXPIRED"

    # Sidecar file should have been cleaned up after confirmed closure
    assert not sidecar_path.exists()

    # Re-reading checkpoint from store confirms state
    stored = store.load(client_run_id)
    assert stored is not None
    assert stored.status == "cancelled"
    assert stored.backend_cancellation_confirmed is True


def test_coordinator_replays_persisted_sidecar_request(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "client-run-2"
    server_run_id = "server-run-2"

    start_time = (NOW - timedelta(hours=26)).isoformat()
    cp = CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=start_time,
    ).with_crawl_run_id(server_run_id)
    store.create(cp)

    coordinator = RunCancellationCoordinator(
        store,
        ingestion_client=MagicMock(),
        max_idle_hours=24,
        now_fn=lambda: NOW,
    )

    # Pre-seed a persisted sidecar request
    sidecar_path = coordinator.sidecar_request_path(client_run_id)
    persisted_req = {
        "endedAt": "2026-10-12T10:00:00Z",
        "lastAttemptedSequence": 2,
        "lastAcknowledgedSequence": 2,
        "code": "CHECKPOINT_EXPIRED",
        "message": "Custom persisted message",
        "retryable": False,
    }
    persisted_key = f"{client_run_id}:cancel:custom_key"
    sidecar_path.write_text(
        json.dumps({"request": persisted_req, "idempotencyKey": persisted_key}),
        encoding="utf-8",
    )

    mock_client = MagicMock()
    mock_client.fail_run.return_value = _make_status("FAILED", server_run_id, client_run_id)
    coordinator._ingestion_client = mock_client

    result = coordinator.process_run(client_run_id, now=NOW)
    assert result.status == "cancelled"

    # Verify that persisted request and key were used
    mock_client.fail_run.assert_called_once_with(
        server_run_id,
        persisted_req,
        idempotency_key=persisted_key,
    )
    assert not sidecar_path.exists()


def test_coordinator_uncertain_fail_run_fallback_to_get_run(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "client-run-3"
    server_run_id = "server-run-3"

    start_time = (NOW - timedelta(hours=25)).isoformat()
    cp = CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=start_time,
    ).with_crawl_run_id(server_run_id)
    store.create(cp)

    mock_client = MagicMock()
    # fail_run raises uncertain error (e.g. timeout)
    mock_client.fail_run.side_effect = RuntimeError("504 Gateway Timeout")
    # authoritative get_run lookup shows backend is indeed CANCELLED
    mock_client.get_run.return_value = _make_status("CANCELLED", server_run_id, client_run_id)

    coordinator = RunCancellationCoordinator(
        store,
        ingestion_client=mock_client,
        max_idle_hours=24,
        now_fn=lambda: NOW,
    )

    result = coordinator.process_run(client_run_id, now=NOW)
    assert result.status == "cancelled"
    assert result.backend_cancellation_confirmed is True

    mock_client.fail_run.assert_called_once()
    mock_client.get_run.assert_called_once_with(server_run_id)


def test_coordinator_unconfirmed_backend_stays_cancelling(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "client-run-4"
    server_run_id = "server-run-4"

    start_time = (NOW - timedelta(hours=25)).isoformat()
    cp = CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=start_time,
    ).with_crawl_run_id(server_run_id)
    store.create(cp)

    mock_client = MagicMock()
    mock_client.fail_run.side_effect = RuntimeError("Network error")
    mock_client.get_run.side_effect = RuntimeError("Still unreachable")

    coordinator = RunCancellationCoordinator(
        store,
        ingestion_client=mock_client,
        max_idle_hours=24,
        now_fn=lambda: NOW,
    )

    result = coordinator.process_run(client_run_id, now=NOW)
    # Must remain in cancelling state awaiting authoritative confirmation
    assert result.status == "cancelling"
    assert result.backend_cancellation_confirmed is False

    # Persisted sidecar must remain on disk for retry
    assert coordinator.sidecar_request_path(client_run_id).exists()


def test_coordinator_local_run_without_crawl_run_id_cancels_directly(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)
    client_run_id = "local-run-1"

    start_time = (NOW - timedelta(hours=25)).isoformat()
    cp = CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=start_time,
    )
    store.create(cp)

    mock_client = MagicMock()
    coordinator = RunCancellationCoordinator(
        store,
        ingestion_client=mock_client,
        max_idle_hours=24,
        now_fn=lambda: NOW,
    )

    result = coordinator.process_run(client_run_id, now=NOW)
    assert result.status == "cancelled"
    assert result.backend_cancellation_confirmed is True
    # No backend call needed when crawl_run_id is None
    mock_client.fail_run.assert_not_called()


def test_coordinator_run_maintenance_and_retention(tmp_path: Path):
    store = LocalFileCheckpointStore(tmp_path)

    # 1. Active & fresh run (1 hour old) -> remains active
    fresh = CrawlCheckpoint.new_run(
        client_run_id="run-fresh",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(NOW - timedelta(hours=1)).isoformat(),
    ).with_crawl_run_id("srv-fresh")
    store.create(fresh)

    # 2. Inactive run (25 hours old) -> gets cancelled
    idle = CrawlCheckpoint.new_run(
        client_run_id="run-idle",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(NOW - timedelta(hours=25)).isoformat(),
    ).with_crawl_run_id("srv-idle")
    store.create(idle)

    # 3. Completed run (30 hours old) -> remains completed
    completed = CrawlCheckpoint.new_run(
        client_run_id="run-completed",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=(NOW - timedelta(hours=30)).isoformat(),
    ).mark_completed()
    store.create(completed)

    mock_client = MagicMock()
    mock_client.fail_run.return_value = _make_status("FAILED", "srv-idle", "run-idle")

    coordinator = RunCancellationCoordinator(
        store,
        ingestion_client=mock_client,
        max_idle_hours=24,
        now_fn=lambda: NOW,
    )

    cancelled_ids = coordinator.run_maintenance(now=NOW)
    assert cancelled_ids == ["run-idle"]

    assert store.load("run-fresh").status == "active"
    assert store.load("run-idle").status == "cancelled"
    assert store.load("run-completed").status == "completed"

    # Indefinite retention: run maintenance again, verify cancelled record is never deleted
    coordinator.run_maintenance(now=NOW + timedelta(days=20))
    assert store.load("run-idle") is not None
    assert store.load("run-idle").status == "cancelled"
