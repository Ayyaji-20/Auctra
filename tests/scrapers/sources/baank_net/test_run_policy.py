"""Tests for one-shot run start policy."""

from __future__ import annotations

from datetime import datetime, timezone

from scrapers.base.runtime_config import ScraperRuntimeConfig
from scrapers.sources.baank_net import exit_codes as codes
from scrapers.sources.baank_net.run.policy import evaluate_run_start

NOW = datetime(2026, 9, 5, 12, 0, tzinfo=timezone.utc)


def _runtime(**kwargs) -> ScraperRuntimeConfig:
    defaults = dict(
        status="ACTIVE",
        next_run_at=None,
        schedule_interval_seconds=86400,
    )
    defaults.update(kwargs)
    return ScraperRuntimeConfig(**defaults)


def test_evaluate_run_start_allows_when_next_run_at_is_due():
    decision = evaluate_run_start(_runtime(next_run_at=NOW), now=NOW)
    assert decision.should_crawl is True
    assert decision.exit_code == codes.SUCCESS


def test_evaluate_run_start_skips_when_next_run_at_is_null():
    decision = evaluate_run_start(_runtime(), now=NOW)
    assert decision.should_crawl is False
    assert decision.exit_code == codes.SKIPPED
    assert decision.reason == "no run scheduled (nextRunAt is null)"


def test_evaluate_run_start_skips_when_disabled():
    decision = evaluate_run_start(_runtime(status="DISABLED"), now=NOW)
    assert decision.should_crawl is False
    assert decision.exit_code == codes.SKIPPED
    assert decision.reason is not None


def test_evaluate_run_start_skips_before_next_run_at():
    decision = evaluate_run_start(
        _runtime(next_run_at=datetime(2026, 9, 5, 18, 0, tzinfo=timezone.utc)),
        now=NOW,
    )
    assert decision.should_crawl is False
    assert decision.exit_code == codes.SKIPPED
