from __future__ import annotations

import logging
from collections.abc import Callable

from scrapers.base.exceptions import ScrapeError
from scrapers.handoff import HandoffError
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.models import ReceivedWorkItem
from scrapers.workers.shutdown import ShutdownSignal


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
        try:
            while not self._shutdown.requested:
                received = self._queue.receive(max_messages=1)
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
                self._logger.info(
                    "Received %s SQS message(s) queuePending=%s inFlight=%s",
                    len(received),
                    self._queue.pending_count(),
                    self._queue.not_visible_count(),
                )
                try:
                    self._handle_batch(received)
                except HandoffError:
                    self._logger.exception(
                        "Batch handoff failed; worker keeps polling"
                    )
                    continue
                except ScrapeError:
                    self._logger.exception(
                        "Crawl work failed; worker keeps polling"
                    )
                    continue
                except Exception:
                    self._logger.exception(
                        "Unexpected batch handler failure; worker keeps polling"
                    )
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
