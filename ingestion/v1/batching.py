from __future__ import annotations

import json
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field

from ingestion.v1.constants import V1_LIMITS
from ingestion.v1.envelope import build_batch_request
from utils.json_types import JsonObject

#Batch Meta Data
@dataclass(frozen=True)
class BatchMeta:
    client_run_id: str
    source_name: str
    scope: JsonObject
    sequence: int
    record_count: int
    idempotency_key: str
    batch_id: str


#The final report of the run.
@dataclass
class BatchRunSummary:
    client_run_id: str
    source_name: str
    scope: JsonObject
    batch_count: int = 0
    submitted_record_count: int = 0
    last_sequence: int = 0
    locally_rejected_count: int = 0
    batch_sequences: list[int] = field(default_factory=list)
    run_state: str = "complete"
    error: str | None = None
    is_complete: bool = False
    discovered_count: int = 0


def estimate_body_bytes(batch_request: JsonObject) -> int:
    return len(json.dumps(batch_request, separators=(",", ":")).encode("utf-8"))


def _batch_id(client_run_id: str, sequence: int) -> str:
    return f"{client_run_id}:{sequence:04d}"


# Bounded in-memory buffer that emits v1 wire batches on size or max wait.
class BatchBuffer:

    def __init__(
        self,
        batch_size: int,
        *,
        client_run_id: str,
        source_name: str,
        scope: JsonObject,
        starting_sequence: int = 1,
        monotonic: Callable[[], float] | None = None,
        max_body_bytes: int | None = None,
    ) -> None:
        if batch_size <= 0:
            raise ValueError("batch_size must be greater than 0")
        max_records = V1_LIMITS["maxBatchRecords"]
        if batch_size > max_records:
            raise ValueError(
                f"batch_size {batch_size} exceeds contract maxBatchRecords ({max_records})"
            )

        self._batch_size = batch_size
        self._client_run_id = client_run_id
        self._source_name = source_name
        self._scope = scope
        self._monotonic = monotonic or time.monotonic
        self._max_body_bytes = max_body_bytes or V1_LIMITS["maxBodyBytes"]
        if starting_sequence <= 0:
            raise ValueError("starting_sequence must be greater than 0")
        self._records: list[JsonObject] = []
        self._opened_at: float | None = None
        self._next_commit_sequence = starting_sequence
        self._next_assign_sequence = starting_sequence
        self._submitted_record_count = 0
        self._batch_count = 0
        self._batch_sequences: list[int] = []
        self._unconfirmed: tuple[JsonObject, BatchMeta] | None = None

    @property
    def submitted_record_count(self) -> int:
        return self._submitted_record_count

    @property
    def batch_count(self) -> int:
        return self._batch_count

    @property
    def last_sequence(self) -> int:
        return self._next_commit_sequence - 1

    @property
    def pending_count(self) -> int:
        return len(self._records)
    

    #Tells how many seconds the current batch has been sitting in memory waiting to be sent.
    def pending_age_seconds(self) -> float | None:
        if self._opened_at is None or not self._records:
            return None
        return max(0.0, self._monotonic() - self._opened_at)

    def pending_record_keys(self) -> set[str]:
        return {
            record["recordKey"]
            for record in self._records
            if isinstance(record.get("recordKey"), str)
        }

    def add(self, wire_record: JsonObject) -> list[tuple[JsonObject, BatchMeta]]:
        record_key = wire_record.get("recordKey")
        if not isinstance(record_key, str) or not record_key:
            raise ValueError("wire_record must include a non-empty recordKey")
        pending_keys = {record["recordKey"] for record in self._records}
        if record_key in pending_keys:
            raise ValueError(f"Duplicate recordKey in batch buffer: {record_key}")

        test_batch_id = _batch_id(self._client_run_id, self._next_assign_sequence)
        single_batch = build_batch_request(
            batch_id=test_batch_id, sequence=self._next_assign_sequence, records=[wire_record]
        )
        if estimate_body_bytes(single_batch) > self._max_body_bytes:
            raise ValueError(f"Single record exceeds maxBodyBytes limit of {self._max_body_bytes}")

        flushed = []
        if self._records:
            candidate_batch = build_batch_request(
                batch_id=test_batch_id,
                sequence=self._next_assign_sequence,
                records=self._records + [wire_record],
            )
            if estimate_body_bytes(candidate_batch) > self._max_body_bytes:
                flushed.append(self._prepare_batch())

        if not self._records:
            self._opened_at = self._monotonic()

        self._records.append(wire_record)

        if len(self._records) >= self._batch_size:
            flushed.append(self._prepare_batch())

        return flushed

    def flush(self) -> list[tuple[JsonObject, BatchMeta]]:
        if not self._records:
            return []
        return [self._prepare_batch()]

    def flush_due(
        self,
        max_wait_seconds: float,
    ) -> list[tuple[JsonObject, BatchMeta]]:
        # Flush a partial batch after max_wait_seconds (0 disables).
        if max_wait_seconds <= 0 or not self._records or self._opened_at is None:
            return []
        if self._monotonic() - self._opened_at < max_wait_seconds:
            return []
        return self.flush()

    def recovery_evidence(self) -> JsonObject:
        # Snapshot of the buffer state for crash checkpointing.
        return {
            "pending_records": list(self._records),
            "next_commit_sequence": self._next_commit_sequence,
            "next_assign_sequence": self._next_assign_sequence,
            "unconfirmed_handoff": (
                {"batch": self._unconfirmed[0], "meta": asdict(self._unconfirmed[1])}
                if self._unconfirmed is not None else None
            ),
        }

    def clear_unsubmitted(self) -> None:
        # Discard unsubmitted buffered records while preserving unconfirmed handoff.
        self._records.clear()
        self._opened_at = None


    @property
    def unconfirmed_handoff(self) -> tuple[JsonObject, BatchMeta] | None:
        return self._unconfirmed

    def park_unconfirmed(self, meta: BatchMeta, batch: JsonObject) -> None:
        if self._unconfirmed is not None:
            raise ValueError("unconfirmed handoff already parked")
        if meta.sequence != self._next_commit_sequence:
            raise ValueError(
                f"Cannot park batch sequence {meta.sequence}; "
                f"next expected sequence is {self._next_commit_sequence}"
            )
        if self._next_assign_sequence != meta.sequence + 1:
            raise ValueError(
                f"Cannot park batch sequence {meta.sequence}; "
                f"assign cursor is {self._next_assign_sequence}"
            )
        self._unconfirmed = (batch, meta)

    def commit_accepted(self, meta: BatchMeta) -> None:
        #Record durable acceptance; sequence counters advance only after this.
        if meta.sequence != self._next_commit_sequence:
            raise ValueError(
                f"Cannot commit batch sequence {meta.sequence}; "
                f"next expected sequence is {self._next_commit_sequence}"
            )
        self._next_commit_sequence += 1
        self._batch_count += 1
        self._submitted_record_count += meta.record_count
        self._batch_sequences.append(meta.sequence)
        if self._unconfirmed is not None and self._unconfirmed[1].sequence == meta.sequence:
            self._unconfirmed = None

    def rollback_unaccepted(
        self,
        meta: BatchMeta,
        batch: JsonObject,
    ) -> None:
        if meta.sequence != self._next_commit_sequence:
            raise ValueError(
                f"Cannot rollback batch sequence {meta.sequence}; "
                f"next expected sequence is {self._next_commit_sequence}"
            )
        if self._next_assign_sequence != meta.sequence + 1:
            raise ValueError(
                f"Cannot rollback batch sequence {meta.sequence}; "
                f"assign cursor is {self._next_assign_sequence}"
            )
        records = batch.get("records")
        if not isinstance(records, list):
            raise ValueError("batch must include a records list to rollback")
        restored = [record for record in records if isinstance(record, dict)]
        self._next_assign_sequence = meta.sequence
        self._records = restored
        self._opened_at = self._monotonic() if restored else None
        if self._unconfirmed is not None and self._unconfirmed[1].sequence == meta.sequence:
            self._unconfirmed = None

    def run_summary(
        self,
        *,
        locally_rejected_count: int = 0,
        run_state: str = "complete",
        error: str | None = None,
        is_complete: bool = False,
        discovered_count: int = 0,
    ) -> BatchRunSummary:
        return BatchRunSummary(
            client_run_id=self._client_run_id,
            source_name=self._source_name,
            scope=self._scope,
            batch_count=self._batch_count,
            submitted_record_count=self._submitted_record_count,
            last_sequence=self.last_sequence,
            locally_rejected_count=locally_rejected_count,
            batch_sequences=list(self._batch_sequences),
            run_state=run_state,
            error=error,
            is_complete=is_complete,
            discovered_count=discovered_count,
        )

    def _prepare_batch(self) -> tuple[JsonObject, BatchMeta]:
        sequence = self._next_assign_sequence
        batch_id = _batch_id(self._client_run_id, sequence)
        records = list(self._records)
        batch = build_batch_request(
            batch_id=batch_id, sequence=sequence, records=records
        )
        body_bytes = estimate_body_bytes(batch)
        max_body = self._max_body_bytes
        if body_bytes > max_body:
            raise ValueError(
                f"Batch sequence {sequence} body size {body_bytes} bytes exceeds "
                f"contract maxBodyBytes ({max_body})"
            )

        meta = BatchMeta(
            client_run_id=self._client_run_id,
            source_name=self._source_name,
            scope=self._scope,
            sequence=sequence,
            record_count=len(records),
            idempotency_key=batch_id,
            batch_id=batch_id,
        )
        self._next_assign_sequence += 1
        self._records = []
        self._opened_at = None
        return batch, meta
