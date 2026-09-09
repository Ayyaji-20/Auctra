from __future__ import annotations

import threading

from scrapers.workqueue.heartbeat import VisibilityHeartbeat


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
