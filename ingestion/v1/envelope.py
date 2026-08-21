from __future__ import annotations

from datetime import datetime
from typing import Any

from ingestion.v1.constants import CONTRACT_VERSION
from ingestion.v1.serializer import _to_utc_z


def build_run_start_request(
    *,
    client_run_id: str,
    mode: str,
    scope: dict[str, Any],
    started_at: datetime,
    scraper_version: str,
) -> dict[str, Any]:
    return {
        "contractVersion": CONTRACT_VERSION,
        "clientRunId": client_run_id,
        "mode": mode,
        "scope": scope,
        "startedAt": _to_utc_z(started_at),
        "scraperVersion": scraper_version,
    }


def build_batch_request(
    *,
    batch_id: str,
    sequence: int,
    records: list[dict[str, Any]],
) -> dict[str, Any]:
    return {
        "contractVersion": CONTRACT_VERSION,
        "batchId": batch_id,
        "sequence": sequence,
        "records": records,
    }


def build_complete_request(
    *,
    ended_at: datetime,
    last_sequence: int,
    discovered_count: int,
    submitted_record_count: int,
    locally_rejected_count: int,
    is_complete: bool,
) -> dict[str, Any]:
    return {
        "contractVersion": CONTRACT_VERSION,
        "endedAt": _to_utc_z(ended_at),
        "lastSequence": last_sequence,
        "discoveredCount": discovered_count,
        "submittedRecordCount": submitted_record_count,
        "locallyRejectedCount": locally_rejected_count,
        "isComplete": is_complete,
    }


def build_fail_request(
    *,
    ended_at: datetime,
    last_attempted_sequence: int,
    last_acknowledged_sequence: int,
    code: str,
    message: str,
    retryable: bool,
) -> dict[str, Any]:
    return {
        "contractVersion": CONTRACT_VERSION,
        "endedAt": _to_utc_z(ended_at),
        "lastAttemptedSequence": last_attempted_sequence,
        "lastAcknowledgedSequence": last_acknowledged_sequence,
        "error": {
            "code": code,
            "message": message,
            "retryable": retryable,
        },
    }
