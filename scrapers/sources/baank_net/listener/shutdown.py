from __future__ import annotations

import threading
from types import FrameType

from utils.interrupt_signals import install_interrupt_handlers


class ShutdownSignal:
    def __init__(self) -> None:
        self._event = threading.Event()
        self._installed = False

    @property
    def requested(self) -> bool:
        return self._event.is_set()

    def install_handlers(self) -> None:
        if self._installed:
            return
        install_interrupt_handlers(self._handle_signal)
        self._installed = True

    def _handle_signal(self, signum: int, frame: FrameType | None) -> None:
        _ = signum
        _ = frame
        self._event.set()
        raise KeyboardInterrupt

    def request(self) -> None:
        self._event.set()

    def wait(self, timeout: float) -> bool:
        """Wait until shutdown is requested or timeout expires. Returns True if shutdown was requested."""
        return self._event.wait(timeout)
