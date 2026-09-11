from __future__ import annotations

import signal
from collections.abc import Callable
from types import FrameType


def install_interrupt_handlers(
    handler: Callable[[int, FrameType | None], None],
) -> None:
    signal.signal(signal.SIGINT, handler)
    signal.signal(signal.SIGTERM, handler)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, handler)
