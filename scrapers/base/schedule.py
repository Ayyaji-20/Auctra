"""Generic daemon schedule: poll the API's runtime policy and call the source when a run is due."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import datetime, timezone
from enum import Enum
from typing import Protocol

from services.auctra_api.runtime_config import ScraperRuntimeConfig

__all__ = [
    "Due",
    "ShutdownState",
    "describe_due",
    "is_due",
    "run_schedule_loop",
    "sleep_until_shutdown",
    "utc_now",
]

SHUTDOWN_CHECK_SECONDS = 1.0


class Due(str, Enum):
    DUE = "due"
    NO_CONFIG = "no_config"
    INACTIVE = "inactive"
    NOT_SCHEDULED = "not_scheduled"
    NOT_YET = "not_yet"


class ShutdownState(Protocol):
    @property
    def requested(self) -> bool: ...


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def is_due(runtime: ScraperRuntimeConfig | None, now: datetime) -> Due:
    if runtime is None:
        return Due.NO_CONFIG
    if not runtime.is_active:
        return Due.INACTIVE
    if runtime.next_run_at is None:
        return Due.NOT_SCHEDULED
    if now < runtime.next_run_at:
        return Due.NOT_YET
    return Due.DUE


def describe_due(due: Due, runtime: ScraperRuntimeConfig | None) -> str:
    if due is Due.NO_CONFIG:
        return "runtime config unavailable"
    if due is Due.INACTIVE:
        status = runtime.status if runtime is not None else "unknown"
        return f"scraper inactive (status={status!r})"
    if due is Due.NOT_SCHEDULED:
        return "no run scheduled (nextRunAt is null)"
    next_run = (
        runtime.next_run_at.isoformat()
        if runtime is not None and runtime.next_run_at is not None
        else "unknown"
    )
    return f"before scheduled run time ({next_run})"


def sleep_until_shutdown(
    seconds: float,
    shutdown: ShutdownState,
    *,
    sleep_fn: Callable[[float], None] = time.sleep,
    monotonic_fn: Callable[[], float] = time.monotonic,
) -> None:
    """Sleep in short slices so a shutdown request is honoured promptly."""
    deadline = monotonic_fn() + seconds
    while monotonic_fn() < deadline:
        if shutdown.requested:
            return
        remaining = deadline - monotonic_fn()
        sleep_fn(min(SHUTDOWN_CHECK_SECONDS, max(0.0, remaining)))


def run_schedule_loop(
    *,
    poll: Callable[[], ScraperRuntimeConfig | None],
    on_due: Callable[[ScraperRuntimeConfig], bool],
    interval_seconds: float,
    shutdown: ShutdownState,
    logger: logging.Logger,
    on_tick: Callable[[], None] | None = None,
    now_fn: Callable[[], datetime] = utc_now,
    sleep_fn: Callable[[float], None] = time.sleep,
    monotonic_fn: Callable[[], float] = time.monotonic,
) -> None:
    """Loop until shutdown. on_due runs the source's crawl and returns True to wait one
    interval before the next poll. An exception from poll or on_due is logged and the loop
    tries again after one interval; the daemon never dies on one bad tick."""

    def wait() -> None:
        sleep_until_shutdown(
            interval_seconds, shutdown, sleep_fn=sleep_fn, monotonic_fn=monotonic_fn
        )

    while True:
        if on_tick is not None:
            try:
                on_tick()
            except Exception:
                logger.exception("Daemon maintenance callback failed; continuing loop")
        try:
            runtime = poll()
            if shutdown.requested:
                return
            due = is_due(runtime, now_fn())
            if due is Due.DUE:
                assert runtime is not None
                if on_due(runtime):
                    wait()
            else:
                logger.info(
                    "Waiting: %s; sleeping %ss before next config poll",
                    describe_due(due, runtime),
                    interval_seconds,
                )
                wait()
        except Exception:
            logger.exception("Daemon tick failed; retrying after %ss", interval_seconds)
            wait()
        if shutdown.requested:
            return
