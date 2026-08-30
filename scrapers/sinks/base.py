from __future__ import annotations

from typing import Any, Protocol

from ingestion.v1.batching import BatchMeta, BatchRunSummary


class BatchSink(Protocol):
    """Replaceable batch handoff target (local JSON now, HTTP API in M3)."""

    def accept_batch(self, batch: dict[str, Any], *, meta: BatchMeta) -> None: ...

    def write_run_summary(self, summary: BatchRunSummary) -> None: ...
