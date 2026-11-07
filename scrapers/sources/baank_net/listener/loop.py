from __future__ import annotations

import logging
import math
import random
import time
from collections.abc import Callable

from scrapers.sources.baank_net.listener.shutdown import ShutdownSignal
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from scrapers.sources.baank_net.work_queue.errors import PersistentWorkQueueError, TransientWorkQueueError
from scrapers.sources.baank_net.work_queue.heartbeat import WorkerControl
from scrapers.sources.baank_net.work_queue.lease import OwnershipUncertainError, ReceiptOwnershipTracker
from scrapers.sources.baank_net.messages import ReceivedWorkItem


class PropertyWorkerLoop:
    def __init__(
        self,
        *,
        queue: PropertyWorkQueue,
        handle_batch: Callable[[list[ReceivedWorkItem]], None],
        shutdown: ShutdownSignal,
        logger: logging.Logger,
        max_messages: int,
        idle_hook: Callable[[], None] | None = None,
        stop_hook: Callable[[], None] | None = None,
        on_receipt_hook: Callable[[ReceivedWorkItem], None] | None = None,
        ownership_tracker: ReceiptOwnershipTracker | None = None,
        control: WorkerControl | None = None,
        max_backoff_seconds: float = 60.0,
    ) -> None:
        if not math.isfinite(max_backoff_seconds) or max_backoff_seconds <= 0:
            raise ValueError("max_backoff_seconds must be finite and positive")
        self._max_backoff_seconds = max_backoff_seconds
        self._control = control
        self._queue = queue
        self._handle_batch = handle_batch
        self._shutdown = shutdown
        self._logger = logger
        self._max_messages = max_messages
        self._idle_hook = idle_hook
        self._stop_hook = stop_hook
        self._on_receipt_hook = on_receipt_hook
        self._ownership_tracker = ownership_tracker or ReceiptOwnershipTracker()
        self._last_depth_time = 0.0
        self._cached_depth = ("?", "?")

    @property
    def ownership_tracker(self) -> ReceiptOwnershipTracker:
        return self._ownership_tracker

    def run_forever(self) -> None:
        self._logger.info("Property worker loop started")
        backoff_attempts = 0
        backoff_delay = min(1.0, self._max_backoff_seconds)
        try:
            while not self._shutdown.requested:
                self._ownership_tracker.forget_resolved()
                if self._observe_control():
                    break
                try:
                    received = self._queue.receive(max_messages=1)
                    backoff_attempts = 0
                    backoff_delay = min(1.0, self._max_backoff_seconds)
                except TransientWorkQueueError as exc:
                    backoff_attempts += 1
                    # Add up to one second of jitter, limited to remaining headroom.
                    jitter = random.uniform(0.0, min(1.0, self._max_backoff_seconds - backoff_delay))
                    delay = min(backoff_delay + jitter, self._max_backoff_seconds)
                    backoff_delay = min(backoff_delay * 2.0, self._max_backoff_seconds)
                    self._logger.warning("Queue receive failed (attempt %d), retrying in %.1fs: %s", backoff_attempts, delay, exc)
                    # Observe heartbeat escalation during receive backoff as well.
                    remaining = delay
                    while remaining > 0 and not self._shutdown.requested:
                        if self._observe_control():
                            break
                        step = min(remaining, 0.5)
                        if self._shutdown.wait(step):
                            break
                        remaining -= step
                    if self._shutdown.requested:
                        break
                    continue
                except PersistentWorkQueueError as exc:
                    self._logger.error("Queue receive failed persistently: %s", exc)
                    raise

                for item in received:
                    self._ownership_tracker.register(item.receipt_handle)
                if self._observe_control():
                    break
                if not received:
                    if self._idle_hook is not None:
                        try:
                            self._idle_hook()
                        except Exception:
                            self._logger.exception(
                                "Idle hook failed; worker keeps polling"
                            )
                    continue
                for r in received:
                    self._ownership_tracker.register(r.receipt_handle)
                    if self._on_receipt_hook is not None:
                        self._on_receipt_hook(r)

                now = time.monotonic()
                if now - self._last_depth_time >= 5.0 or self._cached_depth == ("?", "?"):
                    try:
                        if hasattr(self._queue, "depth_snapshot"):
                            p, nv = self._queue.depth_snapshot()
                            self._cached_depth = (str(p), str(nv))
                        else:
                            self._cached_depth = (
                                str(self._queue.pending_count()),
                                str(self._queue.not_visible_count()),
                            )
                        self._last_depth_time = now
                    except Exception as exc:
                        self._logger.warning("Failed to fetch queue depth: %s", exc)

                pending_count, not_visible_count = self._cached_depth
                self._logger.info(
                    "Received %s SQS message(s) queuePending=%s inFlight=%s",
                    len(received),
                    pending_count,
                    not_visible_count,
                )
                try:
                    if not self._observe_control():
                        self._handle_batch(received)
                except OwnershipUncertainError:
                    self._logger.warning("Stopping worker for uncertain receipt ownership")
                except Exception as exc:
                    self._logger.exception("Unexpected batch handler failure")
                finally:
                    self._verify_receipt_dispositions(received)
                continue
        except KeyboardInterrupt:
            self._shutdown.request()
        finally:
            self._observe_control()
            if self._stop_hook is not None:
                try:
                    self._stop_hook()
                except Exception:
                    self._logger.exception("Worker stop hook failed")
            self._logger.info("Property worker loop stopped")

    def _observe_control(self) -> bool:
        if self._control is None or not self._control.ownership_uncertain:
            return False
        self._ownership_tracker.mark_all_uncertain()
        self._shutdown.request()
        return True

    def _verify_receipt_dispositions(self, received: list[ReceivedWorkItem]) -> None:
        self._observe_control()
        for r in received:
            handle = r.receipt_handle
            if self._ownership_tracker.is_accounted_for(handle):
                continue
            self._logger.warning(
                "Receipt %s was left unowned after batch execution; releasing for retry",
                handle,
            )
            try:
                self._queue.release(handle, delay_seconds=0)
            except Exception as exc:
                self._logger.error(
                    "Failed to release unowned receipt %s: %s", handle, exc
                )
                continue
            self._ownership_tracker.mark_released(handle)
