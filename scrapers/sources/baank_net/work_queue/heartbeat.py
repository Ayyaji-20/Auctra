from __future__ import annotations

import threading
import time
from typing import Callable

from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from scrapers.sources.baank_net.work_queue.lease import OwnershipUncertainError
from utils.logger import get_logger

logger = get_logger(__name__)


class WorkerControl:
    """Sticky worker-wide pause; the heartbeat thread only sets this event."""

    def __init__(self) -> None:
        self._uncertain = threading.Event()

    @property
    def ownership_uncertain(self) -> bool:
        return self._uncertain.is_set()

    def signal_ownership_uncertain(self) -> None:
        self._uncertain.set()

    def check(self) -> None:
        if self.ownership_uncertain:
            raise OwnershipUncertainError("Heartbeat failed persistently; ownership requires recovery")


class VisibilityHeartbeat:
    """Extend visibility for all in-flight SQS messages on a fixed interval."""

    def __init__(
        self,
        queue: PropertyWorkQueue,
        *,
        interval_seconds: int,
        visibility_seconds: int,
        sleep: Callable[[float], None] = time.sleep,
        on_failure: Callable[[], None] | None = None,
        on_sustained_failure: Callable[[], None] | None = None,
        max_consecutive_failures: int = 3,
    ) -> None:
        self._queue = queue
        self._interval_seconds = interval_seconds
        self._visibility_seconds = visibility_seconds
        self._sleep = sleep
        self._on_failure = on_failure
        self._on_sustained_failure = on_sustained_failure
        self._max_consecutive_failures = max_consecutive_failures
        self._consecutive_failures = 0
        self._sustained_notified = False
        self._lock = threading.Lock()
        self._handles: set[str] = set()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread is not None:
            return
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._run,
            name="sqs-visibility-heartbeat",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None:
            thread.join(timeout=self._interval_seconds + 1)
        self._thread = None

    def register(self, receipt_handle: str) -> None:
        with self._lock:
            self._handles.add(receipt_handle)

    def deregister(self, receipt_handle: str) -> None:
        with self._lock:
            self._handles.discard(receipt_handle)

    def _run(self) -> None:
        while not self._stop.is_set():
            self._sleep(float(self._interval_seconds))
            if self._stop.is_set():
                break
            with self._lock:
                handles = list(self._handles)
            if not handles:
                continue
            try:
                self._queue.heartbeat(
                    handles,
                    seconds=self._visibility_seconds,
                )
                self._consecutive_failures = 0
            except Exception:
                logger.warning("SQS visibility heartbeat tick failed", exc_info=True)
                self._consecutive_failures += 1
                if self._on_failure is not None:
                    self._on_failure()
                self._maybe_escalate()

    def _maybe_escalate(self) -> None:
        if self._sustained_notified or self._on_sustained_failure is None:
            return
        if self._consecutive_failures < self._max_consecutive_failures:
            return
        self._sustained_notified = True
        logger.error(
            "SQS visibility heartbeat failed %s consecutive times; requesting shutdown",
            self._consecutive_failures,
        )
        self._on_sustained_failure()
