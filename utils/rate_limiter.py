# Ensures requests are spaced out to avoid hitting the source too quickly.
import time

class RateLimiter:

    def __init__(self, requests_per_second: float):
        if requests_per_second <= 0:
            raise ValueError("requests_per_second must be greater than 0")

        self.delay = 1 / requests_per_second
        self._last_request_time = 0.0

    def wait(self) -> None:
        now = time.monotonic()

        elapsed = now - self._last_request_time

        if elapsed < self.delay:
            time.sleep(self.delay - elapsed)

        self._last_request_time = time.monotonic()