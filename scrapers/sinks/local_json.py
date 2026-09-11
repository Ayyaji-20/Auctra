from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from pathlib import Path

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from ingestion.v1.paths import api_contracts_root
from ingestion.v1.validation import validate_batch_request
from utils.atomic_json import atomic_write_json
from utils.json_types import JsonObject

logger = logging.getLogger(__name__)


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

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> None:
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
        atomic_write_json(path, envelope)
        self._written.append(LocalBatchFile(sequence=meta.sequence, path=path))
        logger.info(
            "Wrote local batch seq=%d records=%d -> %s",
            meta.sequence,
            meta.record_count,
            path,
        )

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
            "isComplete": summary.is_complete,
            "discoveredCount": summary.discovered_count,
            "contractVersion": _contract_version_from_manifest(),
            "batchPaths": [
                str(item.path.relative_to(self._run_dir))
                for item in sorted(self._written, key=lambda b: b.sequence)
            ],
        }
        summary_path = self._run_dir / "run-summary.json"
        atomic_write_json(summary_path, payload)
        logger.info(
            "Wrote run summary clientRunId=%s batches=%d submitted=%d locallyRejected=%d -> %s",
            summary.client_run_id,
            summary.batch_count,
            summary.submitted_record_count,
            summary.locally_rejected_count,
            summary_path,
        )


def max_accepted_batch_sequence(run_dir: Path) -> int:
    """Return the highest batch sequence already written for a local run."""
    if not run_dir.is_dir():
        return 0
    last_sequence = 0
    for path in run_dir.glob("batch-*.json"):
        stem = path.stem.removeprefix("batch-")
        try:
            sequence = int(stem)
        except ValueError:
            continue
        last_sequence = max(last_sequence, sequence)
    return last_sequence


def _contract_version_from_manifest() -> str:
    manifest_path = api_contracts_root() / "manifest.json"
    if not manifest_path.is_file():
        return "1.0"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    return str(manifest.get("contractVersion", "1.0"))
