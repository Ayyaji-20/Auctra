from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from ingestion.v1.paths import api_contracts_root
from ingestion.v1.validation import ContractValidator, validate_batch_request
from services.auctra_api.models import BatchAcceptResult, RecordResult
from utils.atomic_json import atomic_write_json
from utils.identifiers import run_artifact_path
from utils.json_types import JsonObject

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class LocalBatchFile:
    sequence: int
    path: Path

# Writes contract-valid wire batches to local JSON for dev and offline validation.
class LocalJsonBatchSink:

    def __init__(self, output_dir: Path, *, client_run_id: str, validator: ContractValidator | None = None) -> None:
        self._validator = validator or ContractValidator(api_contracts_root())
        self._run_dir = run_artifact_path(output_dir, client_run_id)
        self._run_dir.mkdir(parents=True, exist_ok=True)
        self._written: list[LocalBatchFile] = []

    @property
    def run_dir(self) -> Path:
        return self._run_dir

    @property
    def written_batches(self) -> list[LocalBatchFile]:
        return list(self._written)

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> BatchAcceptResult:
        validate_batch_request(batch, validator=self._validator)
        path = self._run_dir / f"batch-{meta.sequence:04d}.json"
        is_replay = path.is_file()
        envelope = {
            "sourceName": meta.source_name,
            "clientRunId": meta.client_run_id,
            "crawlScope": meta.scope,
            "idempotencyKey": meta.idempotency_key,
            "recordCount": meta.record_count,
            "request": batch,
        }
        atomic_write_json(path, envelope)
        self._written.append(LocalBatchFile(sequence=meta.sequence, path=path))
        logger.info(
            "Wrote local batch seq=%d records=%d -> %s",
            meta.sequence,
            meta.record_count,
            path,
        )
        records = [
            r for r in batch.get("records", [])
            if isinstance(r, dict)
        ]
        record_results = [
            RecordResult(
                record_key=str(r.get("recordKey", "")),
                status=str(r.get("status", "VALID")),
                errors=list(r.get("errors", [])),
            )
            for r in records
        ]
        valid_count = sum(1 for item in record_results if not item.invalid)
        invalid_count = sum(1 for item in record_results if item.invalid)
        return BatchAcceptResult(
            crawl_run_id=meta.client_run_id,
            batch_id=meta.batch_id,
            sequence=meta.sequence,
            status="ACCEPTED",
            record_count=len(records),
            valid_count=valid_count,
            invalid_count=invalid_count,
            results=record_results,
            created=not is_replay,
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
            "contractVersion": self._validator.contract_version,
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


# Return the highest batch sequence already written for a local run.
def max_accepted_batch_sequence(run_dir: Path) -> int:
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
