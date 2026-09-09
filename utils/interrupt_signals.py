from __future__ import annotations

import signal
from collections.abc import Callable
from typing import Any


def install_interrupt_handlers(handler: Callable[[int, Any], Any]) -> None:
    signal.signal(signal.SIGINT, handler)
    signal.signal(signal.SIGTERM, handler)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, handler)
