from pathlib import Path

import pytest

from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net.messages import PropertyWorkItem
from utils.identifiers import source_id, validate_run_id


@pytest.mark.parametrize("value", ["", " ", "../outside", "..", ".", "a/b", "a\\b", "C:foo", "CON", "NUL.txt", "a.", "a ", "run.processed"])
def test_invalid_run_ids_cannot_create_paths(tmp_path, value):
    store = LocalFileCheckpointStore(tmp_path / "checkpoints")
    with pytest.raises(ValueError):
        store.path_for(value)


@pytest.mark.parametrize("value", ["run-1", "a.b_2", "00000000-0000-4000-8000-000000000001"])
def test_existing_run_ids_remain_valid(value):
    assert validate_run_id(value) == value


@pytest.mark.parametrize("value", [None, True, False, [], {}, "", "  ", "a/b", 1.5, -1])
def test_source_ids_reject_coercion(value):
    assert source_id(value) is None


@pytest.mark.parametrize("field,value", [("schemaVersion", True), ("discoveredOnPage", True),
                                          ("propertyDetailId", " "), ("clientRunId", "../outside")])
def test_wire_messages_reject_malformed_fields(field, value):
    wire = {"schemaVersion": 1, "clientRunId": "run-1", "propertyDetailId": "p1", "discoveredOnPage": 1}
    wire[field] = value
    with pytest.raises(ValueError):
        PropertyWorkItem.from_wire(wire)
