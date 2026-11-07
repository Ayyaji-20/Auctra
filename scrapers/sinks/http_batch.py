# Submits bounded batches to the ingestion API under a started crawl run.

from __future__ import annotations

import logging
from dataclasses import replace

from ingestion.v1.batching import BatchMeta, BatchRunSummary
from services.auctra_api import (
    ApiClientConfig,
    ApiResponseError,
    BatchAcceptResult,
    IngestionService,
    RunStartResult,
)
from utils.json_types import JsonObject
from utils.logger import get_logger, redact_secrets


class HttpBatchSink:

    def __init__(
        self,
        service: IngestionService,
        *,
        client_run_id: str,
        run_start: RunStartResult,
        logger: logging.Logger | None = None,
    ) -> None:
        self._service = service
        self._client_run_id = client_run_id
        self._run_start = run_start
        self._logger = logger or get_logger("ingestion.http_sink")
        self._accepted: list[BatchAcceptResult] = []

    # Start (or idempotently re-attach to) a crawl run and bind a sink to it.
    @classmethod
    def start_run(
        cls,
        config: ApiClientConfig,
        run_start_request: JsonObject,
        *,
        idempotency_key: str,
        logger: logging.Logger | None = None,
    ) -> HttpBatchSink:

        client_run_id = run_start_request.get("clientRunId")
        if not isinstance(client_run_id, str) or not client_run_id:
            raise ValueError("run_start_request must include a non-empty clientRunId")

        service = IngestionService.from_config(config, logger=logger)
        run_start = service.start_run(
            run_start_request, idempotency_key=idempotency_key
        )
        if not run_start.created:
            live = service.get_run(run_start.crawl_run_id)
            run_start = replace(run_start, status=live.status)
            if live.last_accepted_sequence != run_start.last_accepted_sequence:
                logger = logger or get_logger("ingestion.http_sink")
                logger.info(
                    "Refreshed lastAcceptedSequence from %d to %d after crawl run "
                    "re-attach (clientRunId=%s)",
                    run_start.last_accepted_sequence,
                    live.last_accepted_sequence,
                    client_run_id,
                )
                run_start = replace(
                    run_start,
                    last_accepted_sequence=live.last_accepted_sequence,
                )
        if run_start.client_run_id != client_run_id:
            raise ApiResponseError(
                f"Run start echoed clientRunId {run_start.client_run_id!r} "
                f"instead of {client_run_id!r}"
            )

        sink = cls(
            service,
            client_run_id=client_run_id,
            run_start=run_start,
            logger=logger,
        )
        sink._logger.info(
            "Crawl run %s on server (crawlRunId=%s, serverLastAcceptedSequence=%d)",
            "created" if run_start.created else "re-attached",
            run_start.crawl_run_id,
            run_start.last_accepted_sequence,
        )
        return sink

    @property
    def crawl_run_id(self) -> str:
        return self._run_start.crawl_run_id

    @property
    def server_run_status(self) -> str:
        """Live status of the server run (run-start replays always say STARTED)."""
        return self._run_start.status

    @property
    def ingestion_service(self) -> IngestionService:
        return self._service

    @property
    def client_run_id(self) -> str:
        return self._client_run_id

    @property
    def max_batch_records(self) -> int:
        return self._run_start.limits.max_batch_records

    @property
    def max_body_bytes(self) -> int:
        return self._run_start.limits.max_body_bytes

    @property
    def server_last_accepted_sequence(self) -> int:
        return self._run_start.last_accepted_sequence

    @property
    def accepted_batches(self) -> list[BatchAcceptResult]:
        return list(self._accepted)

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> BatchAcceptResult:
        if meta.client_run_id != self.client_run_id:
            raise ValueError(
                f"Batch clientRunId {meta.client_run_id!r} does not match the crawl run "
                f"{self.client_run_id!r} this sink is bound to"
            )

        result = self._service.submit_batch(
            self.crawl_run_id,
            batch,
            idempotency_key=meta.idempotency_key,
        )
        self._accepted.append(result)

        self._logger.info(
            "Batch %s seq=%d records=%d valid=%d invalid=%d",
            "accepted" if result.created else "replayed",
            result.sequence,
            result.record_count,
            result.valid_count,
            result.invalid_count,
        )
        if result.invalid_count:
            # Records the API rejected are reported per key; the batch itself is accepted.
            self._logger.warning(
                "Batch seq=%d had %d invalid record(s): %s",
                result.sequence,
                result.invalid_count,
                ", ".join(result.invalid_record_keys),
            )
        return result

    def fail_run(
        self,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> None:
        self._service.fail_run(
            self.crawl_run_id,
            request,
            idempotency_key=idempotency_key,
        )

    def complete_run(
        self,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> None:
        result = self._service.complete_run(
            self.crawl_run_id,
            request,
            idempotency_key=idempotency_key,
        )
        self._logger.info(
            "Crawl run completed crawlRunId=%s status=%s lastSequence=%d isComplete=%s",
            result.crawl_run_id,
            result.status,
            result.last_accepted_sequence,
            result.is_complete,
        )

    def write_run_summary(self, summary: BatchRunSummary) -> None:
        self._logger.info(
            "Run summary clientRunId=%s crawlRunId=%s batches=%d submitted=%d "
            "discovered=%d isComplete=%s state=%s%s",
            summary.client_run_id,
            self.crawl_run_id,
            summary.batch_count,
            summary.submitted_record_count,
            summary.discovered_count,
            summary.is_complete,
            summary.run_state,
            f" error={redact_secrets(summary.error)}" if summary.error else "",
        )
