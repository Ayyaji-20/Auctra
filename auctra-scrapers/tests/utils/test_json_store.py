import pytest

from utils.json_store import JsonFileStore, JsonStoreError


def test_create_read_update_delete(tmp_path):
    store = JsonFileStore(tmp_path / "runs")
    assert store.read("run-1") is None
    assert store.update("run-1", lambda data: data) is None

    store.create("run-1", {"count": 1})
    with pytest.raises(FileExistsError):
        store.create("run-1", {"count": 9})

    assert store.update("run-1", lambda data: {**data, "count": data["count"] + 1}) == {"count": 2}
    assert store.read("run-1") == {"count": 2}
    assert store.keys() == ["run-1"]

    store.delete("run-1")
    assert store.read("run-1") is None
    assert store.keys() == []


def test_write_replaces(tmp_path):
    store = JsonFileStore(tmp_path)
    store.write("a", {"v": 1})
    store.write("a", {"v": 2})
    assert store.read("a") == {"v": 2}


def test_rejects_unsafe_keys(tmp_path):
    store = JsonFileStore(tmp_path)
    for key in ["../x", "a/b", "", ".hidden"]:
        with pytest.raises(JsonStoreError):
            store.read(key)


def test_non_object_payload_is_an_error(tmp_path):
    (tmp_path / "bad.json").write_text("[1]", encoding="utf-8")
    with pytest.raises(JsonStoreError):
        JsonFileStore(tmp_path).read("bad")


def test_keys_ignore_lock_and_temp_files(tmp_path):
    store = JsonFileStore(tmp_path)
    store.write("one", {})
    (tmp_path / ".abc.tmp").write_text("x")
    assert store.keys() == ["one"]
