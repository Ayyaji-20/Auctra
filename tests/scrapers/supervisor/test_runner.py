from __future__ import annotations

import io
import signal
import subprocess
import sys

import pytest

from scrapers.supervisor.jobs import ChildJob
from scrapers.supervisor.processes import (
    ChildHandle,
    _spawn_isolation_kwargs,
    start_child,
    stop_children,
    wait_until_any_exits,
)
from scrapers.supervisor.runner import run_supervisor


class FakeProcess:
    def __init__(self, code: int | None = None) -> None:
        self.pid = 42
        self._code = code
        self.signals: list[int] = []

    def poll(self) -> int | None:
        return self._code

    def send_signal(self, sig: int) -> None:
        self.signals.append(sig)
        self._code = 0

    def terminate(self) -> None:
        self._code = 1

    def kill(self) -> None:
        self._code = 1

    def wait(self, timeout: float | None = None) -> int:
        if self._code is None:
            raise subprocess.TimeoutExpired(cmd="fake", timeout=timeout or 0)
        return self._code


class DeadThread:
    def is_alive(self) -> bool:
        return False

    def join(self, timeout: float | None = None) -> None:
        _ = timeout


def _handle(role: str = "daemon", code: int | None = None) -> ChildHandle:
    return ChildHandle(
        job=ChildJob(source="baanknet", role=role),
        process=FakeProcess(code=code),  # type: ignore[arg-type]
        log_thread=DeadThread(),  # type: ignore[arg-type]
    )


def test_spawn_isolation_windows(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("scrapers.supervisor.processes.sys.platform", "win32")
    kwargs = _spawn_isolation_kwargs()
    assert "start_new_session" not in kwargs
    assert "creationflags" in kwargs
    flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", None)
    if flags is not None:
        assert kwargs["creationflags"] == flags


def test_spawn_isolation_posix(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("scrapers.supervisor.processes.sys.platform", "linux")
    assert _spawn_isolation_kwargs() == {"start_new_session": True}


def test_spawn_isolation_macos(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("scrapers.supervisor.processes.sys.platform", "darwin")
    assert _spawn_isolation_kwargs() == {"start_new_session": True}


def test_wait_returns_first_exited_child():
    living = _handle("daemon", code=None)
    exited = _handle("worker", code=3)
    found = wait_until_any_exits(
        (living, exited),
        should_stop=lambda: False,
        sleep=lambda _: None,
    )
    assert found is exited


def test_wait_returns_none_when_stop_requested():
    living = _handle(code=None)
    found = wait_until_any_exits(
        (living,),
        should_stop=lambda: True,
        sleep=lambda _: None,
    )
    assert found is None


def test_stop_children_sends_interrupt(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("scrapers.supervisor.processes.sys.platform", "linux")
    child = _handle(code=None)
    stop_children((child,))
    assert child.process.signals == [signal.SIGINT]


@pytest.mark.skipif(sys.platform != "win32", reason="CTRL_BREAK_EVENT is Windows-only")
def test_stop_children_sends_ctrl_break_on_windows(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("scrapers.supervisor.processes.sys.platform", "win32")
    child = _handle(code=None)
    stop_children((child,))
    assert child.process.signals == [signal.CTRL_BREAK_EVENT]


def test_run_supervisor_exits_nonzero_when_child_dies():
    jobs = (ChildJob("baanknet", "daemon"),)
    handle = _handle(code=7)

    def start_job(_job: ChildJob) -> ChildHandle:
        return handle

    assert run_supervisor(jobs, start_job=start_job, max_restarts=0) == 7


def test_run_supervisor_clean_shutdown(monkeypatch: pytest.MonkeyPatch):
    class ImmediateGate:
        def __init__(self) -> None:
            self.requested = True

        def install(self) -> None:
            return None

    monkeypatch.setattr("scrapers.supervisor.runner._ShutdownGate", ImmediateGate)
    jobs = (ChildJob("baanknet", "worker"),)
    handle = _handle("worker", code=None)

    def start_job(_job: ChildJob) -> ChildHandle:
        return handle

    assert run_supervisor(jobs, start_job=start_job) == 0
    assert handle.process.signals


def test_run_supervisor_stops_started_children_if_later_start_fails():
    first = _handle("daemon", code=None)

    def start_job(job: ChildJob) -> ChildHandle:
        if job.role == "worker":
            raise RuntimeError("spawn failed")
        return first

    with pytest.raises(RuntimeError, match="spawn failed"):
        run_supervisor(
            (
                ChildJob("baanknet", "daemon"),
                ChildJob("baanknet", "worker"),
            ),
            start_job=start_job,
        )
    assert first.process.signals


def test_start_child_invokes_run_py(monkeypatch: pytest.MonkeyPatch):
    created: dict[str, object] = {}

    class FakePopen:
        def __init__(self, argv: list[str], **kwargs: object) -> None:
            created["argv"] = argv
            created["kwargs"] = kwargs
            self.pid = 99
            self.stdout = io.StringIO("")

        def poll(self) -> int | None:
            return None

    monkeypatch.setattr("scrapers.supervisor.processes.subprocess.Popen", FakePopen)
    handle = start_child(
        ChildJob("baanknet", "daemon"),
        python_executable="python",
    )
    argv = created["argv"]
    assert isinstance(argv, list)
    assert argv[0] == "python"
    assert argv[-2:] == ["baanknet", "daemon"]
    kwargs = created["kwargs"]
    assert isinstance(kwargs, dict)
    assert "cwd" in kwargs
    if sys.platform == "win32":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", None)
        assert flags is not None
        assert kwargs.get("creationflags") == flags
        assert "start_new_session" not in kwargs
    else:
        assert kwargs.get("start_new_session") is True
        assert "creationflags" not in kwargs
    assert handle.process.pid == 99
    handle.log_thread.join(timeout=2)
