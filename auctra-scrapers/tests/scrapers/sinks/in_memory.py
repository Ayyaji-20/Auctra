from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from services.auctra_api.models import BatchAcceptResult, RecordResult
from utils.json_types import JsonObject


@dataclass
class InMemoryBatchSink:
    """Test double that collects batches without touching the filesystem."""

    batches: list[tuple[JsonObject, BatchMeta]] = field(default_factory=list)
    summaries: list[BatchRunSummary] = field(default_factory=list)
    result_builder: Callable[[JsonObject, BatchMeta], BatchAcceptResult] | None = None

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> BatchAcceptResult:
        is_replay = any(m.sequence == meta.sequence for _, m in self.batches)
        self.batches.append((batch, meta))
        if self.result_builder is not None:
            return self.result_builder(batch, meta)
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
        self.summaries.append(summary)
