import random
import time


class RateLimiter:
    """Spaces out HTTP calls with a base delay plus optional random jitter."""

    def __init__(
        self,
        base_delay_seconds: float,
        *,
        jitter_min_seconds: float = 0.0,
        jitter_max_seconds: float = 0.0,
    ):
        if base_delay_seconds <= 0:
            raise ValueError("base_delay_seconds must be greater than 0")
        if jitter_min_seconds < 0:
            raise ValueError("jitter_min_seconds must be >= 0")
        if jitter_max_seconds < jitter_min_seconds:
            raise ValueError("jitter_max_seconds must be >= jitter_min_seconds")

        self.base_delay_seconds = base_delay_seconds
        self.jitter_min_seconds = jitter_min_seconds
        self.jitter_max_seconds = jitter_max_seconds
        self._last_request_time = 0.0

    @property
    def delay(self) -> float:
        return self.base_delay_seconds

    def wait(self) -> None:
        now = time.monotonic()
        elapsed = now - self._last_request_time
        jitter = random.uniform(
            self.jitter_min_seconds,
            self.jitter_max_seconds,
        )
        required_delay = self.base_delay_seconds + jitter

        if elapsed < required_delay:
            time.sleep(required_delay - elapsed)

        self._last_request_time = time.monotonic()
