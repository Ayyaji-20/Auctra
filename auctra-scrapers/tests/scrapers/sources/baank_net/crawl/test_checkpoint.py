"""Unit tests for crawl checkpoint store (issue #10)."""

from __future__ import annotations

import json

import pytest

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.checkpoint import CheckpointError, CrawlCheckpoint
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore

SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 10,
    "startPage": 1,
}


def test_with_last_accepted_batch_sequence_updates_sequence_only():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=3,
        contract_version=CONTRACT_VERSION,
    )
    updated = checkpoint.with_last_accepted_batch_sequence(4)
    assert updated.next_page == 3
    assert updated.last_completed_page is None
    assert updated.last_accepted_batch_sequence == 4


def test_crawl_checkpoint_round_trip_wire():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    restored = CrawlCheckpoint.from_wire(checkpoint.to_wire())
    assert restored == checkpoint


def test_crawl_checkpoint_after_page_accepted():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    updated = checkpoint.after_page_accepted(
        completed_page=1,
        last_accepted_batch_sequence=2,
    )
    assert updated.last_completed_page == 1
    assert updated.next_page == 2
    assert updated.last_accepted_batch_sequence == 2
    assert updated.status == "active"


def test_crawl_checkpoint_after_page_enumerated_stores_discovered_count():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    updated = checkpoint.after_page_enumerated(
        completed_page=1,
        discovered_count=25,
    )
    assert updated.last_completed_page == 1
    assert updated.next_page == 2
    assert updated.discovered_count == 25
    assert updated.enumeration_complete is False


def test_crawl_checkpoint_can_be_marked_completed():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )

    completed = checkpoint.mark_completed(
        ended_at="2026-09-27T12:00:00+00:00",
        discovered_count=30,
        submitted_record_count=28,
        locally_rejected_count=2,
        is_complete=False,
        last_accepted_batch_sequence=3,
    )

    assert completed.status == "completed"
    assert completed.client_run_id == checkpoint.client_run_id
    assert completed.run_started_at == checkpoint.run_started_at
    assert completed.ended_at == "2026-09-27T12:00:00+00:00"
    assert completed.discovered_count == 30
    assert completed.submitted_record_count == 28
    assert completed.locally_rejected_count == 2
    assert completed.is_complete is False
    assert completed.last_accepted_batch_sequence == 3

    restored = CrawlCheckpoint.from_wire(completed.to_wire())
    assert restored == completed


def test_validate_for_resume_rejects_completed_status():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    completed = CrawlCheckpoint(
        client_run_id=checkpoint.client_run_id,
        source_name=checkpoint.source_name,
        crawl_scope=checkpoint.crawl_scope,
        next_page=checkpoint.next_page,
        last_completed_page=checkpoint.last_completed_page,
        last_accepted_batch_sequence=checkpoint.last_accepted_batch_sequence,
        contract_version=checkpoint.contract_version,
        status="completed",
        updated_at=checkpoint.updated_at,
    )
    with pytest.raises(CheckpointError, match="not resumable"):
        completed.validate_for_resume(
            expected_source_name="BAANKNET",
            expected_scope=SCOPE,
            expected_contract_version=CONTRACT_VERSION,
        )


def test_validate_for_resume_rejects_scope_mismatch():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    with pytest.raises(CheckpointError, match="crawl scope"):
        checkpoint.validate_for_resume(
            expected_source_name="BAANKNET",
            expected_scope={**SCOPE, "cityId": 9999},
            expected_contract_version=CONTRACT_VERSION,
        )


def test_run_started_at_is_carried_across_page_advances():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at="2026-08-30T00:00:00+00:00",
    )
    advanced = checkpoint.after_page_accepted(
        completed_page=1,
        last_accepted_batch_sequence=2,
    )

    # A stable run start keeps the API run-start body identical across resumes.
    assert advanced.run_started_at == checkpoint.run_started_at
    assert advanced.run_started_at_datetime().year == 2026


def test_crawl_run_id_is_recorded_and_survives_round_trip():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    assert checkpoint.crawl_run_id is None

    bound = checkpoint.with_crawl_run_id("00000000-0000-4000-8000-000000000001")
    restored = CrawlCheckpoint.from_wire(bound.to_wire())

    assert restored.crawl_run_id == "00000000-0000-4000-8000-000000000001"
    assert restored.run_started_at == checkpoint.run_started_at
    assert restored == bound


