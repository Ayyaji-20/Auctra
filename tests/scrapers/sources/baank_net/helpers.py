"""Shared helpers for BaankNet source tests."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import MagicMock, patch

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "baanknet"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


@contextmanager
def no_detail_http(scraper: BaankNetScraper) -> Iterator[None]:
    """Keep listing-only mapping without hitting BaankNet detail APIs."""
    with (
        patch.object(scraper, "_fetch_property_detail_record", return_value=None),
        patch.object(scraper, "_fetch_detail_record", return_value=None),
    ):
        yield


def mock_urlopen_response(status: int = 200, body: bytes = b"{}") -> MagicMock:
    response = MagicMock()
    response.status = status
    response.read.return_value = body
    response.headers = {"Content-Type": "application/json"}
    response.__enter__ = lambda self: self
    response.__exit__ = lambda self, *args: False
    return response


def listing_count_in_page_body(body: bytes | dict) -> int:
    payload = json.loads(body) if isinstance(body, bytes) else body
    hits = payload.get("data", {}).get("data", [])
    return len(hits) if isinstance(hits, list) else 0


def mock_detail_urlopen_response() -> MagicMock:
    stub = json.dumps({"data": {"propertyDocuments": []}}).encode()
    return mock_urlopen_response(body=stub)


def urlopen_side_effect_for_scrape(*page_bodies: bytes) -> list[MagicMock]:
    """Listing responses plus two no-op detail stubs per admitted listing."""
    side_effect: list[MagicMock] = []
    for body in page_bodies:
        side_effect.append(mock_urlopen_response(body=body))
        detail_stubs = listing_count_in_page_body(body) * 2
        side_effect.extend(mock_detail_urlopen_response() for _ in range(detail_stubs))
    return side_effect


def make_settings(**overrides: object) -> Settings:
    return Settings(scraper_request_delay_seconds=0.01, _env_file=None, **overrides)


# Production pacing is ~60s between listing pages and ~12s between detail calls;
# tests must never wait for it. Any test asserting real defaults should use
# BaankNetConfig() directly.
FAST_PACING: dict[str, object] = {
    "listing_request_delay_seconds": 0.01,
    "detail_request_delay_seconds": 0.01,
    "jitter_min_seconds": 0.0,
    "jitter_max_seconds": 0.0,
    "max_pages": None,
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


from scrapers.workqueue.in_memory import InMemoryPropertyWorkQueue
from scrapers.workqueue.base import PropertyWorkQueue


def in_memory_work_queue_factory() -> PropertyWorkQueue:
    return InMemoryPropertyWorkQueue()


def make_scraper(
    *,
    app_settings: Settings | None = None,
    source_config: BaankNetConfig | None = None,
    property_work_queue_factory: Callable[[], PropertyWorkQueue] | None = None,
    **source_overrides: object,
) -> BaankNetScraper:
    return BaankNetScraper(
        app_settings or make_settings(),
        source_config=source_config or make_source_config(**source_overrides),
        property_work_queue_factory=(
            property_work_queue_factory or in_memory_work_queue_factory
        ),
    )
