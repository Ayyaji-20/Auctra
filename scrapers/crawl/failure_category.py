"""Pure failure classification for crawl-run summaries."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from scrapers.handoff.failure import HandoffError, HandoffFailure

FailureCategory = Literal["none", "source", "parsing", "validation", "backend"]


@dataclass(frozen=True)
class FailureReport:
    category: FailureCategory
    code: str | None
    message: str | None


def classify_handoff_failure(failure: HandoffFailure) -> FailureReport:
    return FailureReport(
        category="backend",
        code=failure.error_code,
        message=failure.message,
    )


def classify_scrape_error(exc: ScrapeError) -> FailureReport:
    if isinstance(exc, HandoffError):
        return classify_handoff_failure(exc.failure)
    if isinstance(exc, CrawlPausedError):
        return FailureReport(category="none", code="paused", message=str(exc))

    message = str(exc)
    lowered = message.lower()
    if any(
        token in lowered
        for token in (
            "json",
            "parse",
            "missing data object",
            "property list",
            "response must be",
        )
    ):
        return FailureReport(category="parsing", code="parse_error", message=message)
    if "required fields" in lowered:
        return FailureReport(
            category="validation",
            code="mapping_rejected",
            message=message,
        )
    return FailureReport(category="source", code="source_error", message=message)


def classify_run_outcome(
    *,
    scrape_error: BaseException | None,
    handoff_failure: HandoffFailure | None,
    mapping_error_count: int,
    pagination_loop_detected: bool,
    run_aborted: bool,
) -> FailureReport:
    if run_aborted:
        return FailureReport(
            category="none",
            code="interrupted",
            message="Run interrupted by operator signal",
        )
    if isinstance(scrape_error, CrawlPausedError):
        return FailureReport(
            category="none",
            code="paused_by_policy",
            message=str(scrape_error),
        )
    if handoff_failure is not None:
        return classify_handoff_failure(handoff_failure)
    if isinstance(scrape_error, HandoffError):
        return classify_handoff_failure(scrape_error.failure)
    if pagination_loop_detected:
        return FailureReport(
            category="source",
            code="pagination_loop",
            message="Pagination loop detected",
        )
    if scrape_error is not None and isinstance(scrape_error, ScrapeError):
        return classify_scrape_error(scrape_error)
    if mapping_error_count > 0:
        return FailureReport(
            category="none",
            code="mapping_warnings",
            message=f"{mapping_error_count} mapping issue(s) recorded",
        )
    return FailureReport(category="none", code=None, message=None)
