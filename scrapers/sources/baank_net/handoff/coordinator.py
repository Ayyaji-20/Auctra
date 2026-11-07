from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from dataclasses import dataclass

from ingestion.v1.batching import BatchBuffer, BatchMeta
from scrapers.sources.baank_net.handoff.journal import SubmissionJournal
from scrapers.sources.baank_net.handoff.failure import HandoffError, HandoffFailure
from scrapers.sources.baank_net.handoff.policy import HandoffAction, HandoffDecision, classify_handoff_error
from scrapers.sources.baank_net.handoff.run_lifecycle import report_run_failure
from scrapers.sinks.base import BatchSink
from scrapers.sinks.http_batch import HttpBatchSink
from services.auctra_api.models import BatchAcceptResult, RecordResult
from utils.json_types import JsonObject
from utils.logger import get_logger, redact_secrets


@dataclass(frozen=True)
class HandoffConfig:
    max_attempts: int = 5
    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 30.0

# Submit page batches with bounded retries and durable-acceptance gating.
class PageHandoffCoordinator:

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
        self.before_attempt: Callable[[], None] | None = None
        self.submission_journal: SubmissionJournal | None = None

    def confirm_local_commit(self, meta: BatchMeta) -> None:
        if self.submission_journal is not None:
            self.submission_journal.settled(meta)

    # Handles all the batches for one page.
    def submit_page_batches(
        self,
        sink: BatchSink,
        batches: list[tuple[JsonObject, BatchMeta]],
        *,
        buffer: BatchBuffer,
        page: int,
        crawl_run_id: str | None = None,
    ) -> list[BatchAcceptResult]:
        results: list[BatchAcceptResult] = []
        for batch, meta in batches:
            res = self.submit_batch(
                sink,
                batch,
                meta,
                page=page,
                crawl_run_id=crawl_run_id,
            )
            buffer.commit_accepted(meta)
            self.confirm_local_commit(meta)
            results.append(res)
        return results

    # Submit a single batch to the sink.
    def submit_batch(
        self,
        sink: BatchSink,
        batch: JsonObject,
        meta: BatchMeta,
        *,
        page: int | None = None,
        crawl_run_id: str | None = None,
    ) -> BatchAcceptResult:
        last_failure: HandoffFailure | None = None
        if self.submission_journal is not None:
            self.submission_journal.prepare(batch, meta)

        for attempt in range(1, self._config.max_attempts + 1):
            if self.before_attempt is not None:
                self.before_attempt()
            if attempt > 1 and self._on_retry is not None:
                self._on_retry()
            try:
                result = sink.accept_batch(batch, meta=meta)
            except Exception as exc:
                if self.before_attempt is not None:
                    self.before_attempt()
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
            if result is None:
                records = [
                    r for r in batch.get("records", [])
                    if isinstance(r, dict)
                ]
                results = [
                    RecordResult(
                        record_key=str(r.get("recordKey", "")),
                        status=str(r.get("status", "VALID")),
                        errors=list(r.get("errors", [])),
                    )
                    for r in records
                ]
                result = BatchAcceptResult(
                    crawl_run_id=meta.client_run_id,
                    batch_id=meta.batch_id,
                    sequence=meta.sequence,
                    status="ACCEPTED",
                    record_count=len(records),
                    valid_count=len([r for r in results if not r.invalid]),
                    invalid_count=len([r for r in results if r.invalid]),
                    results=results,
                    created=True,
                )
            if self.submission_journal is not None:
                self.submission_journal.accepted(batch, meta, result)
            return result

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

    # Report the terminal failure upstream when possible.
    def _fail_handoff(
        self,
        sink: BatchSink,
        decision: HandoffDecision,
        failure: HandoffFailure,
        *,
        cause: Exception,
    ) -> None:
        self._logger.error(
            "Batch handoff failed permanently: %s",
            failure.log_fields(),
        )
        if decision.action is HandoffAction.FAIL and isinstance(sink, HttpBatchSink):
            self._report_terminal_failure(sink, failure)
        raise HandoffError(failure) from cause

    # Wait before retrying the batch.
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
        report_run_failure(
            sink,
            client_run_id=failure.client_run_id,
            error_code=failure.error_code,
            message=failure.safe_message(),
            last_attempted_sequence=failure.sequence,
            logger=self._logger,
        )
