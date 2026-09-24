from __future__ import annotations

import time
from collections.abc import Callable, Sequence

from scrapers.supervisor.jobs import ChildJob
from scrapers.supervisor.processes import (
    ChildHandle,
    start_child,
    stop_children,
    wait_until_any_exits,
)
from utils.interrupt_signals import install_interrupt_handlers
from utils.logger import get_logger

logger = get_logger("scrapers.supervisor")

_MAX_CHILD_RESTARTS = 5
_RESTART_DELAY_SECONDS = 1.0


def run_supervisor(
    jobs: Sequence[ChildJob],
    *,
    start_job: Callable[[ChildJob], ChildHandle] = start_child,
    max_restarts: int = _MAX_CHILD_RESTARTS,
    restart_delay_seconds: float = _RESTART_DELAY_SECONDS,
) -> int:
    labels = ", ".join(job.label for job in jobs)
    logger.info("Supervisor started (%s)", labels)
    shutdown = _ShutdownGate()
    shutdown.install()
    children: list[ChildHandle] = []
    try:
        for job in jobs:
            children.append(start_job(job))
        restarts: dict[str, int] = {}
        try:
            while not shutdown.requested:
                exited = wait_until_any_exits(
                    tuple(children),
                    should_stop=lambda: shutdown.requested,
                )
                if exited is None:
                    break
                if not _restart_child(
                    exited,
                    children=children,
                    restarts=restarts,
                    start_job=start_job,
                    max_restarts=max_restarts,
                    restart_delay_seconds=restart_delay_seconds,
                ):
                    code = exited.poll()
                    return 1 if code in (None, 0) else int(code)
        except KeyboardInterrupt:
            logger.info("Supervisor shutdown requested")
            return 0
        logger.info("Supervisor shutdown requested")
        return 0
    finally:
        stop_children(tuple(children))


def _restart_child(
    exited: ChildHandle,
    *,
    children: list[ChildHandle],
    restarts: dict[str, int],
    start_job: Callable[[ChildJob], ChildHandle],
    max_restarts: int,
    restart_delay_seconds: float,
) -> bool:
    """Replace one exited child. Return False when restarts are exhausted."""
    label = exited.job.label
    count = restarts.get(label, 0) + 1
    restarts[label] = count
    code = exited.poll()
    if count > max_restarts:
        logger.error(
            "%s exited with code %s after %s restart(s); stopping remaining processes",
            label,
            code,
            max_restarts,
        )
        return False
    logger.error(
        "%s exited with code %s; restarting (%s/%s)",
        label,
        code,
        count,
        max_restarts,
    )
    if restart_delay_seconds > 0:
        time.sleep(restart_delay_seconds)
    children.remove(exited)
    children.append(start_job(exited.job))
    return True


class _ShutdownGate:
    def __init__(self) -> None:
        self.requested = False

    def install(self) -> None:
        install_interrupt_handlers(self._on_signal)

    def _on_signal(self, _signum: int, _frame: object) -> None:
        self.requested = True
        raise KeyboardInterrupt
