from __future__ import annotations

from typing import Protocol, runtime_checkable

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from utils.json_types import JsonObject


class BatchSink(Protocol):
    """Replaceable batch handoff target (local JSON or the ingestion API)."""

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> None: ...

    def write_run_summary(self, summary: BatchRunSummary) -> None: ...


@runtime_checkable
class ServerBoundSink(Protocol):
    """Sink backed by a server crawl run, which owns limits and accepted sequence."""

    @property
    def crawl_run_id(self) -> str: ...

    @property
    def max_batch_records(self) -> int: ...

    @property
    def server_last_accepted_sequence(self) -> int: ...
