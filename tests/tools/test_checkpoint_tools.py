from __future__ import annotations

import json
import zipfile
from hashlib import sha256

import pytest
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


def test_checkpoint_tools_preserve_sidecars(tmp_path):
    directory = tmp_path / "checkpoints"
    _write_checkpoint(directory, "run-1")
    sidecars = [directory / f"run-1{suffix}" for suffix in
                (".processed.json", ".cancel_req.json", ".complete_req.json")]
    for path in sidecars:
        path.write_text('{"outcomes":{"p1":"accepted"}}', encoding="utf-8")
    for command in ("validate", "quarantine"):
        assert main(["--checkpoint-dir", str(directory), command]) == 0
    assert main(["--checkpoint-dir", str(directory), "purge-all", "--apply"]) == 0
    assert all(path.is_file() for path in sidecars)


def test_archive_restores_outcomes_and_uncertain_payloads(tmp_path):
    directory = tmp_path / "checkpoints"
    _write_checkpoint(directory, "run-1")
    outcome = directory / "run-1.processed.json"
    outcome.write_text('{"outcomes":{"p1":"accepted"}}', encoding="utf-8")
    recovery = directory / "worker-recovery" / sha256(b"run-1").hexdigest() / "batch-1.json"
    recovery.parent.mkdir(parents=True)
    recovery.write_bytes(b'{"idempotency_key":"run-1:0001","stage":"prepared"}')
    archives = tmp_path / "archives"
    assert main(["--checkpoint-dir", str(directory), "archive", "--run-id", "run-1",
                 "--archive-dir", str(archives), "--apply"]) == 0
    restored = tmp_path / "restored"
    assert main(["restore", "--archive", str(archives / "run-1.zip"),
                 "--output-dir", str(restored), "--apply"]) == 0
    assert (restored / "checkpoints" / outcome.name).read_bytes() == outcome.read_bytes()
    assert (restored / "checkpoints" / recovery.relative_to(directory)).read_bytes() == recovery.read_bytes()


@pytest.mark.parametrize("member", ["../escape", "/escape", "C:escape", "checkpoints/../../escape", "a\\..\\escape"])
def test_restore_rejects_unsafe_members_without_writes(tmp_path, member):
    archive_path = tmp_path / "unsafe.zip"
    with zipfile.ZipFile(archive_path, "w") as archive:
        archive.writestr(member, "bad")
    output = tmp_path / "restore"
    with pytest.raises(SystemExit):
        main(["restore", "--archive", str(archive_path), "--output-dir", str(output), "--apply"])
    assert not output.exists()


def test_restore_rejects_oversized_member(tmp_path, monkeypatch):
    archive_path = tmp_path / "oversized.zip"
    with zipfile.ZipFile(archive_path, "w") as archive:
        archive.writestr("checkpoints/run.json", "{}")
    original = zipfile.ZipFile.infolist
    def oversized(self):
        infos = original(self)
        infos[0].file_size = 65 * 1024 * 1024
        return infos
    monkeypatch.setattr(zipfile.ZipFile, "infolist", oversized)
    with pytest.raises(SystemExit):
        main(["restore", "--archive", str(archive_path)])


def test_reconcile_lists_then_clears_a_runs_recovery_files(tmp_path, capsys):
    root = tmp_path / "worker-recovery" / sha256(b"run-x").hexdigest()
    root.mkdir(parents=True)
    (root / "batch-00000002.json").write_text(json.dumps({
        "stage": "prepared", "meta": {"sequence": 2}, "batch": {"records": [{}, {}]},
    }))
    (root / "abc.json").write_text(json.dumps({
        "recovery_problem": "Heartbeat failure", "pending_leases": {"k": {}},
    }))

    assert main(["--checkpoint-dir", str(tmp_path), "reconcile", "--run-id", "run-x"]) == 0
    out = capsys.readouterr().out
    assert "Would delete batch-00000002.json: hand-off journal: sequence=2 stage=prepared records=2" in out
    assert "Would delete abc.json: recovery evidence: Heartbeat failure pendingLeases=1" in out
    assert len(list(root.glob("*.json"))) == 2

    assert main(["--checkpoint-dir", str(tmp_path), "reconcile", "--run-id", "run-x", "--apply"]) == 0
    assert list(root.glob("*.json")) == []


def test_reconcile_with_nothing_to_do(tmp_path, capsys):
    assert main(["--checkpoint-dir", str(tmp_path), "reconcile", "--run-id", "run-y"]) == 0
    assert "Nothing to reconcile" in capsys.readouterr().out
