"""Issue #13: recoverable batch handoff with bounded retries."""

from __future__ import annotations

import pytest

from ingestion.v1.batching import BatchBuffer, BatchMeta
from scrapers.sources.baank_net.handoff import HandoffConfig, HandoffError, PageHandoffCoordinator
from scrapers.sources.baank_net.work_queue.heartbeat import WorkerControl
from scrapers.sources.baank_net.work_queue.lease import OwnershipUncertainError
from services.auctra_api import ApiEnvelopeError, ApiTransportError
from services.auctra_api.models import BatchAcceptResult, RecordResult
from utils.json_types import JsonObject

CLIENT_RUN_ID = "run-handoff"
SCOPE = {"city": "Bengaluru"}


def _meta(sequence: int = 1) -> BatchMeta:
    batch_id = f"{CLIENT_RUN_ID}:{sequence:04d}"
    return BatchMeta(
        client_run_id=CLIENT_RUN_ID,
        source_name="BAANKNET",
        scope=SCOPE,
        sequence=sequence,
        record_count=1,
        idempotency_key=batch_id,
        batch_id=batch_id,
    )


def _batch(sequence: int = 1) -> JsonObject:
    meta = _meta(sequence)
    return {
        "contractVersion": "1.0",
        "batchId": meta.batch_id,
        "sequence": sequence,
        "records": [],
    }


class _FlakySink:
    def __init__(
        self,
        *,
        failures_before_success: int = 0,
        error: Exception | None = None,
    ) -> None:
        self.failures_before_success = failures_before_success
        self.error = error or ApiTransportError("temporary", status_code=503)
        self.attempts = 0
        self.keys: list[str] = []

    def accept_batch(self, batch: JsonObject, *, meta: BatchMeta) -> None:
        self.attempts += 1
        self.keys.append(meta.idempotency_key)
        if self.attempts <= self.failures_before_success:
            raise self.error
        if isinstance(self.error, ApiEnvelopeError) and self.error.retryable is False:
            raise self.error

    def write_run_summary(self, summary) -> None:  # pragma: no cover - unused
        return None


def test_retries_retryable_failure_then_succeeds():
    sink = _FlakySink(failures_before_success=2)
    sleeps: list[float] = []
    coordinator = PageHandoffCoordinator(
        HandoffConfig(max_attempts=5, base_delay_seconds=0.01, max_delay_seconds=0.05),
        sleep=sleeps.append,
    )

    coordinator.submit_batch(sink, _batch(), _meta(), page=1, crawl_run_id="crawl-1")

    assert sink.attempts == 3
    assert len(sleeps) == 2
    assert sink.keys == [f"{CLIENT_RUN_ID}:0001"] * 3


def test_exhaustion_raises_structured_handoff_error():
    sink = _FlakySink(failures_before_success=10)
    coordinator = PageHandoffCoordinator(
        HandoffConfig(max_attempts=3, base_delay_seconds=0.001, max_delay_seconds=0.001),
        sleep=lambda _delay: None,
    )

    with pytest.raises(HandoffError) as exc_info:
        coordinator.submit_batch(sink, _batch(), _meta(), page=2, crawl_run_id="crawl-2")

    failure = exc_info.value.failure
    assert failure.page == 2
    assert failure.batch_id == f"{CLIENT_RUN_ID}:0001"
    assert failure.sequence == 1
    assert failure.attempt == 3
    assert failure.max_attempts == 3
    assert failure.crawl_run_id == "crawl-2"


def test_permanent_error_does_not_retry():
    sink = _FlakySink(
        failures_before_success=10,
        error=ApiEnvelopeError(
            "denied",
            code="UNAUTHORIZED",
            retryable=False,
            status_code=401,
        ),
    )
    coordinator = PageHandoffCoordinator(
        HandoffConfig(max_attempts=5, base_delay_seconds=0.001, max_delay_seconds=0.001),
        sleep=lambda _delay: None,
    )

    with pytest.raises(HandoffError) as exc_info:
        coordinator.submit_batch(sink, _batch(), _meta())

    assert sink.attempts == 1
    assert exc_info.value.failure.error_code == "UNAUTHORIZED"