def test_from_wire_accepts_checkpoints_written_before_run_start_tracking():
    legacy = {
        "clientRunId": "legacy-run",
        "sourceName": "BAANKNET",
        "crawlScope": SCOPE,
        "nextPage": 2,
        "lastCompletedPage": 1,
        "lastAcceptedBatchSequence": 2,
        "contractVersion": CONTRACT_VERSION,
        "status": "active",
        "updatedAt": "2026-08-30T00:00:00+00:00",
    }

    restored = CrawlCheckpoint.from_wire(legacy)

    assert restored.crawl_run_id is None
    assert restored.run_started_at == legacy["updatedAt"]
    assert restored.enumeration_complete is False
    assert restored.dead_lettered_count == 0


def test_dead_lettered_count_round_trips_and_defaults_missing():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    ).with_dead_lettered_count(2)

    restored = CrawlCheckpoint.from_wire(checkpoint.to_wire())
    assert restored.dead_lettered_count == 2
    assert restored.to_wire()["deadLetteredCount"] == 2

    wire = checkpoint.to_wire()
    del wire["deadLetteredCount"]
    assert CrawlCheckpoint.from_wire(wire).dead_lettered_count == 0


def test_with_dead_lettered_count_is_monotonic():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    ).with_dead_lettered_count(3)
    assert checkpoint.with_dead_lettered_count(1) is checkpoint
    assert checkpoint.with_dead_lettered_count(4).dead_lettered_count == 4


def test_checkpoint_tracks_enumeration_complete():
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-1",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    advanced = checkpoint.after_page_enumerated(completed_page=3, discovered_count=40)
    assert advanced.next_page == 4
    finished = advanced.mark_enumeration_complete(
        discovered_count=40,
        is_complete=True,
    )
    assert finished.enumeration_complete is True
    assert finished.discovered_count == 40
    assert finished.is_complete is True
    assert finished.status == "active"
    restored = CrawlCheckpoint.from_wire(finished.to_wire())
    assert restored.enumeration_complete is True
    assert restored.discovered_count == 40
    assert restored.is_complete is True


