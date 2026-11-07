"""Best-effort crawl run complete/fail reporting with bounded retries."""

from __future__ import annotations

import logging
import json
from pathlib import Path
import random
import time
from collections.abc import Callable
from datetime import datetime, timezone

from ingestion.v1.batching import BatchRunSummary
from ingestion.v1.envelope import build_fail_request
from scrapers.sources.baank_net.handoff.policy import HandoffAction, classify_handoff_error
from scrapers.sinks.http_batch import HttpBatchSink
from services.auctra_api.errors import ApiEnvelopeError
from services.auctra_api.models import CrawlRunStatus
from utils.atomic_json import atomic_write_json
from utils.file_lock import InterProcessFileLock
from utils.json_types import JsonObject
from utils.logger import redact_secrets

SleepFn = Callable[[float], None]


# Report a terminal crawl failure to the API .
def report_run_failure(
    sink: HttpBatchSink,
    *,
    client_run_id: str,
    error_code: str,
    message: str,
    last_attempted_sequence: int = 0,
    logger: logging.Logger,
) -> None:

    acknowledged = _acknowledged_sequence(sink, last_attempted_sequence, logger)
    attempted = max(last_attempted_sequence, acknowledged)
    try:
        sink.fail_run(
            build_fail_request(
                ended_at=datetime.now(timezone.utc).replace(microsecond=0),
                last_attempted_sequence=attempted,
                last_acknowledged_sequence=acknowledged,
                code=error_code,
                message=message,
                retryable=False,
            ),
            idempotency_key=f"{client_run_id}:fail:{error_code}",
        )
        logger.error(
            "Reported crawl failure clientRunId=%s code=%s",
            client_run_id,
            error_code,
        )
    except Exception:
        logger.warning(
            "Could not report terminal crawl failure for clientRunId=%s",
            client_run_id,
            exc_info=True,
        )


# Submit run-complete; return the accepted aligned request, or None on failure.
def report_run_complete_with_retry(
    sink: HttpBatchSink,
    request: JsonObject,
    *,
    idempotency_key: str,
    client_run_id: str,
    logger: logging.Logger,
    max_attempts: int = 3,
    sleep: SleepFn = time.sleep,
    request_path: Path | None = None,
) -> JsonObject | None:
    if max_attempts <= 0:
        raise ValueError("max_attempts must be greater than 0")

    if request_path is None:
        request = _align_complete_request(sink, request, logger)
    else:
        with InterProcessFileLock(request_path.with_suffix(request_path.suffix + ".lock")):
            if request_path.exists():
                saved = json.loads(request_path.read_text(encoding="utf-8"))
                if (not isinstance(saved, dict) or saved.get("formatVersion") != 1
                        or saved.get("clientRunId") != client_run_id
                        or saved.get("idempotencyKey") != idempotency_key
                        or not isinstance(saved.get("request"), dict)):
                    raise ValueError("Invalid persisted completion request")
                request = saved["request"]
            else:
                request = _align_complete_request(sink, request, logger)
                atomic_write_json(request_path, {"formatVersion": 1,
                    "clientRunId": client_run_id, "idempotencyKey": idempotency_key,
                    "request": request})
    last_error: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            sink.complete_run(request, idempotency_key=idempotency_key)
            logger.info(
                "Run-complete accepted clientRunId=%s attempt=%d/%d",
                client_run_id,
                attempt,
                max_attempts,
            )
            return request
        except Exception as exc:
            last_error = exc
            decision = classify_handoff_error(exc)
            if (
                isinstance(exc, ApiEnvelopeError)
                and decision.action is HandoffAction.FAIL
            ):
                logger.error(
                    "Run-complete rejected clientRunId=%s code=%s error=%s",
                    client_run_id,
                    decision.error_code,
                    redact_secrets(decision.message),
                )
                return None
            if attempt == max_attempts:
                break
            delay = min(2.0 ** (attempt - 1), 8.0) + random.uniform(0.1, 0.5)
            logger.warning(
                "Run-complete failed clientRunId=%s attempt=%d/%d error=%s; "
                "retrying in %.1fs",
                client_run_id,
                attempt,
                max_attempts,
                redact_secrets(str(exc)),
                delay,
            )
            sleep(delay)

    logger.critical(
        "Run-complete failed after %d attempt(s) for clientRunId=%s error=%s",
        max_attempts,
        client_run_id,
        redact_secrets(str(last_error)),
        exc_info=last_error,
    )
    return None


