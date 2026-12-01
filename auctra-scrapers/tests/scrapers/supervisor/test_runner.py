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
)
from scrapers.supervisor.runner import RestartPolicy, run_supervisor
from utils.shutdown import ShutdownFlag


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

    assert run_supervisor(jobs, start_job=start_job, policy=RestartPolicy(max_restarts=0)) == 7


def test_run_supervisor_clean_shutdown():
    flag = ShutdownFlag()
    flag.request()
    jobs = (ChildJob("baanknet", "listener"),)
    handle = _handle("listener", code=None)

    def start_job(_job: ChildJob) -> ChildHandle:
        return handle

    assert run_supervisor(jobs, start_job=start_job, shutdown=flag) == 0
    assert handle.process.signals


def test_run_supervisor_stops_started_children_if_later_start_fails():
    first = _handle("daemon", code=None)

    def start_job(job: ChildJob) -> ChildHandle:
        if job.role == "listener":
            raise RuntimeError("spawn failed")
        return first

    with pytest.raises(RuntimeError, match="spawn failed"):
        run_supervisor(
            (
                ChildJob("baanknet", "daemon"),
                ChildJob("baanknet", "listener"),
            ),
            start_job=start_job,
            shutdown=ShutdownFlag(),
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


class _StopAfter:
    """Shutdown flag that stops after `polls` loop checks, advancing a fake clock on sleep."""

    def __init__(self, polls: int, clock: list[float], step: float = 1.0) -> None:
        self._left = polls
        self._clock = clock
        self._step = step

    @property
    def requested(self) -> bool:
        self._left -= 1
        return self._left < 0

    def sleep(self, _seconds: float) -> bool:
        self._clock[0] += self._step
        return False


def _source_handle(source: str, role: str, code: int | None) -> ChildHandle:
    return ChildHandle(
        job=ChildJob(source=source, role=role),
        process=FakeProcess(code=code),  # type: ignore[arg-type]
        log_thread=DeadThread(),  # type: ignore[arg-type]
    )


def _run(jobs, codes, *, polls, policy, step=1.0, start_step=0.0):
    clock = [0.0]
    started: list[ChildHandle] = []

    def start_job(job: ChildJob) -> ChildHandle:
        clock[0] += start_step
        handle = _source_handle(job.source, job.role, codes(job))
        started.append(handle)
        return handle

    result = run_supervisor(
        jobs,
        start_job=start_job,
        policy=policy,
        shutdown=_StopAfter(polls, clock, step),  # type: ignore[arg-type]
        clock=lambda: clock[0],
    )
    return result, started


def test_failing_source_stops_alone_and_others_keep_running():
    jobs = (
        ChildJob("c1bankeauction", "listener"),
        ChildJob("c1bankeauction", "daemon"),
        ChildJob("baanknet", "listener"),
        ChildJob("baanknet", "daemon"),
    )

    def codes(job: ChildJob) -> int | None:
        return 1 if job.label == "c1bankeauction.listener" else None

    result, started = _run(jobs, codes, polls=50, policy=RestartPolicy(max_restarts=2, base_delay_seconds=0))

    assert result == 0
    c1_listener_starts = [h for h in started if h.job.label == "c1bankeauction.listener"]
    assert len(c1_listener_starts) == 3
    c1_daemon = next(h for h in started if h.job.label == "c1bankeauction.daemon")
    assert c1_daemon.process.signals
    baanknet = [h for h in started if h.job.source == "baanknet"]
    assert len(baanknet) == 2


def test_config_failure_is_not_restarted():
    jobs = (ChildJob("c1bankeauction", "daemon"), ChildJob("baanknet", "daemon"))

    def codes(job: ChildJob) -> int | None:
        return 2 if job.source == "c1bankeauction" else None

    result, started = _run(jobs, codes, polls=20, policy=RestartPolicy(base_delay_seconds=0))

    assert result == 0
    assert [h.job.label for h in started].count("c1bankeauction.daemon") == 1


def test_supervisor_exits_when_no_source_is_left():
    jobs = (ChildJob("baanknet", "daemon"),)
    result, _ = _run(jobs, lambda _job: 9, polls=100, policy=RestartPolicy(max_restarts=1, base_delay_seconds=0))
    assert result == 9


def test_crashes_outside_the_window_do_not_add_up():
    jobs = (ChildJob("baanknet", "daemon"),)
    result, started = _run(
        jobs,
        lambda _job: 1,
        polls=40,
        policy=RestartPolicy(max_restarts=2, window_seconds=5, base_delay_seconds=0),
        start_step=10.0,
    )
    assert result == 0
    assert len(started) > 3


def test_restart_backoff_doubles_up_to_the_cap():
    policy = RestartPolicy()
    assert [policy.delay(n) for n in range(1, 9)] == [1, 2, 4, 8, 16, 32, 60, 60]


def test_restart_waits_for_its_backoff():
    jobs = (ChildJob("baanknet", "daemon"),)
    result, started = _run(
        jobs,
        lambda _job: 1,
        polls=3,
        policy=RestartPolicy(base_delay_seconds=30),
    )
    assert result == 0
    assert len(started) == 1