def test_local_file_checkpoint_store_save_load_finalize(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    checkpoint = CrawlCheckpoint.new_run(
        client_run_id="run-abc",
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
    )
    store.save(checkpoint)
    path = store.path_for("run-abc")
    assert path.exists()

    loaded = store.load("run-abc")
    assert loaded == checkpoint

    store.finalize(
        "run-abc",
        ended_at="2026-09-27T12:00:00+00:00",
        discovered_count=10,
        submitted_record_count=9,
        locally_rejected_count=1,
        is_complete=True,
        last_accepted_batch_sequence=2,
    )
    assert path.exists()
    finalized = store.load("run-abc")
    assert finalized is not None
    assert finalized.status == "completed"
    assert finalized.ended_at == "2026-09-27T12:00:00+00:00"
    assert finalized.discovered_count == 10
    assert finalized.submitted_record_count == 9
    assert finalized.locally_rejected_count == 1
    assert finalized.is_complete is True
    assert finalized.last_accepted_batch_sequence == 2


def test_local_file_checkpoint_store_rejects_invalid_json(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    path = store.path_for("bad-run")
    path.write_text("{not json", encoding="utf-8")
    with pytest.raises(CheckpointError, match="not valid JSON"):
        store.load("bad-run")


def test_local_file_checkpoint_store_rejects_missing_fields(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    path = store.path_for("incomplete")
    path.write_text(json.dumps({"clientRunId": "incomplete"}), encoding="utf-8")
    with pytest.raises(CheckpointError, match="missing required fields"):
        store.load("incomplete")


def _checkpoint():
    return CrawlCheckpoint.new_run(
        client_run_id="ledger-run", source_name="BAANKNET", crawl_scope=SCOPE,
        start_page=1, contract_version=CONTRACT_VERSION,
    )


def test_legacy_migration_preserves_markers_without_inventing_identities():
    wire = _checkpoint().with_enqueued_ids(["a"]).with_outcomes({"a": "accepted"}).to_wire()
    for key in ("checkpointFormatVersion", "expectedIdsState", "expectedUniqueCount"):
        del wire[key]
    wire.update(enumerationComplete=True, discoveredCount=10, lastAcceptedBatchSequence=7)
    migrated = CrawlCheckpoint.from_wire(wire)
    assert migrated.expected_ids_state == "unknown"
    assert migrated.expected_unique_count is None
    assert migrated.recovery_problem
    assert migrated.enqueued_ids == {"a"}
    assert migrated.outcomes == {"a": "accepted"}
    assert migrated.last_accepted_batch_sequence == 7
    assert CrawlCheckpoint.from_wire(migrated.to_wire()) == migrated


def test_sealed_empty_ledger_round_trips():
    checkpoint = _checkpoint().mark_enumeration_complete(discovered_count=0)
    assert checkpoint.expected_ids_state == "sealed"
    assert checkpoint.expected_unique_count == 0
    assert CrawlCheckpoint.from_wire(checkpoint.to_wire()) == checkpoint


@pytest.mark.parametrize("field,value", [
    ("checkpointFormatVersion", 99), ("checkpointFormatVersion", True),
    ("expectedIdsState", "invalid"), ("expectedIdsState", []),
    ("enqueuedIds", "a"), ("enqueuedIds", {}), ("enqueuedIds", None),
    ("enqueuedIds", [""]), ("enqueuedIds", [" "]), ("enqueuedIds", [1]),
    ("enqueuedIds", [["a"]]), ("enqueuedIds", ["a", "a"]),
    ("outcomes", []), ("outcomes", None), ("outcomes", {"": "accepted"}),
    ("outcomes", {"a": "pending"}), ("outcomes", {"a": []}),
    ("expectedUniqueCount", -1), ("expectedUniqueCount", True),
    ("discoveredCount", -1), ("submittedRecordCount", "1"),
    ("deadLetteredCount", -1), ("nextPage", True),
    ("clientRunId", 7), ("runStartedAt", []), ("pendingEnqueues", []),
    ("pendingEnqueues", {"a": "invalid"}),
])
def test_malformed_checkpoint_fields_raise_checkpoint_error(field, value):
    wire = _checkpoint().to_wire()
    wire[field] = value
    with pytest.raises(CheckpointError):
        CrawlCheckpoint.from_wire(wire)


@pytest.mark.parametrize("patch", [
    {"expectedUniqueCount": 1}, {"enumerationComplete": False},
    {"enqueuedIds": ["unexpected"]},
])
def test_sealed_checkpoint_rejects_inconsistent_count_or_enumeration(patch):
    wire = _checkpoint().mark_enumeration_complete().to_wire()
    wire.update(patch)
    with pytest.raises(CheckpointError):
        CrawlCheckpoint.from_wire(wire)


def test_absent_ledger_cannot_be_sealed():
    wire = _checkpoint().mark_enumeration_complete().to_wire()
    del wire["enqueuedIds"]
    with pytest.raises(CheckpointError):
        CrawlCheckpoint.from_wire(wire)


def test_checkpoint_requires_object():
    with pytest.raises(CheckpointError):
        CrawlCheckpoint.from_wire([])


def test_legacy_unknown_ledger_can_be_cancelled_without_outcomes():
    wire = _checkpoint().to_wire()
    for key in ("checkpointFormatVersion", "expectedIdsState", "expectedUniqueCount", "enqueuedIds"):
        del wire[key]
    wire.update(discoveredCount=4, enumerationComplete=True)
    cancelled = CrawlCheckpoint.from_wire(wire).request_cancellation().mark_cancelled()
    restored = CrawlCheckpoint.from_wire(cancelled.to_wire())
    assert restored.status == "cancelled"
    assert restored.expected_ids_state == "unknown"
    assert restored.expected_unique_count is None
    assert restored.outcomes == {}


@pytest.mark.parametrize("field,value", [
    ("backendCancellationConfirmed", "false"),
    ("discoveryProgressAt", []), ("processingProgressAt", {}),
    ("cancellationReason", 1), ("cancellationRequestedAt", False),
    ("deadLetteredCount", None), ("lastCompletedPage", 1),
])
def test_invalid_recovery_fields_raise_checkpoint_error(field, value):
    wire = _checkpoint().to_wire()
    wire[field] = value
    with pytest.raises(CheckpointError):
        CrawlCheckpoint.from_wire(wire)
