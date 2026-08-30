from __future__ import annotations

from dataclasses import dataclass

from scrapers.base.exceptions import ScrapeError
from utils.logger import redact_secrets


@dataclass(frozen=True)
class HandoffFailure:
    """Structured context when a batch cannot be durably accepted."""

    client_run_id: str
    batch_id: str
    sequence: int
    page: int | None
    attempt: int
    max_attempts: int
    error_code: str
    message: str
    retryable: bool
    crawl_run_id: str | None = None
    request_id: str | None = None

    def safe_message(self) -> str:
        return redact_secrets(self.message)

    def log_fields(self) -> dict[str, object]:
        return {
            "clientRunId": self.client_run_id,
            "crawlRunId": self.crawl_run_id,
            "page": self.page,
            "batchId": self.batch_id,
            "sequence": self.sequence,
            "attempt": self.attempt,
            "maxAttempts": self.max_attempts,
            "errorCode": self.error_code,
            "requestId": self.request_id,
            "retryable": self.retryable,
        }


class HandoffError(ScrapeError):
    """Batch handoff failed after bounded retries or a permanent rejection."""

    def __init__(self, failure: HandoffFailure) -> None:
        self.failure = failure
        super().__init__(
            "Batch handoff failed for "
            f"clientRunId={failure.client_run_id} "
            f"batchId={failure.batch_id} "
            f"sequence={failure.sequence} "
            f"code={failure.error_code} "
            f"attempts={failure.attempt}/{failure.max_attempts}"
        )
