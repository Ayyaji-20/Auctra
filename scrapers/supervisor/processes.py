from __future__ import annotations

import os
import signal
import subprocess
import sys
import threading
import time
from sys import stdout as sys_stdout
from dataclasses import dataclass
from typing import IO, Callable

from scrapers.supervisor.jobs import ChildJob
from scrapers.supervisor.paths import REPO_ROOT
from utils.logger import get_logger

_GRACEFUL_WAIT_SECONDS = 15.0
_TERMINATE_WAIT_SECONDS = 5.0
_POLL_SECONDS = 0.25

logger = get_logger("scrapers.supervisor")


@dataclass
class ChildHandle:
    job: ChildJob
    process: subprocess.Popen[str]
    log_thread: threading.Thread

    def poll(self) -> int | None:
        return self.process.poll()


def start_child(job: ChildJob, *, python_executable: str | None = None) -> ChildHandle:
    process = subprocess.Popen(
        job.argv(python_executable or sys.executable),
        cwd=str(REPO_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        env=os.environ.copy(),
        **_spawn_isolation_kwargs(),
    )
    log_thread = threading.Thread(
        target=_forward_output,
        args=(job.label, process.stdout),
        name=f"supervisor-log-{job.label}",
        daemon=True,
    )
    log_thread.start()
    return ChildHandle(job=job, process=process, log_thread=log_thread)


def wait_until_any_exits(
    children: tuple[ChildHandle, ...],
    *,
    should_stop: Callable[[], bool],
    sleep: Callable[[float], None] = time.sleep,
) -> ChildHandle | None:
    while not should_stop():
        for child in children:
            if child.poll() is not None:
                return child
        sleep(_POLL_SECONDS)
    return None


def stop_children(children: tuple[ChildHandle, ...]) -> None:
    for child in children:
        if child.poll() is None:
            _request_stop(child)
    _wait_all(children, _GRACEFUL_WAIT_SECONDS)
    for child in children:
        if child.poll() is not None:
            continue
        logger.debug("Terminating %s", child.job.label)
        child.process.terminate()
    _wait_all(children, _TERMINATE_WAIT_SECONDS)
    for child in children:
        if child.poll() is not None:
            continue
        logger.debug("Killing %s", child.job.label)
        child.process.kill()
        child.process.wait(timeout=_TERMINATE_WAIT_SECONDS)
    for child in children:
        if child.log_thread.is_alive():
            child.log_thread.join(timeout=1.0)


def _spawn_isolation_kwargs() -> dict[str, object]:
    """Keep Ctrl+C with the supervisor; it then stops children itself.

    Windows: a new process group so CTRL+C does not hit children; we send
    CTRL_BREAK_EVENT. POSIX (macOS, Linux, Unix): a new session so the
    terminal SIGINT reaches the parent only; we then send SIGINT.
    """
    if sys.platform == "win32":
        return {
            "creationflags": getattr(
                subprocess, "CREATE_NEW_PROCESS_GROUP", 0
            )
        }
    return {"start_new_session": True}


def _request_stop(child: ChildHandle) -> None:
    logger.debug("Stopping %s", child.job.label)
    try:
        child.process.send_signal(_interrupt_signal())
    except (ProcessLookupError, OSError):
        return


def _interrupt_signal() -> int:
    if sys.platform == "win32":
        return signal.CTRL_BREAK_EVENT
    return signal.SIGINT


def _wait_all(children: tuple[ChildHandle, ...], seconds: float) -> None:
    deadline = time.monotonic() + seconds
    for child in children:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return
        try:
            child.process.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            continue


def _forward_output(_label: str, stream: IO[str] | None) -> None:
    """Pass child stdout through unchanged — avoids double-formatting via supervisor logger."""
    if stream is None:
        return
    try:
        for line in stream:
            text = line.rstrip("\n")
            if text:
                print(text, file=sys_stdout, flush=True)
    finally:
        stream.close()
