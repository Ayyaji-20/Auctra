from __future__ import annotations

from pathlib import Path

from scrapers.workers.stores import RunOutcomeStore


def test_processed_marker_store_tracks_ids_in_memory():
    store = RunOutcomeStore()
    assert not store.is_processed("1001")
    store.write_marker("1001")
    assert store.is_processed("1001")
    assert not store.is_processed("1002")


def test_processed_marker_store_round_trips_to_file(tmp_path: Path):
    path = tmp_path / "run-1.processed.json"
    store = RunOutcomeStore(path)
    store.write_marker("1001")
    store.write_marker("1002")

    restored = RunOutcomeStore(path)
    assert restored.is_processed("1001")
    assert restored.is_processed("1002")
    assert not restored.is_processed("1003")


def test_processed_marker_store_batches_persist_on_flush(tmp_path: Path):
    path = tmp_path / "run-1.processed.json"
    store = RunOutcomeStore(path)
    store.mark("1001")
    store.mark("1002")
    assert not path.is_file()

    store.flush()
    restored = RunOutcomeStore(path)
    assert restored.is_processed("1001")
    assert restored.is_processed("1002")
