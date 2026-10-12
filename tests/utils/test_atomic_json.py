from __future__ import annotations

import io
import os as os_mod
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from utils.atomic_json import UnconfirmedWriteError, _sync_directory, atomic_write_json


def test_atomic_write_json_round_trip(tmp_path: Path):
    path = tmp_path / "checkpoint.json"
    atomic_write_json(path, {"clientRunId": "run-1"})
    assert path.read_text(encoding="utf-8").find("run-1") >= 0
    leftover = list(tmp_path.glob("*.tmp"))
    assert leftover == []


def test_atomic_write_json_retries_windows_permission_error(tmp_path: Path):
    path = tmp_path / "checkpoint.json"
    attempts = {"n": 0}

    os_replace = os_mod.replace

    def flaky_replace(src, dst):
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise PermissionError(13, "Access is denied")
        os_replace(src, dst)

    with patch("utils.atomic_json.os.replace", side_effect=flaky_replace):
        atomic_write_json(path, {"ok": True})
    assert attempts["n"] == 3
    assert path.is_file()
    assert list(tmp_path.glob("*.tmp")) == []


def test_atomic_write_json_serialization_failure(tmp_path: Path):
    path = tmp_path / "checkpoint.json"

    circular: dict = {}
    circular["self"] = circular

    with pytest.raises(ValueError, match="Circular reference"):
        atomic_write_json(path, circular)

    assert not path.exists()
    assert list(tmp_path.glob("*.tmp")) == []

    class BadObject:
        def __str__(self):
            raise TypeError("Cannot serialize object")

    with pytest.raises(TypeError, match="Cannot serialize object"):
        atomic_write_json(path, {"bad": BadObject()})

    assert not path.exists()
    assert list(tmp_path.glob("*.tmp")) == []


def test_atomic_write_json_write_failure(tmp_path: Path):
    path = tmp_path / "checkpoint.json"

    original_open = open

    def failing_open(file, mode="r", *args, **kwargs):
        if "w" in mode and str(file).endswith(".tmp"):
            mock_file = MagicMock()
            mock_file.__enter__.return_value = mock_file
            mock_file.write.side_effect = OSError("Disk write error")
            return mock_file
        return original_open(file, mode, *args, **kwargs)

    with patch("builtins.open", side_effect=failing_open):
        with pytest.raises(OSError, match="Disk write error"):
            atomic_write_json(path, {"key": "value"})

    assert not path.exists()
    assert list(tmp_path.glob("*.tmp")) == []


def test_atomic_write_json_file_sync_failure(tmp_path: Path):
    path = tmp_path / "checkpoint.json"

    with patch("utils.atomic_json.os.fsync", side_effect=OSError("fsync error")):
        with pytest.raises(OSError, match="fsync error"):
            atomic_write_json(path, {"key": "value"})

    assert not path.exists()
    assert list(tmp_path.glob("*.tmp")) == []


def test_atomic_write_json_replacement_failure(tmp_path: Path):
    path = tmp_path / "checkpoint.json"
    path.write_text('{"initial": true}', encoding="utf-8")

    with patch("utils.atomic_json.os.replace", side_effect=PermissionError("Locked file")):
        with pytest.raises(PermissionError, match="Locked file"):
            atomic_write_json(path, {"initial": False})

    # Original content preserved
    assert path.read_text(encoding="utf-8") == '{"initial": true}'
    # Temp file cleaned up
    assert list(tmp_path.glob("*.tmp")) == []


def test_atomic_write_json_directory_sync_failure(tmp_path: Path):
    path = tmp_path / "checkpoint.json"

    with patch("utils.atomic_json._sync_directory", side_effect=OSError("dir sync failed")):
        with pytest.raises(UnconfirmedWriteError, match="persistence is unconfirmed") as exc_info:
            atomic_write_json(path, {"confirmed": False})

        assert isinstance(exc_info.value, OSError)
        assert isinstance(exc_info.value.__cause__, OSError)

    # Replacement already succeeded before directory synchronization failed
    assert path.exists()
    assert "confirmed" in path.read_text(encoding="utf-8")
    assert list(tmp_path.glob("*.tmp")) == []


def test_atomic_write_json_cleanup_does_not_mask_original_exception(tmp_path: Path):
    path = tmp_path / "checkpoint.json"

    with patch("utils.atomic_json.os.fsync", side_effect=OSError("primary fsync error")):
        with patch.object(Path, "unlink", side_effect=OSError("secondary unlink error")):
            with pytest.raises(OSError, match="primary fsync error"):
                atomic_write_json(path, {"key": "value"})


def test_sync_directory_posix(tmp_path: Path):
    with patch("utils.atomic_json.os.name", "posix"):
        with patch("utils.atomic_json.os.open", return_value=42) as mock_open:
            with patch("utils.atomic_json.os.fsync") as mock_fsync:
                with patch("utils.atomic_json.os.close") as mock_close:
                    _sync_directory(tmp_path)
                    mock_open.assert_called_once()
                    mock_fsync.assert_called_once_with(42)
                    mock_close.assert_called_once_with(42)
