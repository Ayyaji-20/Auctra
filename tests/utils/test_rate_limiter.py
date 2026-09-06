from __future__ import annotations

from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from utils.rate_limiter import RateLimiter, sleep_interruptibly


def test_rate_limiter_adds_bounded_jitter_to_base_delay():
    limiter = RateLimiter(
        1.0,
        jitter_min_seconds=0.5,
        jitter_max_seconds=1.5,
    )
    limiter._last_request_time = 100.5

    with (
        patch("utils.rate_limiter.time.monotonic", return_value=100.5),
        patch("utils.rate_limiter.random.uniform", return_value=0.5),
        patch("utils.rate_limiter.time.sleep") as sleep,
    ):
        limiter.wait()

    sleep.assert_called_once_with(1.5)


def test_rate_limiter_rejects_invalid_jitter():
    with pytest.raises(ValueError, match="base_delay_seconds"):
        RateLimiter(0.0)

    with pytest.raises(ValueError, match="jitter_min_seconds"):
        RateLimiter(1.0, jitter_min_seconds=-0.1)

    with pytest.raises(ValueError, match="jitter_max_seconds"):
        RateLimiter(1.0, jitter_min_seconds=1.0, jitter_max_seconds=0.5)


def test_sleep_interruptibly_raises_when_should_stop():
    stop = {"requested": False}

    def sleep_fn(_duration: float) -> None:
        stop["requested"] = True

    with pytest.raises(KeyboardInterrupt):
        sleep_interruptibly(
            10.0,
            lambda: stop["requested"],
            monotonic_fn=lambda: 0.0,
            sleep_fn=sleep_fn,
        )


def test_baank_net_scraper_applies_source_jitter(settings):
    scraper = BaankNetScraper(
        Settings(scraper_request_delay_seconds=0.01, _env_file=None),
        source_config=BaankNetConfig(
            listing_request_delay_seconds=2.0,
            detail_request_delay_seconds=1.0,
            jitter_min_seconds=0.3,
            jitter_max_seconds=1.2,
        ),
    )

    assert scraper.rate_limiter.base_delay_seconds == pytest.approx(2.0)
    assert scraper.rate_limiter.jitter_min_seconds == 0.3
    assert scraper.rate_limiter.jitter_max_seconds == 1.2
    assert scraper._request_pacing.listing_delay_seconds == pytest.approx(2.0)
    assert scraper._request_pacing.detail_delay_seconds == pytest.approx(1.0)
