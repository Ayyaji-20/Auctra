from __future__ import annotations

import logging
from collections.abc import Callable

from scrapers.base.exceptions import ScrapeError
from scrapers.handoff import HandoffError
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.errors import PersistentWorkQueueError, TransientWorkQueueError
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workers.shutdown import ShutdownSignal
import random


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
    ) -> None:
        self._queue = queue
        self._handle_batch = handle_batch
        self._shutdown = shutdown
        self._logger = logger
        self._max_messages = max_messages
        self._idle_hook = idle_hook
        self._stop_hook = stop_hook
        self._on_receipt_hook = on_receipt_hook

    def run_forever(self) -> None:
        self._logger.info("Property worker loop started")
        backoff_attempts = 0
        try:
            while not self._shutdown.requested:
                try:
                    received = self._queue.receive(max_messages=1)
                    backoff_attempts = 0
                except TransientWorkQueueError as exc:
                    backoff_attempts += 1
                    delay = min(2.0 ** (backoff_attempts - 1), 60.0) + random.uniform(0.1, 1.0)
                    self._logger.warning("Queue receive failed (attempt %d), retrying in %.1fs: %s", backoff_attempts, delay, exc)
                    if self._shutdown.wait(delay):
                        break
                    continue
                except PersistentWorkQueueError as exc:
                    self._logger.error("Queue receive failed persistently: %s", exc)
                    raise

                if not received:
                    if self._idle_hook is not None:
                        try:
                            self._idle_hook()
                        except Exception:
                            self._logger.exception(
                                "Idle hook failed; worker keeps polling"
                            )
                    continue
                if self._on_receipt_hook is not None:
                    for r in received:
                        self._on_receipt_hook(r)
                
                pending_count = "?"
                not_visible_count = "?"
                try:
                    pending_count = str(self._queue.pending_count())
                    not_visible_count = str(self._queue.not_visible_count())
                except Exception as exc:
                    self._logger.warning("Failed to fetch queue depth: %s", exc)

                self._logger.info(
                    "Received %s SQS message(s) queuePending=%s inFlight=%s",
                    len(received),
                    pending_count,
                    not_visible_count,
                )
                try:
                    self._handle_batch(received)
                except Exception as exc:
                    self._logger.exception("Unexpected batch handler failure; releasing untouched messages")
                    for r in received:
                        try:
                            self._queue.release(r.receipt_handle, delay_seconds=0)
                        except Exception as release_exc:
                            self._logger.warning("Failed to release message %s: %s", r.receipt_handle, release_exc)
                    continue
        except KeyboardInterrupt:
            self._shutdown.request()
        finally:
            if self._stop_hook is not None:
                try:
                    self._stop_hook()
                except Exception:
                    self._logger.exception("Worker stop hook failed")
            self._logger.info("Property worker loop stopped")
