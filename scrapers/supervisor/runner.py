from __future__ import annotations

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


def run_supervisor(
    jobs: Sequence[ChildJob],
    *,
    start_job: Callable[[ChildJob], ChildHandle] = start_child,
) -> int:
    logger.info(
        "Supervisor starting %s process(es): %s",
        len(jobs),
        ", ".join(job.label for job in jobs),
    )
    shutdown = _ShutdownGate()
    shutdown.install()
    children: list[ChildHandle] = []
    try:
        for job in jobs:
            children.append(start_job(job))
        try:
            exited = wait_until_any_exits(
                tuple(children),
                should_stop=lambda: shutdown.requested,
            )
        except KeyboardInterrupt:
            logger.info("Supervisor shutdown requested")
            return 0
        if exited is not None:
            code = exited.poll()
            logger.error(
                "%s exited with code %s; stopping remaining processes",
                exited.job.label,
                code,
            )
            return 1 if code == 0 else int(code or 1)
        logger.info("Supervisor shutdown requested")
        return 0
    finally:
        stop_children(tuple(children))


class _ShutdownGate:
    def __init__(self) -> None:
        self.requested = False

    def install(self) -> None:
        install_interrupt_handlers(self._on_signal)

    def _on_signal(self, _signum: int, _frame: object) -> None:
        self.requested = True
        raise KeyboardInterrupt
