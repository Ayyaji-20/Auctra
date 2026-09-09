from __future__ import annotations


def release_delay_seconds(
    receive_count: int,
    *,
    base_seconds: int,
    max_seconds: int,
) -> int:
    """Exponential backoff for SQS visibility release after a transient failure."""
    if receive_count <= 0:
        receive_count = 1
    delay = base_seconds * (2 ** (receive_count - 1))
    return min(delay, max_seconds)
