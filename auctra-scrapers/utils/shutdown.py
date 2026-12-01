from __future__ import annotations

import threading

from utils.interrupt_signals import install_interrupt_handlers

__all__ = ["ShutdownFlag"]


class ShutdownFlag:
    """Stop request set by SIGINT/SIGTERM. Code checks it; nothing is interrupted mid-line."""

    def __init__(self) -> None:
        self._event = threading.Event()

    def install(self) -> ShutdownFlag:
        install_interrupt_handlers(lambda _signum, _frame: self.request())
        return self

    def request(self) -> None:
        self._event.set()

    @property
    def requested(self) -> bool:
        return self._event.is_set()

    def sleep(self, seconds: float) -> bool:
        """Wait up to `seconds`; return True as soon as a stop is requested."""
        if seconds <= 0:
            return self.requested
        return self._event.wait(seconds)
