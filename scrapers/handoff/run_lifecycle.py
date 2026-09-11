"""Best-effort crawl run complete/fail reporting with bounded retries."""

from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from datetime import datetime, timezone

from ingestion.v1.envelope import build_fail_request
from scrapers.sinks.http_batch import HttpBatchSink
from utils.json_types import JsonObject
from utils.logger import redact_secrets

SleepFn = Callable[[float], None]


def report_run_failure(
    sink: HttpBatchSink,
    *,
    client_run_id: str,
    error_code: str,
    message: str,
    last_attempted_sequence: int = 0,
    logger: logging.Logger,
) -> None:
    """Report a terminal crawl failure to the API (best effort, single attempt)."""
    try:
        sink.fail_run(
            build_fail_request(
                ended_at=datetime.now(timezone.utc).replace(microsecond=0),
                last_attempted_sequence=last_attempted_sequence,
                last_acknowledged_sequence=max(last_attempted_sequence - 1, 0),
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


def report_run_complete_with_retry(
    sink: HttpBatchSink,
    request: JsonObject,
    *,
    idempotency_key: str,
    client_run_id: str,
    logger: logging.Logger,
    max_attempts: int = 3,
    sleep: SleepFn = time.sleep,
) -> bool:
    """Submit run-complete to the API; return True when accepted."""
    if max_attempts <= 0:
        raise ValueError("max_attempts must be greater than 0")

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
            return True
        except Exception as exc:
            last_error = exc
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
    return False
