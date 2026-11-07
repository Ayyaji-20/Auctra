from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Callable, Protocol

from scrapers.sources.baank_net.daemon_config import DaemonConfig
from scrapers.base.exceptions import CrawlCancelledError, CrawlPausedError, ScrapeError
from services.auctra_api.runtime_config import ScraperRuntimeConfig, log_runtime_policy
from scrapers.base.schedule import (
    Due,
    describe_due,
    is_due,
    run_schedule_loop,
    sleep_until_shutdown,
    utc_now,
)
from scrapers.sources.baank_net.handoff import HandoffError
from utils.interrupt_signals import install_interrupt_handlers
from utils.logger import get_logger


# States of the daemon.
class DaemonState(str, Enum):
    SHUTDOWN = "shutdown"
    WAIT_CONFIG_ERROR = "wait_config_error"
    WAIT_INACTIVE = "wait_inactive"
    WAIT_SCHEDULE = "wait_schedule"
    RUN_CRAWL = "run_crawl"


@dataclass
class ShutdownController:
    requested: bool = False

    def install_handlers(self) -> None:
        install_interrupt_handlers(self._on_signal)

    def _on_signal(self, _signum: int, _frame: object) -> None:
        self.requested = True
        raise KeyboardInterrupt


class RuntimeConfigSource(Protocol):
    def fetch(self) -> ScraperRuntimeConfig: ...


# Everything a state handler needs, so handlers stay single-argument.
@dataclass
class DaemonContext:

    config: DaemonConfig
    run_crawl: Callable[[], None]
    shutdown: ShutdownController = field(default_factory=ShutdownController)
    logger: logging.Logger = field(default_factory=lambda: get_logger("daemon"))
    now_fn: Callable[[], datetime] = utc_now
    sleep_fn: Callable[[float], None] = time.sleep
    monotonic_fn: Callable[[], float] = time.monotonic

    @property
    def polling_interval_seconds(self) -> int:
        return self.config.polling_interval_seconds

    def sleep_until_next_poll(self) -> None:
        sleep_polling_interval(
            self.polling_interval_seconds,
            self.shutdown,
            sleep_fn=self.sleep_fn,
            monotonic_fn=self.monotonic_fn,
        )


def sleep_polling_interval(
    seconds: int,
    shutdown: ShutdownController,
    *,
    sleep_fn: Callable[[float], None] = time.sleep,
    monotonic_fn: Callable[[], float] = time.monotonic,
) -> None:
    sleep_until_shutdown(seconds, shutdown, sleep_fn=sleep_fn, monotonic_fn=monotonic_fn)


_DUE_STATES = {
    Due.DUE: DaemonState.RUN_CRAWL,
    Due.NO_CONFIG: DaemonState.WAIT_CONFIG_ERROR,
    Due.INACTIVE: DaemonState.WAIT_INACTIVE,
    Due.NOT_SCHEDULED: DaemonState.WAIT_SCHEDULE,
    Due.NOT_YET: DaemonState.WAIT_SCHEDULE,
}


def resolve_daemon_state(
    runtime: ScraperRuntimeConfig | None,
    *,
    now: datetime,
    shutdown: ShutdownController,
) -> DaemonState:
    if shutdown.requested:
        return DaemonState.SHUTDOWN
    return _DUE_STATES[is_due(runtime, now)]


def describe_wait_reason(
    state: DaemonState,
    runtime: ScraperRuntimeConfig | None,
) -> str:
    if state is DaemonState.WAIT_CONFIG_ERROR:
        return describe_due(Due.NO_CONFIG, runtime)
    if state is DaemonState.WAIT_INACTIVE:
        return describe_due(Due.INACTIVE, runtime)
    if runtime is not None and runtime.next_run_at is None:
        return describe_due(Due.NOT_SCHEDULED, runtime)
    return describe_due(Due.NOT_YET, runtime)


# Fetch runtime policy. A daemon must survive a flaky control-plane.
def poll_runtime_config(
    config_client: RuntimeConfigSource,
    *,
    logger: logging.Logger,
) -> ScraperRuntimeConfig | None:
    try:
        return config_client.fetch()
    except Exception:
        logger.exception("Could not fetch runtime config")
        return None


