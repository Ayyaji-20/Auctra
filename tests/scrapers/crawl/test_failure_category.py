"""Tests for crawl-run failure classification."""

from __future__ import annotations

from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from scrapers.crawl.failure_category import (
    classify_handoff_failure,
    classify_run_outcome,
    classify_scrape_error,
)
from scrapers.handoff.failure import HandoffError, HandoffFailure


def _handoff_failure(**overrides: object) -> HandoffFailure:
    base = {
        "client_run_id": "run-1",
        "batch_id": "run-1:0001",
        "sequence": 1,
        "page": 2,
        "attempt": 3,
        "max_attempts": 5,
        "error_code": "HTTP_503",
        "message": "upstream unavailable",
        "retryable": True,
    }
    base.update(overrides)
    return HandoffFailure(**base)


def test_classify_handoff_failure_as_backend() -> None:
    report = classify_handoff_failure(_handoff_failure())
    assert report.category == "backend"
    assert report.code == "HTTP_503"


def test_classify_scrape_error_parsing() -> None:
    report = classify_scrape_error(
        ScrapeError("BaankNet response missing data object")
    )
    assert report.category == "parsing"


def test_classify_scrape_error_source() -> None:
    report = classify_scrape_error(ScrapeError("Listing request timed out"))
    assert report.category == "source"


def test_classify_run_outcome_interrupted() -> None:
    report = classify_run_outcome(
        scrape_error=None,
        handoff_failure=None,
        mapping_error_count=0,
        pagination_loop_detected=False,
        run_aborted=True,
    )
    assert report.category == "none"
    assert report.code == "interrupted"


def test_classify_run_outcome_handoff() -> None:
    failure = _handoff_failure()
    report = classify_run_outcome(
        scrape_error=HandoffError(failure),
        handoff_failure=failure,
        mapping_error_count=0,
        pagination_loop_detected=False,
        run_aborted=False,
    )
    assert report.category == "backend"


def test_classify_run_outcome_pagination_loop() -> None:
    report = classify_run_outcome(
        scrape_error=None,
        handoff_failure=None,
        mapping_error_count=0,
        pagination_loop_detected=True,
        run_aborted=False,
    )
    assert report.category == "source"
    assert report.code == "pagination_loop"


def test_classify_run_outcome_paused() -> None:
    report = classify_run_outcome(
        scrape_error=CrawlPausedError("disabled"),
        handoff_failure=None,
        mapping_error_count=0,
        pagination_loop_detected=False,
        run_aborted=False,
    )
    assert report.category == "none"
    assert report.code == "paused_by_policy"
