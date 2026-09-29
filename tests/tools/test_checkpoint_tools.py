from __future__ import annotations

import json
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ingestion.v1.constants import CONTRACT_VERSION
from tools.checkpoints import main


SCOPE = {
    "cityId": 3974,
    "cityName": "Bengaluru",
    "bankId": 11,
    "bankName": "Union Bank of India",
    "pageSize": 10,
    "startPage": 1,
}


def _write_checkpoint(
    directory: Path,
    run_id: str,
    *,
    status: str = "active",
    updated_at: str = "2026-01-01T00:00:00+00:00",
) -> Path:
    payload = {
        "clientRunId": run_id,
        "sourceName": "BAANKNET",
        "crawlScope": SCOPE,
        "nextPage": 2,
        "lastCompletedPage": 1,
        "lastAcceptedBatchSequence": 2,
        "contractVersion": CONTRACT_VERSION,
        "status": status,
        "updatedAt": updated_at,
    }
    path = directory / f"{run_id}.json"
    directory.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_delete_is_dry_run_until_apply(tmp_path, capsys):
    path = _write_checkpoint(tmp_path / "checkpoints", "run-1")

    assert main(
        [
            "--checkpoint-dir",
            str(path.parent),
            "delete",
            "--run-id",
            "run-1",
        ]
    ) == 0
    assert path.exists()
    assert "No files changed" in capsys.readouterr().out

    assert main(
        [
            "--checkpoint-dir",
            str(path.parent),
            "delete",
            "--run-id",
            "run-1",
            "--apply",
        ]
    ) == 0
    assert not path.exists()


def test_purge_removes_only_matching_old_completed_checkpoints(tmp_path):
    checkpoint_dir = tmp_path / "checkpoints"
    old_completed = _write_checkpoint(
        checkpoint_dir, "old-completed", status="completed"
    )
    old_active = _write_checkpoint(checkpoint_dir, "old-active")
    recent_updated_at = (
        datetime.now(timezone.utc) - timedelta(days=1)
    ).isoformat()
    new_completed = _write_checkpoint(
        checkpoint_dir,
        "new-completed",
        status="completed",
        updated_at=recent_updated_at,
    )

    assert main(
        [
            "--checkpoint-dir",
            str(checkpoint_dir),
            "purge",
            "--status",
            "completed",
            "--older-than",
            "30d",
            "--apply",
        ]
    ) == 0

    assert not old_completed.exists()
    assert old_active.exists()
    assert new_completed.exists()


def test_validate_reports_invalid_json(tmp_path):
    checkpoint_dir = tmp_path / "checkpoints"
    checkpoint_dir.mkdir()
    (checkpoint_dir / "bad.json").write_text("{bad", encoding="utf-8")

    assert main(["--checkpoint-dir", str(checkpoint_dir), "validate"]) == 1


def test_validate_reports_invalid_timestamp(tmp_path):
    checkpoint_dir = tmp_path / "checkpoints"
    path = _write_checkpoint(checkpoint_dir, "bad-time")
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["updatedAt"] = "not-a-timestamp"
    path.write_text(json.dumps(payload), encoding="utf-8")

    assert main(["--checkpoint-dir", str(checkpoint_dir), "validate"]) == 1


def test_archive_contains_checkpoint_and_batches(tmp_path):
    checkpoint_dir = tmp_path / "checkpoints"
    batch_dir = tmp_path / "batches" / "run-1"
    checkpoint = _write_checkpoint(checkpoint_dir, "run-1")
    batch_dir.mkdir(parents=True)
    (batch_dir / "batch-0001.json").write_text("{}", encoding="utf-8")
    archive_dir = tmp_path / "archives"

    assert main(
        [
            "--checkpoint-dir",
            str(checkpoint_dir),
            "archive",
            "--run-id",
            "run-1",
            "--archive-dir",
            str(archive_dir),
            "--batch-dir",
            str(batch_dir.parent),
            "--apply",
        ]
    ) == 0

    with zipfile.ZipFile(archive_dir / "run-1.zip") as archive:
        assert f"checkpoints/{checkpoint.name}" in archive.namelist()
        assert "batches/run-1/batch-0001.json" in archive.namelist()
