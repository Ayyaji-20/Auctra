from __future__ import annotations

import threading
import time
from dataclasses import replace

import pytest

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.sources.baank_net.checkpoint import (
    CheckpointError,
    CrawlCheckpoint,
    reconcile_checkpoint_transition,
)
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore

SCOPE = {
    "cityId": 3974,
    "bankId": 11,
    "pageSize": 10,
    "startPage": 1,
}
RUN_STARTED_AT = "2026-09-27T12:00:00+00:00"


def _new_run(client_run_id: str = "run-1") -> CrawlCheckpoint:
    return CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        crawl_scope=SCOPE,
        start_page=1,
        contract_version=CONTRACT_VERSION,
        run_started_at=RUN_STARTED_AT,
    )


def test_reconcile_preserves_daemon_progress_when_worker_commits_stale_sequence():
    # Daemon finished through page 3.
    current = (
        _new_run()
        .after_page_enumerated(completed_page=1, discovered_count=25)
        .after_page_enumerated(completed_page=2, discovered_count=50)
        .after_page_enumerated(completed_page=3, discovered_count=75)
        .mark_enumeration_complete(discovered_count=75, is_complete=True)
    )
    # Stale worker still thinks page 1, sequence 1.
    stale = (
        _new_run()
        .after_page_enumerated(completed_page=1, discovered_count=25)
        .with_last_accepted_batch_sequence(1)
    )

    merged = reconcile_checkpoint_transition(current, stale)
    assert merged.next_page == 4
    assert merged.last_completed_page == 3
    assert merged.discovered_count == 75
    assert merged.enumeration_complete is True
    assert merged.last_accepted_batch_sequence == 1


def test_reconcile_preserves_newer_sequence_when_stale_discovery_arrives():
    current = _new_run().with_last_accepted_batch_sequence(5)
    stale_discovery = _new_run().after_page_enumerated(
        completed_page=2,
        discovered_count=40,
    )

    merged = reconcile_checkpoint_transition(current, stale_discovery)
    assert merged.last_accepted_batch_sequence == 5
    assert merged.next_page == 3
    assert merged.last_completed_page == 2
    assert merged.discovered_count == 40


def test_reconcile_completed_status_survives_delayed_daemon_write():
    completed = _new_run().mark_completed(
        ended_at="2026-09-27T12:00:00+00:00",
        discovered_count=75,
        submitted_record_count=70,
        locally_rejected_count=5,
        is_complete=True,
        last_accepted_batch_sequence=3,
    )
    delayed = (
        _new_run()
        .after_page_enumerated(completed_page=3, discovered_count=75)
        .mark_enumeration_complete(discovered_count=75, is_complete=True)
    )

    merged = reconcile_checkpoint_transition(completed, delayed)
    assert merged.status == "completed"
    assert merged.ended_at == "2026-09-27T12:00:00+00:00"
    assert merged.submitted_record_count == 70
    assert merged.is_complete is True
    assert merged.last_accepted_batch_sequence == 3


