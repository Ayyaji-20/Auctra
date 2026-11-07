from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from scrapers.sources.baank_net.listener.stores import OutcomeStoreError, RunOutcomeStore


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


def test_outcome_store_missing_file_starts_empty(tmp_path: Path):
    path = tmp_path / "nonexistent.processed.json"
    assert not path.exists()
    store = RunOutcomeStore(path)
    assert not store.is_processed("1001")
    assert store.get_outcome("1001") is None
    assert store.accounted_count == 0
    assert store.outcomes == {}


def test_outcome_store_invalid_json_raises(tmp_path: Path):
    path = tmp_path / "corrupt.json"
    path.write_text("{bad-json-content", encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Invalid JSON"):
        RunOutcomeStore(path)


@pytest.mark.parametrize("outcome", [[], {}, None, 1, True])
def test_outcome_store_non_string_values_raise_domain_error(tmp_path, outcome):
    path = tmp_path / "outcomes.json"
    path.write_text(json.dumps({"outcomes": {"1001": outcome}}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Invalid outcome value"):
        RunOutcomeStore(path)
    with pytest.raises(ValueError, match="outcome must be"):
        RunOutcomeStore().mark("1001", outcome)


def test_outcome_store_root_array_raises(tmp_path: Path):
    path = tmp_path / "array.json"
    path.write_text("[]", encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="must be an object"):
        RunOutcomeStore(path)


def test_outcome_store_invalid_ids_raises(tmp_path: Path):
    path1 = tmp_path / "empty_id.json"
    path1.write_text(json.dumps({"outcomes": {"": "accepted"}}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Property ID must be a non-empty string"):
        RunOutcomeStore(path1)

    path2 = tmp_path / "whitespace_id.json"
    path2.write_text(json.dumps({"outcomes": {"   ": "accepted"}}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Property ID must be a non-empty string"):
        RunOutcomeStore(path2)

    path3 = tmp_path / "legacy_empty_id.json"
    path3.write_text(json.dumps({"propertyDetailIds": [""]}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Legacy property ID list must contain non-empty strings"):
        RunOutcomeStore(path3)


def test_outcome_store_invalid_outcomes_raises(tmp_path: Path):
    path1 = tmp_path / "invalid_outcome.json"
    path1.write_text(json.dumps({"outcomes": {"1001": "unknown_status"}}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Invalid outcome value"):
        RunOutcomeStore(path1)

    path2 = tmp_path / "non_string_outcome.json"
    path2.write_text(json.dumps({"outcomes": {"1001": 123}}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Invalid outcome value"):
        RunOutcomeStore(path2)


def test_outcome_store_conflicting_formats_raises(tmp_path: Path):
    path = tmp_path / "conflicting.json"
    path.write_text(
        json.dumps({"outcomes": {"1001": "accepted"}, "propertyDetailIds": ["1001"]}),
        encoding="utf-8",
    )
    with pytest.raises(OutcomeStoreError, match="Conflicting format"):
        RunOutcomeStore(path)


def test_outcome_store_unsupported_format_raises(tmp_path: Path):
    path = tmp_path / "unsupported.json"
    path.write_text(json.dumps({"somethingElse": 123}), encoding="utf-8")
    with pytest.raises(OutcomeStoreError, match="Unsupported format"):
        RunOutcomeStore(path)


def test_outcome_store_legacy_migrates_accepted_ids(tmp_path: Path):
    path = tmp_path / "legacy.json"
    path.write_text(
        json.dumps({"propertyDetailIds": ["prop-1", "prop-2"]}),
        encoding="utf-8",
    )
    store = RunOutcomeStore(path)
    assert store.is_processed("prop-1")
    assert store.get_outcome("prop-1") == "accepted"
    assert store.is_processed("prop-2")
    assert store.get_outcome("prop-2") == "accepted"
    assert store.accounted_count == 2
    assert store.accepted_count == 2

    # Advance with a new outcome and flush to migrate format on disk
    store.mark("prop-3", "failed")
    store.flush()

    restored = RunOutcomeStore(path)
    assert restored.get_outcome("prop-1") == "accepted"
    assert restored.get_outcome("prop-2") == "accepted"
    assert restored.get_outcome("prop-3") == "failed"
    assert restored.accounted_count == 3


def test_outcome_store_permission_failure_raises(tmp_path: Path):
    path = tmp_path / "unreadable.json"
    path.write_text("{}", encoding="utf-8")
    with patch.object(Path, "read_text", side_effect=PermissionError("Permission denied")):
        with pytest.raises(OutcomeStoreError) as exc_info:
            RunOutcomeStore(path)
        assert isinstance(exc_info.value.__cause__, PermissionError)


def test_outcome_store_persistence_failure_leaves_committed_state_unchanged(tmp_path: Path):
    path = tmp_path / "run.processed.json"
    store = RunOutcomeStore(path)
    store.write_outcome("prop-1", "accepted")
    assert store.is_processed("prop-1")
    assert store.get_outcome("prop-1") == "accepted"
    assert store.accounted_count == 1

    # Stage a pending outcome
    store.mark("prop-2", "skipped")
    assert not store.is_processed("prop-2")
    assert store.get_outcome("prop-2") is None

    # Simulate write error on flush
    with patch("scrapers.sources.baank_net.listener.stores.atomic_write_json", side_effect=OSError("disk error")):
        with pytest.raises(OSError, match="disk error"):
            store.flush()

    # Committed state remains untouched
    assert store.is_processed("prop-1")
    assert store.get_outcome("prop-1") == "accepted"
    assert not store.is_processed("prop-2")
    assert store.get_outcome("prop-2") is None
    assert store.accounted_count == 1
    assert store.outcomes == {"prop-1": "accepted"}

    # Reload from disk confirms only prop-1 is persisted
    reloaded = RunOutcomeStore(path)
    assert reloaded.is_processed("prop-1")
    assert not reloaded.is_processed("prop-2")
    assert reloaded.accounted_count == 1
