from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from ingestion.v1.paths import api_contracts_root
from ingestion.v1.validation import validate_batch_request


@dataclass(frozen=True)
class LocalBatchFile:
    sequence: int
    path: Path


class LocalJsonBatchSink:
    """Writes contract-valid wire batches to local JSON for dev and offline validation."""

    def __init__(self, output_dir: Path, *, client_run_id: str) -> None:
        self._run_dir = output_dir / client_run_id
        self._run_dir.mkdir(parents=True, exist_ok=True)
        self._written: list[LocalBatchFile] = []

    @property
    def run_dir(self) -> Path:
        return self._run_dir

    @property
    def written_batches(self) -> list[LocalBatchFile]:
        return list(self._written)

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None:
        validate_batch_request(batch)
        envelope = {
            "sourceName": meta.source_name,
            "clientRunId": meta.client_run_id,
            "crawlScope": meta.scope,
            "idempotencyKey": meta.idempotency_key,
            "recordCount": meta.record_count,
            "request": batch,
        }
        path = self._run_dir / f"batch-{meta.sequence:04d}.json"
        _atomic_write_json(path, envelope)
        self._written.append(LocalBatchFile(sequence=meta.sequence, path=path))

    def write_run_summary(self, summary: BatchRunSummary) -> None:
        payload = {
            "clientRunId": summary.client_run_id,
            "sourceName": summary.source_name,
            "crawlScope": summary.scope,
            "batchCount": summary.batch_count,
            "submittedRecordCount": summary.submitted_record_count,
            "lastSequence": summary.last_sequence,
            "locallyRejectedCount": summary.locally_rejected_count,
            "batchSequences": summary.batch_sequences,
            "runState": summary.run_state,
            "error": summary.error,
            "contractVersion": _contract_version_from_manifest(),
            "batchPaths": [
                str(item.path.relative_to(self._run_dir))
                for item in sorted(self._written, key=lambda b: b.sequence)
            ],
        }
        _atomic_write_json(self._run_dir / "run-summary.json", payload)


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    tmp_path.replace(path)


def _contract_version_from_manifest() -> str:
    manifest_path = api_contracts_root() / "manifest.json"
    if not manifest_path.is_file():
        return "1.0"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    return str(manifest.get("contractVersion", "1.0"))
