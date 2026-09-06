from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from ingestion.v1.batching import BatchBuffer, BatchMeta
from ingestion.v1.envelope import build_fail_request
from scrapers.handoff.failure import HandoffError, HandoffFailure
from scrapers.handoff.policy import (
    HandoffAction,
    HandoffDecision,
    classify_handoff_error,
)
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from utils.logger import get_logger, redact_secrets


@dataclass(frozen=True)
class HandoffConfig:
    max_attempts: int = 5
    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 30.0


class PageHandoffCoordinator:
    """Submit page batches with bounded retries and durable-acceptance gating."""

    def __init__(
        self,
        config: HandoffConfig,
        *,
        sleep: Callable[[float], None] = time.sleep,
        logger: logging.Logger | None = None,
        on_retry: Callable[[], None] | None = None,
    ) -> None:
        if config.max_attempts <= 0:
            raise ValueError("max_attempts must be greater than 0")
        if config.base_delay_seconds <= 0:
            raise ValueError("base_delay_seconds must be greater than 0")
        if config.max_delay_seconds < config.base_delay_seconds:
            raise ValueError("max_delay_seconds must be >= base_delay_seconds")

        self._config = config
        self._sleep = sleep
        self._logger = logger or get_logger("handoff")
        self._on_retry = on_retry

    def submit_page_batches(
        self,
        sink: BatchSink,
        batches: list[tuple[dict[str, Any], BatchMeta]],
        *,
        buffer: BatchBuffer,
        page: int,
        crawl_run_id: str | None = None,
    ) -> None:
        for batch, meta in batches:
            self.submit_batch(
                sink,
                batch,
                meta,
                page=page,
                crawl_run_id=crawl_run_id,
            )
            buffer.commit_accepted(meta)

    def submit_batch(
        self,
        sink: BatchSink,
        batch: dict[str, Any],
        meta: BatchMeta,
        *,
        page: int | None = None,
        crawl_run_id: str | None = None,
    ) -> None:
        last_failure: HandoffFailure | None = None

        for attempt in range(1, self._config.max_attempts + 1):
            if attempt > 1 and self._on_retry is not None:
                self._on_retry()
            try:
                sink.accept_batch(batch, meta=meta)
            except Exception as exc:
                decision = classify_handoff_error(exc)
                last_failure = self._describe_failure(
                    decision,
                    exc,
                    meta,
                    page=page,
                    attempt=attempt,
                    crawl_run_id=crawl_run_id,
                )
                if self._is_terminal(decision, attempt):
                    self._fail_handoff(sink, decision, last_failure, cause=exc)
                self._wait_before_retry(decision, meta, attempt=attempt)
                continue

            self._log_accepted(meta, page=page)
            return

        if last_failure is not None:
            raise HandoffError(last_failure)

    def _is_terminal(self, decision: HandoffDecision, attempt: int) -> bool:
        return (
            decision.action is HandoffAction.FAIL
            or attempt == self._config.max_attempts
        )

    def _describe_failure(
        self,
        decision: HandoffDecision,
        exc: Exception,
        meta: BatchMeta,
        *,
        page: int | None,
        attempt: int,
        crawl_run_id: str | None,
    ) -> HandoffFailure:
        request_id = getattr(exc, "request_id", None)
        return HandoffFailure(
            client_run_id=meta.client_run_id,
            batch_id=meta.batch_id,
            sequence=meta.sequence,
            page=page,
            attempt=attempt,
            max_attempts=self._config.max_attempts,
            error_code=decision.error_code,
            message=decision.message,
            retryable=decision.retryable,
            crawl_run_id=crawl_run_id,
            request_id=request_id if isinstance(request_id, str) else None,
        )

    def _fail_handoff(
        self,
        sink: BatchSink,
        decision: HandoffDecision,
        failure: HandoffFailure,
        *,
        cause: Exception,
    ) -> None:
        """Always raises. Reports the terminal failure upstream when possible."""
        self._logger.error(
            "Batch handoff failed permanently: %s",
            failure.log_fields(),
        )
        if decision.action is HandoffAction.FAIL and isinstance(sink, HttpBatchSink):
            self._report_terminal_failure(sink, failure)
        raise HandoffError(failure) from cause

    def _wait_before_retry(
        self,
        decision: HandoffDecision,
        meta: BatchMeta,
        *,
        attempt: int,
    ) -> None:
        delay = self._backoff_delay(attempt)
        self._logger.warning(
            "Batch handoff retry scheduled in %.1fs for batchId=%s seq=%d "
            "attempt=%d/%d error=%s",
            delay,
            meta.batch_id,
            meta.sequence,
            attempt,
            self._config.max_attempts,
            redact_secrets(decision.message),
        )
        self._sleep(delay)

    def _log_accepted(self, meta: BatchMeta, *, page: int | None) -> None:
        self._logger.info(
            "Batch durably accepted batchId=%s seq=%d records=%d page=%s",
            meta.batch_id,
            meta.sequence,
            meta.record_count,
            page,
        )

    def _backoff_delay(self, attempt: int) -> float:
        exponential = self._config.base_delay_seconds * (2 ** (attempt - 1))
        jitter = random.uniform(0.0, min(1.0, self._config.base_delay_seconds))
        return min(exponential + jitter, self._config.max_delay_seconds)

    def _report_terminal_failure(
        self,
        sink: HttpBatchSink,
        failure: HandoffFailure,
    ) -> None:
        try:
            sink.fail_run(
                build_fail_request(
                    ended_at=datetime.now(timezone.utc).replace(microsecond=0),
                    last_attempted_sequence=failure.sequence,
                    last_acknowledged_sequence=max(failure.sequence - 1, 0),
                    code=failure.error_code,
                    message=failure.safe_message(),
                    retryable=False,
                ),
                idempotency_key=f"{failure.client_run_id}:fail:{failure.error_code}",
            )
        except Exception:
            self._logger.warning(
                "Could not report terminal crawl failure for clientRunId=%s",
                failure.client_run_id,
                exc_info=True,
            )
