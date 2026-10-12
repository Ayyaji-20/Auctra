# A sink that can accept batches and write run summaries.

from __future__ import annotations

from typing import Protocol, runtime_checkable

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from services.auctra_api.models import BatchAcceptResult
from utils.json_types import JsonObject


class BatchSink(Protocol):
    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> BatchAcceptResult: ...

    def write_run_summary(self, summary: BatchRunSummary) -> None: ...


# A sink that is backed by a server crawl run, which owns limits and accepted sequence.
@runtime_checkable
class ServerBoundSink(Protocol):

    @property
    def crawl_run_id(self) -> str: ...

    @property
    def max_batch_records(self) -> int: ...

    @property
    def server_last_accepted_sequence(self) -> int: ...

    @property
    def max_body_bytes(self) -> int: ...