def test_worker_completion_false_overrides_prior_enumeration_true(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(_new_run())
    store.update(
        "run-1",
        lambda current: current.mark_enumeration_complete(
            discovered_count=2,
            is_complete=True,
        ),
    )

    finalized = store.finalize(
        "run-1",
        discovered_count=1,
        submitted_record_count=2,
        locally_rejected_count=0,
        is_complete=False,
        last_accepted_batch_sequence=2,
    )

    assert finalized is not None
    assert finalized.status == "completed"
    assert finalized.is_complete is False
    assert finalized.submitted_record_count == 2


def test_final_false_survives_delayed_daemon_enumeration_write(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(_new_run())
    finalized = store.finalize(
        "run-1",
        discovered_count=1,
        submitted_record_count=2,
        locally_rejected_count=0,
        is_complete=False,
        last_accepted_batch_sequence=2,
    )
    assert finalized is not None

    delayed = store.update(
        "run-1",
        lambda current: current.mark_enumeration_complete(
            discovered_count=2,
            is_complete=True,
        ),
    )

    assert delayed is not None
    assert delayed.status == "completed"
    assert delayed.discovered_count == 1
    assert delayed.is_complete is False
    assert delayed.submitted_record_count == 2


def test_reconcile_rejects_conflicting_crawl_run_id():
    current = _new_run().with_crawl_run_id("server-a")
    proposed = _new_run().with_crawl_run_id("server-b")
    try:
        reconcile_checkpoint_transition(current, proposed)
        raise AssertionError("expected CheckpointError")
    except CheckpointError as exc:
        assert "Conflicting checkpoint crawl_run_id" in str(exc)


def test_worker_sequence_commit_does_not_erase_daemon_enumeration(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(_new_run())
    store.update(
        "run-1",
        lambda current: current.after_page_enumerated(
            completed_page=1,
            discovered_count=25,
        ),
    )
    store.update(
        "run-1",
        lambda current: (
            current.after_page_enumerated(completed_page=2, discovered_count=50)
            .after_page_enumerated(completed_page=3, discovered_count=75)
            .mark_enumeration_complete(discovered_count=75, is_complete=True)
        ),
    )

    updated = store.update(
        "run-1",
        lambda current: current.with_last_accepted_batch_sequence(1),
    )
    assert updated is not None
    assert updated.next_page == 4
    assert updated.last_completed_page == 3
    assert updated.discovered_count == 75
    assert updated.enumeration_complete is True
    assert updated.last_accepted_batch_sequence == 1

    reloaded = LocalFileCheckpointStore(tmp_path / "checkpoints").load("run-1")
    assert reloaded == updated


def test_stale_save_of_page1_cache_cannot_rewind_progress(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(_new_run())
    store.update(
        "run-1",
        lambda current: (
            current.after_page_enumerated(completed_page=3, discovered_count=75)
            .mark_enumeration_complete(discovered_count=75, is_complete=True)
            .with_last_accepted_batch_sequence(2)
        ),
    )
    stale_cache = (
        _new_run()
        .after_page_enumerated(completed_page=1, discovered_count=25)
        .with_last_accepted_batch_sequence(1)
    )
    store.save(stale_cache)

    loaded = store.load("run-1")
    assert loaded is not None
    assert loaded.next_page == 4
    assert loaded.last_completed_page == 3
    assert loaded.discovered_count == 75
    assert loaded.enumeration_complete is True
    assert loaded.last_accepted_batch_sequence == 2


def test_locked_writers_serialize_and_both_changes_survive(tmp_path):
    checkpoint_dir = tmp_path / "checkpoints"
    base = LocalFileCheckpointStore(checkpoint_dir)
    base.create(_new_run())

    entered_read = threading.Event()
    allow_continue = threading.Event()
    errors: list[BaseException] = []

    def after_read(_current: CrawlCheckpoint) -> None:
        entered_read.set()
        if not allow_continue.wait(timeout=5):
            raise TimeoutError("writer was not released")

    paused = LocalFileCheckpointStore(
        checkpoint_dir,
        after_locked_read=after_read,
    )
    other = LocalFileCheckpointStore(checkpoint_dir)

    def commit_sequence() -> None:
        try:
            paused.update(
                "run-1",
                lambda current: current.with_last_accepted_batch_sequence(1),
            )
        except BaseException as exc:  # noqa: BLE001 - collect for main thread
            errors.append(exc)

    def finish_enumeration() -> None:
        try:
            if not entered_read.wait(timeout=5):
                raise TimeoutError("paused writer never entered locked read")
            other.update(
                "run-1",
                lambda current: (
                    current.after_page_enumerated(
                        completed_page=3,
                        discovered_count=75,
                    ).mark_enumeration_complete(
                        discovered_count=75,
                        is_complete=True,
                    )
                ),
            )
        except BaseException as exc:  # noqa: BLE001 - collect for main thread
            errors.append(exc)

    sequence_thread = threading.Thread(target=commit_sequence)
    discovery_thread = threading.Thread(target=finish_enumeration)
    sequence_thread.start()
    assert entered_read.wait(timeout=5)
    discovery_thread.start()
    time.sleep(0.1)
    allow_continue.set()
    sequence_thread.join(timeout=5)
    discovery_thread.join(timeout=5)
    assert errors == []

    loaded = base.load("run-1")
    assert loaded is not None
    assert loaded.last_accepted_batch_sequence == 1
    assert loaded.next_page == 4
    assert loaded.last_completed_page == 3
    assert loaded.discovered_count == 75
    assert loaded.enumeration_complete is True


def test_finalize_then_delayed_discovery_keeps_completed(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(_new_run())
    store.update(
        "run-1",
        lambda current: current.mark_enumeration_complete(
            discovered_count=75,
            is_complete=True,
        ),
    )
    finalized = store.finalize(
        "run-1",
        ended_at="2026-09-27T12:00:00+00:00",
        discovered_count=75,
        submitted_record_count=70,
        locally_rejected_count=5,
        is_complete=True,
        last_accepted_batch_sequence=1,
    )
    assert finalized is not None
    assert finalized.status == "completed"

    delayed = store.update(
        "run-1",
        lambda current: current.after_page_enumerated(
            completed_page=3,
            discovered_count=75,
        ),
    )
    assert delayed is not None
    assert delayed.status == "completed"
    assert delayed.ended_at == "2026-09-27T12:00:00+00:00"
    assert delayed.submitted_record_count == 70
    assert delayed.last_accepted_batch_sequence == 1


def test_create_is_create_only(tmp_path):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    store.create(_new_run())
    try:
        store.create(_new_run())
        raise AssertionError("expected CheckpointError")
    except CheckpointError as exc:
        assert "already exists" in str(exc)


def test_stale_worker_update_preserves_sealed_ledger():
    base = _new_run()
    sealed = base.with_enqueued_ids(["a"]).mark_enumeration_complete()
    merged = reconcile_checkpoint_transition(sealed, base.with_last_accepted_batch_sequence(3))
    assert merged.expected_ids_state == "sealed"
    assert merged.expected_unique_count == 1
    assert merged.enqueued_ids == {"a"}
    assert merged.last_accepted_batch_sequence == 3


def test_stale_discovery_cannot_extend_sealed_ledger():
    base = _new_run()
    sealed = base.with_enqueued_ids(["a"]).mark_enumeration_complete()
    with pytest.raises(CheckpointError, match="sealed"):
        reconcile_checkpoint_transition(sealed, base.with_enqueued_ids(["b"]))
    with pytest.raises(CheckpointError, match="sealed"):
        reconcile_checkpoint_transition(sealed, replace(sealed, expected_unique_count=2))
