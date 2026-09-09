from __future__ import annotations

from unittest.mock import patch

from utils.atomic_json import atomic_write_json


def test_atomic_write_json_round_trip(tmp_path):
    path = tmp_path / "checkpoint.json"
    atomic_write_json(path, {"clientRunId": "run-1"})
    assert path.read_text(encoding="utf-8").find("run-1") >= 0
    leftover = list(tmp_path.glob("*.tmp"))
    assert leftover == []


def test_atomic_write_json_retries_windows_permission_error(tmp_path):
    path = tmp_path / "checkpoint.json"
    attempts = {"n": 0}

    def flaky_replace(src, dst):
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise PermissionError(13, "Access is denied")
        os_replace(src, dst)

    import os as os_mod

    os_replace = os_mod.replace
    with patch("utils.atomic_json.os.replace", side_effect=flaky_replace):
        atomic_write_json(path, {"ok": True})
    assert attempts["n"] == 3
    assert path.is_file()
