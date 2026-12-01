from __future__ import annotations

import time
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from scrapers.base.exit_codes import CONFIG_FAILURE
from scrapers.supervisor.jobs import ChildJob
from scrapers.supervisor.processes import ChildHandle, start_child, stop_children
from utils.logger import get_logger
from utils.shutdown import ShutdownFlag

logger = get_logger("scrapers.supervisor")

_POLL_SECONDS = 0.25


@dataclass(frozen=True)
class RestartPolicy:
    max_restarts: int = 5
    window_seconds: float = 1800.0
    base_delay_seconds: float = 1.0
    max_delay_seconds: float = 60.0

    def delay(self, attempt: int) -> float:
        if self.base_delay_seconds <= 0:
            return 0.0
        return min(self.base_delay_seconds * (2 ** max(attempt - 1, 0)), self.max_delay_seconds)


@dataclass
class _Supervision:
    policy: RestartPolicy
    clock: Callable[[], float]
    running: list[ChildHandle] = field(default_factory=list)
    pending: list[tuple[float, ChildJob]] = field(default_factory=list)
    history: dict[str, deque[float]] = field(default_factory=dict)
    stopped_sources: set[str] = field(default_factory=set)
    last_failure_code: int = 1

    def live_sources(self) -> set[str]:
        return {h.job.source for h in self.running} | {job.source for _, job in self.pending}

    def record_restart(self, label: str) -> int:
        now = self.clock()
        times = self.history.setdefault(label, deque())
        while times and now - times[0] >= self.policy.window_seconds:
            times.popleft()
        times.append(now)
        return len(times)


def run_supervisor(
    jobs: Sequence[ChildJob],
    *,
    start_job: Callable[[ChildJob], ChildHandle] = start_child,
    policy: RestartPolicy | None = None,
    shutdown: ShutdownFlag | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Run every job; a source that keeps failing is stopped alone, the rest keep running."""
    logger.info("Supervisor started (%s)", ", ".join(job.label for job in jobs))
    flag = shutdown or ShutdownFlag().install()
    state = _Supervision(policy=policy or RestartPolicy(), clock=clock)
    try:
        for job in jobs:
            state.running.append(start_job(job))
        while not flag.requested:
            _start_due(state, start_job)
            if not state.live_sources():
                logger.error("No scraper source is left running; supervisor exiting")
                return state.last_failure_code
            exited = next((h for h in state.running if h.poll() is not None), None)
            if exited is None:
                flag.sleep(_POLL_SECONDS)
                continue
            _handle_exit(state, exited)
        logger.info("Supervisor shutdown requested")
        return 0
    finally:
        stop_children(tuple(state.running))


def _start_due(state: _Supervision, start_job: Callable[[ChildJob], ChildHandle]) -> None:
    now = state.clock()
    due = [item for item in state.pending if item[0] <= now]
    for item in due:
        state.pending.remove(item)
        if item[1].source not in state.stopped_sources:
            state.running.append(start_job(item[1]))


def _handle_exit(state: _Supervision, exited: ChildHandle) -> None:
    state.running.remove(exited)
    job = exited.job
    code = exited.poll()
    if code not in (None, 0):
        state.last_failure_code = int(code)
    if code == CONFIG_FAILURE:
        _stop_source(state, job.source, f"{job.label} exited with a configuration failure ({code})")
        return
    attempt = state.record_restart(job.label)
    if attempt > state.policy.max_restarts:
        _stop_source(
            state,
            job.source,
            f"{job.label} exited with code {code} more than {state.policy.max_restarts} time(s) "
            f"in {int(state.policy.window_seconds)}s",
        )
        return
    delay = state.policy.delay(attempt)
    logger.error(
        "%s exited with code %s; restarting in %.0fs (%s/%s)",
        job.label, code, delay, attempt, state.policy.max_restarts,
    )
    state.pending.append((state.clock() + delay, job))


def _stop_source(state: _Supervision, source: str, reason: str) -> None:
    logger.error("%s; stopping source %s, other sources keep running", reason, source)
    state.stopped_sources.add(source)
    state.pending = [item for item in state.pending if item[1].source != source]
    siblings = tuple(h for h in state.running if h.job.source == source)
    for handle in siblings:
        state.running.remove(handle)
    if siblings:
        stop_children(siblings)