def test_page_handoff_commits_only_after_all_batches_accepted():
    sink = _FlakySink(failures_before_success=0)
    buffer = BatchBuffer(
        1,
        client_run_id=CLIENT_RUN_ID,
        source_name="BAANKNET",
        scope=SCOPE,
    )
    batches = [(_batch(1), _meta(1)), (_batch(2), _meta(2))]
    coordinator = PageHandoffCoordinator(
        HandoffConfig(max_attempts=3, base_delay_seconds=0.001, max_delay_seconds=0.001),
        sleep=lambda _delay: None,
    )

    coordinator.submit_page_batches(
        sink,
        batches,
        buffer=buffer,
        page=1,
    )

    assert buffer.last_sequence == 2
    assert buffer.batch_count == 2


def test_failed_second_batch_leaves_buffer_uncommitted():
    class _SecondBatchFails(_FlakySink):
        def accept_batch(self, batch, *, meta):  # type: ignore[override]
            self.attempts += 1
            self.keys.append(meta.idempotency_key)
            if meta.sequence == 2:
                raise ApiTransportError("down", status_code=503)

    sink = _SecondBatchFails()
    buffer = BatchBuffer(
        1,
        client_run_id=CLIENT_RUN_ID,
        source_name="BAANKNET",
        scope=SCOPE,
    )
    coordinator = PageHandoffCoordinator(
        HandoffConfig(max_attempts=1, base_delay_seconds=0.001, max_delay_seconds=0.001),
        sleep=lambda _delay: None,
    )

    with pytest.raises(HandoffError):
        coordinator.submit_page_batches(
            sink,
            [(_batch(1), _meta(1)), (_batch(2), _meta(2))],
            buffer=buffer,
            page=3,
        )

    assert buffer.last_sequence == 1
    assert buffer.batch_count == 1


def test_submit_batch_returns_structured_result():

    expected = BatchAcceptResult(
        crawl_run_id=CLIENT_RUN_ID,
        batch_id=f"{CLIENT_RUN_ID}:0001",
        sequence=1,
        status="ACCEPTED",
        record_count=1,
        valid_count=1,
        invalid_count=0,
        results=[RecordResult(record_key="key-1", status="VALID")],
        created=True,
    )

    class _SinkWithResult:
        def accept_batch(self, batch, *, meta):
            return expected

    coordinator = PageHandoffCoordinator(
        HandoffConfig(max_attempts=1, base_delay_seconds=0.001, max_delay_seconds=0.001),
        sleep=lambda _delay: None,
    )

    res = coordinator.submit_batch(_SinkWithResult(), _batch(1), _meta(1))
    assert res is expected
    assert res.sequence == 1
    assert res.is_replay is False

    buffer = BatchBuffer(1, client_run_id=CLIENT_RUN_ID, source_name="BAANKNET", scope=SCOPE)
    page_results = coordinator.submit_page_batches(
        _SinkWithResult(),
        [(_batch(1), _meta(1))],
        buffer=buffer,
        page=1,
    )
    assert len(page_results) == 1
    assert page_results[0] is expected


def test_ownership_escalation_prevents_remote_submission_retry():
    control = WorkerControl()
    class UncertainSink(_FlakySink):
        def accept_batch(self, batch, *, meta):
            self.attempts += 1
            control.signal_ownership_uncertain()
            raise ApiTransportError("accepted response lost", status_code=503)
    sink = UncertainSink()
    sleeps = []
    handoff = PageHandoffCoordinator(HandoffConfig(), sleep=sleeps.append)
    handoff.before_attempt = control.check
    with pytest.raises(OwnershipUncertainError):
        handoff.submit_batch(sink, _batch(), _meta())
    assert sink.attempts == 1
    assert sleeps == []
