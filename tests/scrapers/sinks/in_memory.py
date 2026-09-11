from __future__ import annotations

from dataclasses import dataclass, field

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from utils.json_types import JsonObject


@dataclass
class InMemoryBatchSink:
    """Test double that collects batches without touching the filesystem."""

    batches: list[tuple[JsonObject, BatchMeta]] = field(default_factory=list)
    summaries: list[BatchRunSummary] = field(default_factory=list)

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> None:
        self.batches.append((batch, meta))

    def write_run_summary(self, summary: BatchRunSummary) -> None:
        self.summaries.append(summary)
