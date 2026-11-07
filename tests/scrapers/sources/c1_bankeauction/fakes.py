"""Offline fakes of the Auctra API for the C1 daemon and listener tests."""

from __future__ import annotations

from types import SimpleNamespace

from services.auctra_api import ApiTransportError


class FakeApi:
    def __init__(self) -> None:
        self.runs: dict[str, SimpleNamespace] = {}
        self.starts: list[str] = []
        self.batches: list[tuple[str, dict, str]] = []
        self.completes: list[dict] = []
        self.fails: list[dict] = []
        self.batch_errors: list[Exception] = []
        self.get_run_error: Exception | None = None

    def start_run(self, request, *, idempotency_key):
        client_run_id = request["clientRunId"]
        self.starts.append(client_run_id)
        created = client_run_id not in self.runs
        if created:
            self.runs[client_run_id] = SimpleNamespace(
                crawl_run_id=f"crawl-{client_run_id}", status="RUNNING", last_accepted_sequence=0
            )
        run = self.runs[client_run_id]
        return SimpleNamespace(crawl_run_id=run.crawl_run_id, created=created, last_accepted_sequence=run.last_accepted_sequence)

    def _by_crawl_id(self, crawl_run_id):
        for run in self.runs.values():
            if run.crawl_run_id == crawl_run_id:
                return run
        run = SimpleNamespace(crawl_run_id=crawl_run_id, status="RUNNING", last_accepted_sequence=0)
        self.runs[crawl_run_id] = run
        return run

    def get_run(self, crawl_run_id):
        if self.get_run_error is not None:
            raise self.get_run_error
        return self._by_crawl_id(crawl_run_id)

    def submit_batch(self, crawl_run_id, batch, *, idempotency_key):
        if self.batch_errors:
            raise self.batch_errors.pop(0)
        run = self._by_crawl_id(crawl_run_id)
        if any(key == idempotency_key for _, _, key in self.batches):
            return SimpleNamespace(created=False)
        assert batch["sequence"] == run.last_accepted_sequence + 1
        run.last_accepted_sequence = batch["sequence"]
        self.batches.append((crawl_run_id, batch, idempotency_key))
        return SimpleNamespace(created=True)

    def complete_run(self, crawl_run_id, request, *, idempotency_key):
        self.completes.append(request)
        self._by_crawl_id(crawl_run_id).status = "COMPLETED"

    def fail_run(self, crawl_run_id, request, *, idempotency_key):
        self.fails.append(request)
        self._by_crawl_id(crawl_run_id).status = "FAILED"


def transient_api_error() -> ApiTransportError:
    return ApiTransportError("connection reset")
