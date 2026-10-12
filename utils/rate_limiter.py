import math
import random
import time
from collections.abc import Callable
from typing import Literal

INTERRUPT_POLL_SECONDS = 1.0

RequestPace = Literal["listing", "detail"]


class RateLimiter:
    """Spaces out HTTP calls with a base delay plus optional random jitter."""

    def __init__(
        self,
        base_delay_seconds: float,
        *,
        jitter_min_seconds: float = 0.0,
        jitter_max_seconds: float = 0.0,
    ):
        if not math.isfinite(base_delay_seconds) or base_delay_seconds <= 0:
            raise ValueError("base_delay_seconds must be greater than 0")
        if not math.isfinite(jitter_min_seconds) or jitter_min_seconds < 0:
            raise ValueError("jitter_min_seconds must be >= 0")
        if not math.isfinite(jitter_max_seconds) or jitter_max_seconds < jitter_min_seconds:
            raise ValueError("jitter_max_seconds must be >= jitter_min_seconds")

        self.base_delay_seconds = base_delay_seconds
        self.jitter_min_seconds = jitter_min_seconds
        self.jitter_max_seconds = jitter_max_seconds
        self._last_request_time = 0.0

    @property
    def delay(self) -> float:
        return self.base_delay_seconds

    def wait(self, *, should_stop: Callable[[], bool] | None = None) -> None:
        now = time.monotonic()
        elapsed = now - self._last_request_time
        jitter = random.uniform(
            self.jitter_min_seconds,
            self.jitter_max_seconds,
        )
        required_delay = self.base_delay_seconds + jitter

        if elapsed < required_delay:
            sleep_interruptibly(required_delay - elapsed, should_stop)

        self._last_request_time = time.monotonic()


def sleep_interruptibly(
    seconds: float,
    should_stop: Callable[[], bool] | None,
    *,
    poll_seconds: float = INTERRUPT_POLL_SECONDS,
    sleep_fn: Callable[[float], None] | None = None,
    monotonic_fn: Callable[[], float] | None = None,
) -> None:
    """Sleep in short slices so SIGINT/shutdown flags can abort a long wait."""
    if seconds <= 0:
        return
    resolved_sleep = sleep_fn or time.sleep
    resolved_monotonic = monotonic_fn or time.monotonic
    if should_stop is None:
        resolved_sleep(seconds)
        return

    deadline = resolved_monotonic() + seconds
    while resolved_monotonic() < deadline:
        if should_stop():
            raise KeyboardInterrupt
        remaining = deadline - resolved_monotonic()
        resolved_sleep(min(poll_seconds, max(0.0, remaining)))


class TieredRateLimiter:
    """Human-like pacing: slower between listing pages, faster between detail calls."""

    def __init__(
        self,
        *,
        listing_delay_seconds: float,
        detail_delay_seconds: float,
        jitter_min_seconds: float = 0.0,
        jitter_max_seconds: float = 0.0,
    ) -> None:
        if listing_delay_seconds <= 0 or detail_delay_seconds <= 0:
            raise ValueError("listing and detail delay seconds must be greater than 0")
        if jitter_min_seconds < 0:
            raise ValueError("jitter_min_seconds must be >= 0")
        if jitter_max_seconds < jitter_min_seconds:
            raise ValueError("jitter_max_seconds must be >= jitter_min_seconds")

        self.listing_delay_seconds = listing_delay_seconds
        self.detail_delay_seconds = detail_delay_seconds
        self.jitter_min_seconds = jitter_min_seconds
        self.jitter_max_seconds = jitter_max_seconds
        self._last_request_time = 0.0

    def wait(
        self,
        *,
        pace: RequestPace,
        should_stop: Callable[[], bool] | None = None,
    ) -> None:
        base_delay = (
            self.listing_delay_seconds
            if pace == "listing"
            else self.detail_delay_seconds
        )
        now = time.monotonic()
        elapsed = now - self._last_request_time
        jitter = random.uniform(
            self.jitter_min_seconds,
            self.jitter_max_seconds,
        )
        required_delay = base_delay + jitter
        if elapsed < required_delay:
            sleep_interruptibly(required_delay - elapsed, should_stop)
        self._last_request_time = time.monotonic()
