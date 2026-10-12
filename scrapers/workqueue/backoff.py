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
    if base_seconds <= 0 or max_seconds < 0:
        raise ValueError("release backoff requires positive base and nonnegative maximum")
    exponent = min(receive_count - 1, max_seconds.bit_length())
    return min(base_seconds * (1 << exponent), max_seconds)
