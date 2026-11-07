from __future__ import annotations

import threading

from scrapers.sources.baank_net.work_queue.heartbeat import VisibilityHeartbeat, WorkerControl


class _RecordingQueue:
    def __init__(self) -> None:
        self.heartbeats: list[tuple[list[str], int]] = []

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        self.heartbeats.append((list(receipt_handles), seconds))


def test_heartbeat_extends_visibility_for_registered_handles():
    queue = _RecordingQueue()
    stop = threading.Event()

    def sleep(seconds: float) -> None:
        stop.set()

    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=1,
        visibility_seconds=120,
        sleep=sleep,
    )
    heartbeat.register("handle-a")
    heartbeat.register("handle-b")
    heartbeat.start()
    stop.wait(timeout=2)
    heartbeat.stop()

    assert queue.heartbeats
    handles, seconds = queue.heartbeats[0]
    assert set(handles) == {"handle-a", "handle-b"}
    assert seconds == 120


def test_heartbeat_deregisters_handles():
    queue = _RecordingQueue()
    stop = threading.Event()

    def sleep(_seconds: float) -> None:
        stop.set()

    heartbeat = VisibilityHeartbeat(
        queue,
        interval_seconds=1,
        visibility_seconds=60,
        sleep=sleep,
    )
    heartbeat.register("handle-a")
    heartbeat.deregister("handle-a")
    heartbeat.start()
    stop.wait(timeout=2)
    heartbeat.stop()

    assert queue.heartbeats == []


class _FailingQueue:
    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        raise RuntimeError("heartbeat failed")


class _FlakyQueue:
    def __init__(self) -> None:
        self.calls = 0

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        self.calls += 1
        if self.calls != 3:
            raise RuntimeError("heartbeat failed")


def _run_ticks(heartbeat: VisibilityHeartbeat, ticks: int) -> None:
    n = {"count": 0}

    def sleep(_seconds: float) -> None:
        n["count"] += 1
        if n["count"] >= ticks:
            heartbeat._stop.set()

    heartbeat._sleep = sleep
    heartbeat.start()
    thread = heartbeat._thread
    assert thread is not None
    thread.join(timeout=2)
    heartbeat._thread = None


def test_heartbeat_escalates_after_consecutive_failures():
    failures: list[int] = []
    shutdowns: list[int] = []
    heartbeat = VisibilityHeartbeat(
        _FailingQueue(),
        interval_seconds=1,
        visibility_seconds=120,
        on_failure=lambda: failures.append(1),
        on_sustained_failure=lambda: shutdowns.append(1),
        max_consecutive_failures=3,
    )
    heartbeat.register("handle-a")
    _run_ticks(heartbeat, ticks=4)

    assert len(failures) == 3
    assert shutdowns == [1]


def test_heartbeat_does_not_escalate_before_threshold():
    shutdowns: list[int] = []
    heartbeat = VisibilityHeartbeat(
        _FailingQueue(),
        interval_seconds=1,
        visibility_seconds=120,
        on_sustained_failure=lambda: shutdowns.append(1),
        max_consecutive_failures=3,
    )
    heartbeat.register("handle-a")
    _run_ticks(heartbeat, ticks=3)

    assert shutdowns == []


def test_heartbeat_success_resets_consecutive_failures():
    shutdowns: list[int] = []
    heartbeat = VisibilityHeartbeat(
        _FlakyQueue(),
        interval_seconds=1,
        visibility_seconds=120,
        on_sustained_failure=lambda: shutdowns.append(1),
        max_consecutive_failures=3,
    )
    heartbeat.register("handle-a")
    # fail, fail, success, fail, fail — never 3 in a row
    _run_ticks(heartbeat, ticks=6)

    assert shutdowns == []


def test_production_control_escalates_on_heartbeat_thread_only():
    control = WorkerControl()
    callback_threads = []
    def signal():
        callback_threads.append(threading.current_thread().name)
        control.signal_ownership_uncertain()
    heartbeat = VisibilityHeartbeat(
        _FailingQueue(), interval_seconds=1, visibility_seconds=120,
        on_sustained_failure=signal,
    )
    heartbeat.register("receipt")
    _run_ticks(heartbeat, ticks=6)
    assert control.ownership_uncertain
    assert callback_threads == ["sqs-visibility-heartbeat"]


def test_temporary_failures_leave_worker_control_running():
    control = WorkerControl()
    heartbeat = VisibilityHeartbeat(
        _FlakyQueue(), interval_seconds=1, visibility_seconds=120,
        on_sustained_failure=control.signal_ownership_uncertain,
    )
    heartbeat.register("receipt")
    _run_ticks(heartbeat, ticks=6)
    assert not control.ownership_uncertain