# Handles the waiting states.
def handle_wait(
    ctx: DaemonContext,
    *,
    state: DaemonState,
    runtime: ScraperRuntimeConfig | None,
) -> None:
    ctx.logger.info(
        "Waiting: %s; sleeping %ss before next config poll",
        describe_wait_reason(state, runtime),
        ctx.polling_interval_seconds,
    )
    ctx.sleep_until_next_poll()


# Run the crawl.
def handle_run_crawl(
    ctx: DaemonContext,
    *,
    runtime: ScraperRuntimeConfig | None = None,
) -> None:
    if runtime is not None:
        log_runtime_policy(ctx.logger, runtime)
    try:
        ctx.run_crawl()
    except CrawlPausedError:
        ctx.logger.info("Crawl paused; returning to config wait loop")
        return
    except CrawlCancelledError as exc:
        ctx.logger.warning("Crawl cancelled (%s); returning to config wait loop", exc)
        return
    except ScrapeError as exc:
        label = (
            "Batch handoff failed" if isinstance(exc, HandoffError) else "Crawl failed"
        )
        ctx.logger.exception("%s; daemon will retry after poll interval", label)
        ctx.sleep_until_next_poll()
        return
    except KeyboardInterrupt:
        ctx.shutdown.requested = True
        return
    ctx.logger.info(
        "Crawl finished; sleeping %ss before next config poll",
        ctx.polling_interval_seconds,
    )
    ctx.sleep_until_next_poll()


# Handle one daemon state. Returns False when the loop should exit.
def dispatch_daemon_state(
    state: DaemonState,
    ctx: DaemonContext,
    *,
    runtime: ScraperRuntimeConfig | None = None,
) -> bool:
    match state:
        case DaemonState.SHUTDOWN:
            return False
        case DaemonState.RUN_CRAWL:
            handle_run_crawl(ctx, runtime=runtime)
        case (
            DaemonState.WAIT_CONFIG_ERROR
            | DaemonState.WAIT_INACTIVE
            | DaemonState.WAIT_SCHEDULE
        ):
            handle_wait(ctx, state=state, runtime=runtime)
        case _:
            raise ValueError(f"Unhandled daemon state: {state}")
    return not ctx.shutdown.requested


# Main function that keeps the daemon running.
def run_daemon_loop(
    *,
    daemon_config: DaemonConfig,
    config_client: RuntimeConfigSource,
    run_crawl: Callable[[], None],
    logger_name: str,
    shutdown: ShutdownController | None = None,
    now_fn: Callable[[], datetime] | None = None,
    sleep_fn: Callable[[float], None] | None = None,
    maintenance_callback: Callable[[], None] | None = None,
) -> None:
    """Poll runtime config and drive the state machine until shutdown."""
    ctx = DaemonContext(
        config=daemon_config,
        run_crawl=run_crawl,
        shutdown=shutdown or ShutdownController(),
        logger=get_logger(logger_name),
        now_fn=now_fn or utc_now,
        sleep_fn=sleep_fn or time.sleep,
    )
    if shutdown is None:
        ctx.shutdown.install_handlers()

    ctx.logger.info(
        "Daemon starting (poll=%ss, checkpointMaxAge=%sh)",
        daemon_config.polling_interval_seconds,
        daemon_config.checkpoint_max_age_hours,
    )

    def on_due(runtime: ScraperRuntimeConfig) -> bool:
        handle_run_crawl(ctx, runtime=runtime)
        return False

    try:
        run_schedule_loop(
            poll=lambda: poll_runtime_config(config_client, logger=ctx.logger),
            on_due=on_due,
            interval_seconds=daemon_config.polling_interval_seconds,
            shutdown=ctx.shutdown,
            logger=ctx.logger,
            on_tick=maintenance_callback,
            now_fn=ctx.now_fn,
            sleep_fn=ctx.sleep_fn,
            monotonic_fn=ctx.monotonic_fn,
        )
    except KeyboardInterrupt:
        ctx.shutdown.requested = True

    ctx.logger.warning("Daemon shutting down")

