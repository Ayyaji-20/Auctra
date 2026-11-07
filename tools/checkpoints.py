from __future__ import annotations

import argparse
import json
import shutil
from hashlib import sha256
import re
import sys
import zipfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterable

from config.settings import Settings
from scrapers.sources.baank_net.artifacts import SIDECAR_SUFFIXES, checkpoint_paths
from scrapers.sources.baank_net.checkpoint import CheckpointError, CrawlCheckpoint
from scrapers.dispatch import dispatch
from scrapers.sources.baank_net import BaankNetConfig
from utils.datetime_utils import parse_iso_instant_utc
from utils.identifiers import run_artifact_path, validate_run_id

_DURATION_RE = re.compile(r"^(?P<value>\d+(?:\.\d+)?)(?P<unit>[mhdw])$")
_DURATION_UNITS = {
    "m": "minutes",
    "h": "hours",
    "d": "days",
    "w": "weeks",
}


@dataclass(frozen=True)
class CheckpointEntry:
    path: Path
    checkpoint: CrawlCheckpoint | None
    error: str | None = None

    @property
    def run_id(self) -> str:
        return self.path.stem

    @property
    def updated_at(self) -> datetime | None:
        if self.checkpoint is None:
            return None
        return _parse_timestamp(self.checkpoint.updated_at)


def checkpoint_entries(checkpoint_dir: Path) -> list[CheckpointEntry]:
    if not checkpoint_dir.exists():
        return []

    entries: list[CheckpointEntry] = []
    for path in checkpoint_paths(checkpoint_dir):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                raise CheckpointError("checkpoint must contain a JSON object")
            checkpoint = CrawlCheckpoint.from_wire(payload)
            _parse_timestamp(checkpoint.updated_at)
            entries.append(CheckpointEntry(path, checkpoint))
        except (OSError, json.JSONDecodeError, CheckpointError, TypeError, ValueError) as exc:
            entries.append(CheckpointEntry(path, None, str(exc)))
    return entries


def select_entries(
    entries: Iterable[CheckpointEntry],
    *,
    run_id: str | None = None,
    source: str | None = None,
    statuses: set[str] | None = None,
    older_than: timedelta | None = None,
    before: datetime | None = None,
) -> list[CheckpointEntry]:
    cutoff = _now() - older_than if older_than is not None else None
    selected: list[CheckpointEntry] = []
    for entry in entries:
        checkpoint = entry.checkpoint
        if run_id is not None and entry.run_id != run_id:
            continue
        if checkpoint is None:
            continue
        if source is not None and checkpoint.source_name.lower() != source.lower():
            continue
        if statuses is not None and checkpoint.status not in statuses:
            continue
        updated_at = entry.updated_at
        if cutoff is not None and (updated_at is None or updated_at >= cutoff):
            continue
        if before is not None and (updated_at is None or updated_at >= before):
            continue
        selected.append(entry)
    return selected


def parse_duration(value: str) -> timedelta:
    match = _DURATION_RE.fullmatch(value.strip().lower())
    if match is None:
        raise argparse.ArgumentTypeError(
            "duration must look like 30d, 12h, 45m, or 2w"
        )
    amount = float(match.group("value"))
    unit = _DURATION_UNITS[match.group("unit")]
    return timedelta(**{unit: amount})


