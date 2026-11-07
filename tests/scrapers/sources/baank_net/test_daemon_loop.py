"""Tests for the shared daemon state machine."""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest

from scrapers.sources.baank_net.daemon_loop import (
    DaemonContext,
    DaemonState,
    ShutdownController,
    dispatch_daemon_state,
    poll_runtime_config,
    resolve_daemon_state,
)
from scrapers.sources.baank_net.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlPausedError, ScrapeError
from services.auctra_api.runtime_config import ScraperRuntimeConfig
from utils.logger import get_logger

NOW = datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)


def _runtime(
    *,
    status: str = "ACTIVE",
    next_run_at: datetime | None = None,
) -> ScraperRuntimeConfig:
    return ScraperRuntimeConfig(
        status=status,
        next_run_at=next_run_at,
        schedule_interval_seconds=86400,
    )


class FakeClock:
    """Monotonic clock that only advances when the daemon sleeps."""

    def __init__(self) -> None:
        self.elapsed = 0.0

    def monotonic(self) -> float:
        return self.elapsed

    def sleep(self, seconds: float) -> None:
        self.elapsed += max(seconds, 0.001)


def _context(run_crawl=None, clock: FakeClock | None = None) -> DaemonContext:
    fake = clock or FakeClock()
    return DaemonContext(
        config=DaemonConfig(polling_interval_seconds=1),
        run_crawl=run_crawl or MagicMock(),
        shutdown=ShutdownController(),
        logger=get_logger("test.daemon"),
        sleep_fn=fake.sleep,
        monotonic_fn=fake.monotonic,
    )


@pytest.mark.parametrize(
    ("runtime", "expected"),
    [
        (_runtime(), DaemonState.WAIT_SCHEDULE),
        (_runtime(next_run_at=NOW), DaemonState.RUN_CRAWL),
        (None, DaemonState.WAIT_CONFIG_ERROR),
        (_runtime(status="DISABLED"), DaemonState.WAIT_INACTIVE),
        (
            _runtime(next_run_at=datetime(2026, 9, 3, 20, 0, tzinfo=timezone.utc)),
            DaemonState.WAIT_SCHEDULE,
        ),
    ],
)
def test_resolve_daemon_state(runtime, expected):
    state = resolve_daemon_state(runtime, now=NOW, shutdown=ShutdownController())
    assert state is expected


def test_resolve_daemon_state_shutdown_wins():
    shutdown = ShutdownController()
    shutdown.requested = True
    assert (
        resolve_daemon_state(_runtime(), now=NOW, shutdown=shutdown)
        is DaemonState.SHUTDOWN
    )


def test_dispatch_daemon_state_runs_crawl_handler():
    run_crawl = MagicMock()
    ctx = _context(run_crawl)
    runtime = _runtime(next_run_at=NOW)

    assert dispatch_daemon_state(DaemonState.RUN_CRAWL, ctx, runtime=runtime)
    run_crawl.assert_called_once()


def test_dispatch_daemon_state_shutdown_stops_loop():
    assert (
        dispatch_daemon_state(DaemonState.SHUTDOWN, _context(), runtime=_runtime())
        is False
    )


def test_dispatch_daemon_state_rejects_unknown_state():
    with pytest.raises(ValueError):
        dispatch_daemon_state("not-a-state", _context())


@pytest.mark.parametrize(
    "state",
    [
        DaemonState.WAIT_CONFIG_ERROR,
        DaemonState.WAIT_INACTIVE,
        DaemonState.WAIT_SCHEDULE,
    ],
)
def test_dispatch_wait_states_sleep_without_crawling(state):
    run_crawl = MagicMock()
    clock = FakeClock()
    ctx = _context(run_crawl, clock=clock)

    assert dispatch_daemon_state(state, ctx, runtime=_runtime())
    run_crawl.assert_not_called()
    assert clock.elapsed >= ctx.polling_interval_seconds


def test_crawl_pause_does_not_sleep():
    clock = FakeClock()
    ctx = _context(MagicMock(side_effect=CrawlPausedError("paused")), clock=clock)
    runtime = _runtime(next_run_at=NOW)

    assert dispatch_daemon_state(DaemonState.RUN_CRAWL, ctx, runtime=runtime)
    assert clock.elapsed == 0.0


def test_crawl_failure_backs_off_and_keeps_looping():
    clock = FakeClock()
    ctx = _context(MagicMock(side_effect=ScrapeError("boom")), clock=clock)
    runtime = _runtime(next_run_at=NOW)

    assert dispatch_daemon_state(DaemonState.RUN_CRAWL, ctx, runtime=runtime)
    assert clock.elapsed >= ctx.polling_interval_seconds


def test_crawl_success_backs_off_before_next_config_poll():
    clock = FakeClock()
    ctx = _context(MagicMock(), clock=clock)
    runtime = _runtime(next_run_at=NOW)

    assert dispatch_daemon_state(DaemonState.RUN_CRAWL, ctx, runtime=runtime)
    assert clock.elapsed >= ctx.polling_interval_seconds


def test_keyboard_interrupt_requests_shutdown():
    ctx = _context(MagicMock(side_effect=KeyboardInterrupt()))
    runtime = _runtime(next_run_at=NOW)

    assert (
        dispatch_daemon_state(DaemonState.RUN_CRAWL, ctx, runtime=runtime) is False
    )
    assert ctx.shutdown.requested is True


def test_poll_runtime_config_returns_none_on_failure():
    client = MagicMock()
    client.fetch.side_effect = RuntimeError("down")
    assert poll_runtime_config(client, logger=get_logger("test.daemon")) is None