def apply_accepted_complete_request(
    summary: BatchRunSummary,
    request: JsonObject,
) -> None:
    """Keep local summary totals identical to the accepted completion request."""
    integer_fields = (
        ("lastSequence", "last_sequence"),
        ("discoveredCount", "discovered_count"),
        ("submittedRecordCount", "submitted_record_count"),
        ("locallyRejectedCount", "locally_rejected_count"),
    )
    for wire_name, attribute in integer_fields:
        value = request.get(wire_name)
        if isinstance(value, int) and not isinstance(value, bool):
            setattr(summary, attribute, value)

    is_complete = request.get("isComplete")
    if isinstance(is_complete, bool):
        summary.is_complete = is_complete
        summary.run_state = "complete" if is_complete else "limited"


# Fetches run status from the server using the sinkÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢s ingestion service.
def _server_status(
    sink: HttpBatchSink, logger: logging.Logger
) -> CrawlRunStatus | None:
    try:
        status = sink.ingestion_service.get_run(sink.crawl_run_id)
    except Exception:
        logger.warning(
            "Could not read crawl run status crawlRunId=%s",
            sink.crawl_run_id,
            exc_info=True,
        )
        return None
    if not isinstance(status.last_accepted_sequence, int):
        return None
    if not isinstance(status.received_count, int):
        return None
    return status


def _acknowledged_sequence(
    sink: HttpBatchSink,
    last_attempted_sequence: int,
    logger: logging.Logger,
) -> int:
    """Use the server's accepted sequence so fail_run matches the crawl run."""
    fallback = max(last_attempted_sequence - 1, 0)
    status = _server_status(sink, logger)
    if status is None:
        return fallback
    if status.last_accepted_sequence != fallback:
        logger.info(
            "Aligning fail_run lastAcknowledgedSequence from %s to server value %s",
            fallback,
            status.last_accepted_sequence,
        )
    return status.last_accepted_sequence


# Make sure the local completion request matches the serverÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢s real totals
def _align_complete_request(
    sink: HttpBatchSink,
    request: JsonObject,
    logger: logging.Logger,
) -> JsonObject:
    status = _server_status(sink, logger)
    if status is None:
        return request
    aligned = dict(request)
    local_sequence = aligned.get("lastSequence")
    local_submitted = aligned.get("submittedRecordCount")
    if (
        local_sequence != status.last_accepted_sequence
        or local_submitted != status.received_count
    ):
        logger.info(
            "Aligning run-complete to server lastSequence=%s receivedCount=%s "
            "(local lastSequence=%s submitted=%s)",
            status.last_accepted_sequence,
            status.received_count,
            local_sequence,
            local_submitted,
        )
    aligned["lastSequence"] = status.last_accepted_sequence
    aligned["submittedRecordCount"] = status.received_count
    discovered = aligned.get("discoveredCount")
    submitted = aligned.get("submittedRecordCount")
    rejected = aligned.get("locallyRejectedCount")
    if not isinstance(rejected, int):
        rejected = 0
    if (
        aligned.get("isComplete") is True
        and isinstance(discovered, int)
        and isinstance(submitted, int)
        and discovered != submitted + rejected
    ):
        logger.info(
            "Downgrading run-complete isComplete: discovered=%s submitted=%s "
            "locallyRejected=%s",
            discovered,
            submitted,
            rejected,
        )
        aligned["isComplete"] = False
    return aligned