def parse_timestamp(value: str) -> datetime:
    try:
        return _parse_timestamp(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            "timestamp must be ISO-8601, for example 2026-08-01T00:00:00Z"
        ) from exc


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.handler(args))
    except (OSError, ValueError, CheckpointError) as exc:
        parser.error(str(exc))
        return 2


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="checkpointctl",
        description="Inspect, resume, archive, and safely clean crawl checkpoints.",
    )
    parser.add_argument(
        "--checkpoint-dir",
        type=Path,
        default=None,
        help="checkpoint directory (defaults to the source-owned directory when --source is set)",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    list_parser = subparsers.add_parser("list", help="list checkpoint files")
    list_parser.add_argument("--source")
    list_parser.add_argument("--status", help="comma-separated: active,cancelling,cancelled,completed")
    list_parser.set_defaults(handler=_list)

    inspect_parser = subparsers.add_parser("inspect", help="show one checkpoint")
    inspect_parser.add_argument("--run-id", required=True)
    inspect_parser.add_argument("--source")
    inspect_parser.set_defaults(handler=_inspect)

    validate_parser = subparsers.add_parser("validate", help="validate checkpoint JSON")
    validate_parser.add_argument("--source")
    validate_parser.set_defaults(handler=_validate)

    quarantine_parser = subparsers.add_parser(
        "quarantine", help="move invalid checkpoint files aside"
    )
    quarantine_parser.add_argument("--source")
    quarantine_parser.add_argument("--apply", action="store_true")
    quarantine_parser.set_defaults(handler=_quarantine)

    reconcile_parser = subparsers.add_parser(
        "reconcile",
        help="clear a run's leftover hand-off journal and recovery evidence (stop its listener first)",
    )
    reconcile_parser.add_argument("--run-id", required=True)
    reconcile_parser.add_argument("--source")
    reconcile_parser.add_argument("--apply", action="store_true")
    reconcile_parser.set_defaults(handler=_reconcile)

    delete_parser = subparsers.add_parser("delete", help="delete one checkpoint")
    delete_parser.add_argument("--run-id", required=True)
    delete_parser.add_argument("--source")
    delete_parser.add_argument("--apply", action="store_true")
    delete_parser.set_defaults(handler=_delete)

    purge_parser = subparsers.add_parser("purge", help="delete checkpoints by filters")
    _add_filter_arguments(purge_parser)
    purge_parser.add_argument("--apply", action="store_true")
    purge_parser.set_defaults(handler=_purge)

    purge_all_parser = subparsers.add_parser(
        "purge-all", help="delete all checkpoint JSON files"
    )
    purge_all_parser.add_argument("--source")
    purge_all_parser.add_argument("--apply", action="store_true")
    purge_all_parser.set_defaults(handler=_purge_all)

    archive_parser = subparsers.add_parser("archive", help="archive checkpoints and batches")
    archive_parser.add_argument("--run-id", required=True)
    archive_parser.add_argument("--source")
    archive_parser.add_argument("--archive-dir", type=Path, default=None)
    archive_parser.add_argument("--batch-dir", type=Path, default=None)
    archive_parser.add_argument("--apply", action="store_true")
    archive_parser.set_defaults(handler=_archive)

    restore_parser = subparsers.add_parser("restore", help="restore an archive")
    restore_parser.add_argument("--archive", required=True, type=Path)
    restore_parser.add_argument("--output-dir", type=Path, default=Path("."))
    restore_parser.add_argument("--overwrite", action="store_true")
    restore_parser.add_argument("--apply", action="store_true")
    restore_parser.set_defaults(handler=_restore)

    temp_parser = subparsers.add_parser(
        "cleanup-temp", help="remove stale atomic-write temporary files"
    )
    temp_parser.add_argument("--source")
    temp_parser.add_argument("--older-than", type=parse_duration, default=timedelta(hours=1))
    temp_parser.add_argument("--apply", action="store_true")
    temp_parser.set_defaults(handler=_cleanup_temp)

    stats_parser = subparsers.add_parser("stats", help="show checkpoint counts and size")
    stats_parser.add_argument("--source")
    stats_parser.set_defaults(handler=_stats)

    resume_parser = subparsers.add_parser("resume", help="resume a checkpointed source")
    resume_parser.add_argument("--run-id", required=True)
    resume_parser.add_argument("--source", required=True)
    resume_parser.set_defaults(handler=_resume)
    return parser


def _add_filter_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--source")
    parser.add_argument("--status", help="comma-separated: active,cancelling,cancelled,completed")
    parser.add_argument("--older-than", type=parse_duration)
    parser.add_argument("--before", type=parse_timestamp)


def _settings_and_dir(args: argparse.Namespace) -> tuple[Settings, Path]:
    settings = Settings()
    checkpoint_dir = args.checkpoint_dir
    if checkpoint_dir is None:
        source = getattr(args, "source", None)
        source_root = _source_output_root(source)
        if source_root is not None:
            checkpoint_dir = source_root / "checkpoints"
        else:
            checkpoint_dir = Path(settings.ingestion_checkpoint_dir)
    return settings, checkpoint_dir


def _source_output_root(source: str | None) -> Path | None:
    """Resolve source-owned artifact roots without changing generic defaults."""
    if source and source.lower().replace("-", "_") in {"baank_net", "baanknet"}:
        return Path(BaankNetConfig().output_dir)
    return None


def _list(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entries = select_entries(
        checkpoint_entries(checkpoint_dir),
        source=args.source,
        statuses=_statuses(args.status),
    )
    print("run_id | source | status | next_page | updated_at")
    for entry in entries:
        checkpoint = entry.checkpoint
        assert checkpoint is not None
        print(
            f"{entry.run_id} | {checkpoint.source_name} | {checkpoint.status} | "
            f"{checkpoint.next_page} | {checkpoint.updated_at}"
        )
    invalid = sum(entry.checkpoint is None for entry in checkpoint_entries(checkpoint_dir))
    if invalid:
        print(f"Invalid files: {invalid}", file=sys.stderr)
    return 0


def _inspect(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entry = next(
        (item for item in checkpoint_entries(checkpoint_dir) if item.run_id == args.run_id),
        None,
    )
    if entry is None:
        raise ValueError(f"checkpoint not found: {args.run_id}")
    if entry.checkpoint is None:
        raise CheckpointError(f"{entry.path.name}: {entry.error}")
    print(json.dumps(entry.checkpoint.to_wire(), indent=2, ensure_ascii=False))
    return 0


def _validate(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entries = checkpoint_entries(checkpoint_dir)
    invalid = [entry for entry in entries if entry.checkpoint is None]
    for entry in entries:
        if entry.checkpoint is not None:
            print(f"OK {entry.path.name}")
    for entry in invalid:
        print(f"INVALID {entry.path.name}: {entry.error}", file=sys.stderr)
    return 1 if invalid else 0


def _quarantine(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    invalid = [
        entry for entry in checkpoint_entries(checkpoint_dir) if entry.checkpoint is None
    ]
    quarantine_dir = checkpoint_dir / "quarantine"
    for entry in invalid:
        destination = quarantine_dir / entry.path.name
        print(
            f"{'QUARANTINE' if args.apply else 'DRY RUN'} "
            f"{entry.path} -> {destination}"
        )
        if args.apply:
            quarantine_dir.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                raise FileExistsError(f"quarantine file already exists: {destination}")
            entry.path.replace(destination)
    if not args.apply and invalid:
        print("No files changed. Re-run with --apply to execute.")
    return 1 if invalid else 0


def recovery_dir_for(checkpoint_dir: Path, run_id: str) -> Path:
    validate_run_id(run_id)
    return checkpoint_dir / "worker-recovery" / sha256(run_id.encode("utf-8")).hexdigest()


def _describe_recovery_file(path: Path) -> str:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return f"unreadable ({exc})"
    if not isinstance(payload, dict):
        return "unexpected content"
    if path.name.startswith("batch-"):
        meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
        records = payload.get("batch", {}).get("records", []) if isinstance(payload.get("batch"), dict) else []
        return (
            f"hand-off journal: sequence={meta.get('sequence')} stage={payload.get('stage')} "
            f"records={len(records) if isinstance(records, list) else '?'}"
        )
    leases = payload.get("pending_leases")
    return (
        f"recovery evidence: {payload.get('recovery_problem')} "
        f"pendingLeases={len(leases) if isinstance(leases, dict) else '?'}"
    )


def _reconcile(args: argparse.Namespace) -> int:
    """Records behind these files were never acknowledged to SQS, so their messages come back."""
    _, checkpoint_dir = _settings_and_dir(args)
    root = recovery_dir_for(checkpoint_dir, args.run_id)
    files = sorted(root.glob("*.json")) if root.is_dir() else []
    if not files:
        print(f"Nothing to reconcile for run {args.run_id}")
        return 0
    action = "Deleting" if args.apply else "Would delete"
    for path in files:
        print(f"{action} {path.name}: {_describe_recovery_file(path)}")
    if not args.apply:
        print("Re-run with --apply after stopping the run's listener.")
        return 0
    for path in files:
        path.unlink()
    print(
        f"Reconciled run {args.run_id}: messages that were never acknowledged return from "
        "the queue and are processed again."
    )
    return 0


def _delete(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entry = _find_entry(checkpoint_entries(checkpoint_dir), args.run_id)
    if entry.checkpoint is None:
        raise CheckpointError(f"{entry.path.name}: {entry.error}")
    _show_plan([entry], apply=args.apply)
    if args.apply:
        entry.path.unlink()
    return 0


def _purge(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entries = select_entries(
        checkpoint_entries(checkpoint_dir),
        source=args.source,
        statuses=_statuses(args.status),
        older_than=args.older_than,
        before=args.before,
    )
    _show_plan(entries, apply=args.apply)
    if args.apply:
        for entry in entries:
            entry.path.unlink()
    return 0


def _purge_all(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entries = [
        CheckpointEntry(path, None)
        for path in checkpoint_paths(checkpoint_dir)
    ] if checkpoint_dir.exists() else []
    _show_plan(entries, apply=args.apply)
    if args.apply:
        for entry in entries:
            entry.path.unlink()
    return 0


def _archive(args: argparse.Namespace) -> int:
    settings, checkpoint_dir = _settings_and_dir(args)
    entry = _find_entry(checkpoint_entries(checkpoint_dir), args.run_id)
    if entry.checkpoint is None:
        raise CheckpointError(f"{entry.path.name}: {entry.error}")

    archive_dir = args.archive_dir or Path("output/archives")
    batch_dir = args.batch_dir or (
        checkpoint_dir.parent / "batches"
        if checkpoint_dir.name == "checkpoints"
        and checkpoint_dir.parent.name == "baank_net"
        else Path(settings.ingestion_batch_output_dir)
    )
    archive_path = run_artifact_path(archive_dir, args.run_id, ".zip")
    print(f"{'ARCHIVE' if args.apply else 'DRY RUN'} {entry.path} -> {archive_path}")
    if not args.apply:
        return 0
    if archive_path.exists():
        raise FileExistsError(f"archive already exists: {archive_path}")

    archive_dir.mkdir(parents=True, exist_ok=True)
    temporary_path = archive_path.with_suffix(".zip.tmp")
    with zipfile.ZipFile(temporary_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(entry.path, f"checkpoints/{entry.path.name}")
        archive.writestr("archive-manifest.json", json.dumps({"formatVersion": 1, "clientRunId": args.run_id}))
        for suffix in SIDECAR_SUFFIXES:
            sidecar = run_artifact_path(checkpoint_dir, args.run_id, suffix)
            if sidecar.is_file():
                archive.write(sidecar, f"checkpoints/{sidecar.name}")
        recovery_key = sha256(args.run_id.encode("utf-8")).hexdigest()
        recovery_dir = checkpoint_dir / "worker-recovery" / recovery_key
        for path in recovery_dir.rglob("*.json"):
            if not path.resolve().is_relative_to(checkpoint_dir.resolve()):
                raise ValueError("Recovery artifact escapes checkpoint directory")
            archive.write(path, f"checkpoints/worker-recovery/{recovery_key}/{path.relative_to(recovery_dir).as_posix()}")
        run_batch_dir = run_artifact_path(batch_dir, args.run_id)
        if run_batch_dir.exists():
            for path in run_batch_dir.rglob("*"):
                if path.is_file():
                    archive.write(path, f"batches/{args.run_id}/{path.relative_to(run_batch_dir)}")
    temporary_path.replace(archive_path)
    return 0


def _restore(args: argparse.Namespace) -> int:
    if not args.archive.is_file():
        raise ValueError(f"archive not found: {args.archive}")

    with zipfile.ZipFile(args.archive) as archive:
        members = archive.namelist()
        if len(members) != len(set(members)):
            raise ValueError("Duplicate archive members")
        if len(members) > 10000 or sum(info.file_size for info in archive.infolist()) > 512 * 1024 * 1024:
            raise ValueError("Archive exceeds restore limits")
        if any(info.file_size > 64 * 1024 * 1024 for info in archive.infolist()):
            raise ValueError("Archive member exceeds restore limit")
        for member in members:
            _safe_archive_member(member)
            print(f"{'RESTORE' if args.apply else 'DRY RUN'} {member}")
        if not args.apply:
            print("No files changed. Re-run with --apply to execute.")
            return 0

        for member in members:
            destination = args.output_dir / member
            if not destination.resolve().is_relative_to(args.output_dir.resolve()):
                raise ValueError(f"Restore target escapes output directory: {member}")
            if destination.exists() and not args.overwrite:
                raise FileExistsError(
                    f"restore target already exists: {destination}; use --overwrite"
                )
        for member in members:
            destination = args.output_dir / member
            if not destination.resolve().is_relative_to(args.output_dir.resolve()):
                raise ValueError(f"Restore target escapes output directory: {member}")
            destination.parent.mkdir(parents=True, exist_ok=True)
            if member.endswith("/"):
                destination.mkdir(parents=True, exist_ok=True)
                continue
            temporary = destination.with_name(destination.name + ".restore.tmp")
            try:
                with archive.open(member) as source, temporary.open("xb") as target:
                    shutil.copyfileobj(source, target, length=64 * 1024)
                temporary.replace(destination)
            finally:
                temporary.unlink(missing_ok=True)
    return 0


def _cleanup_temp(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    cutoff = _now() - args.older_than
    candidates = [
        path
        for path in checkpoint_dir.glob("*.tmp")
        if path.is_file() and datetime.fromtimestamp(path.stat().st_mtime, timezone.utc) < cutoff
    ] if checkpoint_dir.exists() else []
    for path in candidates:
        print(f"{'DELETE' if args.apply else 'DRY RUN'} {path}")
        if args.apply:
            path.unlink()
    if not args.apply and candidates:
        print("No files changed. Re-run with --apply to execute.")
    return 0


def _stats(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entries = checkpoint_entries(checkpoint_dir)
    counts: dict[str, int] = {"active": 0, "completed": 0, "invalid": 0}
    total_bytes = 0
    for entry in entries:
        total_bytes += entry.path.stat().st_size
        if entry.checkpoint is None:
            counts["invalid"] += 1
        else:
            counts[entry.checkpoint.status] = counts.get(entry.checkpoint.status, 0) + 1
    print(f"directory: {checkpoint_dir}")
    print(f"active: {counts['active']}")
    print(f"completed: {counts['completed']}")
    print(f"cancelling: {counts.get('cancelling', 0)}")
    print(f"cancelled: {counts.get('cancelled', 0)}")
    print(f"invalid: {counts['invalid']}")
    print(f"bytes: {total_bytes}")
    return 0


def _resume(args: argparse.Namespace) -> int:
    _, checkpoint_dir = _settings_and_dir(args)
    entry = _find_entry(checkpoint_entries(checkpoint_dir), args.run_id)
    if entry.checkpoint is None:
        raise CheckpointError(f"{entry.path.name}: {entry.error}")
    if entry.checkpoint.status != "active":
        raise ValueError(f"checkpoint is not resumable: {entry.checkpoint.status}")

    dispatch(args.source, argv=["--resume", args.run_id, "--once"])
    return 0


def _show_plan(entries: list[CheckpointEntry], *, apply: bool) -> None:
    action = "DELETE" if apply else "DRY RUN"
    if not entries:
        print("No matching checkpoints.")
        return
    for entry in entries:
        print(f"{action} {entry.path}")
    if not apply:
        print("No files changed. Re-run with --apply to execute.")


def _safe_archive_member(member: str) -> None:
    path = Path(member)
    if not member or "\\" in member or ":" in member or path.is_absolute() or ".." in path.parts:
        raise ValueError(f"unsafe archive member: {member}")


def _find_entry(entries: list[CheckpointEntry], run_id: str) -> CheckpointEntry:
    validate_run_id(run_id)
    for entry in entries:
        if entry.run_id == run_id:
            return entry
    raise ValueError(f"checkpoint not found: {run_id}")


def _statuses(raw: str | None) -> set[str] | None:
    if raw is None:
        return None
    statuses = {value.strip().lower() for value in raw.split(",") if value.strip()}
    invalid = statuses - {"active", "cancelling", "cancelled", "completed"}
    if invalid:
        raise ValueError(f"invalid status: {', '.join(sorted(invalid))}")
    return statuses


def _parse_timestamp(value: str) -> datetime:
    timestamp = parse_iso_instant_utc(value)
    if timestamp is None:
        raise ValueError(f"Invalid isoformat string: {value!r}")
    return timestamp


def _now() -> datetime:
    return datetime.now(timezone.utc)


if __name__ == "__main__":
    raise SystemExit(main())
