from __future__ import annotations

from collections.abc import Mapping

from ingestion.v1.batching import BatchBuffer
from scrapers.sources.baank_net.listener.types import PendingLease
from utils.json_types import JsonObject


# Build a diagnostic snapshot of in-flight buffer records and SQS leases when a worker encounters a failure.
def recovery_evidence(*, client_run_id: str, crawl_run_id: str | None, problem: str,
                      buffer: BatchBuffer, pending_outcomes: Mapping[str, str],
                      pending_leases: Mapping[str, PendingLease]) -> JsonObject:
    return {"recovery_format_version": 1, "client_run_id": client_run_id,
            "crawl_run_id": crawl_run_id, "recovery_problem": problem,
            "buffer": buffer.recovery_evidence(), "pending_outcomes": dict(pending_outcomes),
            "pending_leases": {
                key: {"property_detail_id": pending.property_detail_id,
                      "receipt_handle": pending.lease.receipt_handle,
                      "stage": pending.lease.stage.value}
                for key, pending in pending_leases.items()}}
