"""Shared helpers for BaankNet source tests."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "baanknet"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def mock_urlopen_response(status: int = 200, body: bytes = b"{}") -> MagicMock:
    response = MagicMock()
    response.status = status
    response.read.return_value = body
    response.headers = {"Content-Type": "application/json"}
    response.__enter__ = lambda self: self
    response.__exit__ = lambda self, *args: False
    return response


def make_settings(**overrides: object) -> Settings:
    return Settings(scraper_request_delay_seconds=0.01, _env_file=None, **overrides)


# Production pacing is ~60s per request; tests must never wait for it. Any
# test asserting the real defaults should build BaankNetConfig() directly.
FAST_PACING: dict[str, object] = {
    "request_delay_seconds": 0.01,
    "jitter_min_seconds": 0.0,
    "jitter_max_seconds": 0.0,
}


def make_source_config(**overrides: object) -> BaankNetConfig:
    """Config.py defaults with request pacing collapsed so tests do not sleep."""
    return BaankNetConfig(**{**FAST_PACING, **overrides})


def make_filtered_source_config(**overrides: object) -> BaankNetConfig:
    """Scoped config for tests that assert city/bank filter behavior."""
    return make_source_config(
        city_id=3974,
        city_name="Bengaluru",
        bank_id=11,
        bank_name="Union Bank of India",
        **overrides,
    )


class LocalOnlySink:
    """Sink that is not server-bound, so no batch-size negotiation applies."""

    def accept_batch(self, batch, *, meta) -> None:  # pragma: no cover - not called
        raise AssertionError("accept_batch should not be called")

    def write_run_summary(self, summary) -> None:  # pragma: no cover - not called
        raise AssertionError("write_run_summary should not be called")


def make_scraper(
    *,
    app_settings: Settings | None = None,
    source_config: BaankNetConfig | None = None,
    **source_overrides: object,
) -> BaankNetScraper:
    return BaankNetScraper(
        app_settings or make_settings(),
        source_config=source_config or make_source_config(**source_overrides),
    )
