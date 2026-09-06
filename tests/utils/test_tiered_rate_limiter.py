from __future__ import annotations

from unittest.mock import patch

import pytest

from utils.rate_limiter import TieredRateLimiter


def test_tiered_rate_limiter_uses_listing_delay_for_listing_pace():
    limiter = TieredRateLimiter(
        listing_delay_seconds=60.0,
        detail_delay_seconds=12.0,
        jitter_min_seconds=0.0,
        jitter_max_seconds=0.0,
    )
    limiter._last_request_time = 100.0

    with (
        patch("utils.rate_limiter.time.monotonic", return_value=100.0),
        patch("utils.rate_limiter.sleep_interruptibly") as sleep,
    ):
        limiter.wait(pace="listing")

    sleep.assert_called_once_with(60.0, None)


def test_tiered_rate_limiter_uses_detail_delay_for_detail_pace():
    limiter = TieredRateLimiter(
        listing_delay_seconds=60.0,
        detail_delay_seconds=12.0,
        jitter_min_seconds=0.0,
        jitter_max_seconds=0.0,
    )
    limiter._last_request_time = 100.0

    with (
        patch("utils.rate_limiter.time.monotonic", return_value=100.0),
        patch("utils.rate_limiter.sleep_interruptibly") as sleep,
    ):
        limiter.wait(pace="detail")

    sleep.assert_called_once_with(12.0, None)


def test_tiered_rate_limiter_rejects_invalid_delays():
    with pytest.raises(ValueError, match="listing and detail delay"):
        TieredRateLimiter(
            listing_delay_seconds=0.0,
            detail_delay_seconds=12.0,
        )
