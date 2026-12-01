"""Shared helpers for BaankNet source tests."""

from __future__ import annotations

import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from unittest.mock import MagicMock, patch

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from tests.support.in_memory_queue import InMemoryPropertyWorkQueue

FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "baanknet"


def load_fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


@contextmanager
def no_detail_http(scraper: BaankNetScraper) -> Iterator[None]:
    """Keep listing-only mapping without hitting BaankNet detail APIs."""
    with (
        patch.object(scraper, "_fetch_property_detail_record", return_value=None),
        patch.object(scraper, "_fetch_detail_record", return_value=None),
        patch.object(scraper, "_fetch_auction_detail_record", return_value=None),
    ):
        yield


def mock_urlopen_response(status: int = 200, body: bytes = b"{}") -> MagicMock:
    response = MagicMock()
    response.status = status
    def enter_response(*_args):
        # Each urlopen context represents a fresh response, even when this fake is reused.
        response.read.side_effect = BytesIO(body).read
        return response

    response.read.side_effect = BytesIO(body).read
    response.__enter__ = enter_response
    response.headers = {"Content-Type": "application/json"}
    response.__exit__ = lambda self, *args: False
    return response


def listing_count_in_page_body(body: bytes | dict) -> int:
    payload = json.loads(body) if isinstance(body, bytes) else body
    hits = payload.get("data", {}).get("data", [])
    return len(hits) if isinstance(hits, list) else 0


def mock_detail_urlopen_response() -> MagicMock:
    stub = json.dumps({"data": {"propertyDocuments": []}}).encode()
    return mock_urlopen_response(body=stub)


class BaankNetMockDispatcher:
    """Request-aware mock dispatcher for BaankNet HTTP calls."""

    def __init__(
        self,
        *page_bodies: bytes | dict,
        detail_responses: dict[str, bytes | dict] | None = None,
        extra_responses: list[MagicMock] | None = None,
    ) -> None:
        self.page_bodies_by_page: dict[int, bytes] = {}
        self.raw_page_bodies: list[bytes] = []
        for idx, body in enumerate(page_bodies, start=1):
            encoded = json.dumps(body).encode("utf-8") if isinstance(body, dict) else body
            self.raw_page_bodies.append(encoded)
            try:
                payload = json.loads(encoded)
                current_page = payload.get("data", {}).get("currentPage", idx)
                self.page_bodies_by_page[int(current_page)] = encoded
            except Exception:
                self.page_bodies_by_page[idx] = encoded

        self.detail_responses = detail_responses or {}
        self.extra_responses = list(extra_responses or [])
        self._flat_list: list[MagicMock] | None = None

    def _build_flat_list(self) -> list[MagicMock]:
        items: list[MagicMock] = []
        for body in self.raw_page_bodies:
            items.append(mock_urlopen_response(body=body))
            detail_stubs = listing_count_in_page_body(body) * 2
            items.extend(mock_detail_urlopen_response() for _ in range(detail_stubs))
        items.extend(self.extra_responses)
        return items

    def __iter__(self):
        if self._flat_list is None:
            self._flat_list = self._build_flat_list()
        return iter(self._flat_list)

    def __getitem__(self, index):
        if self._flat_list is None:
            self._flat_list = self._build_flat_list()
        return self._flat_list[index]

    def __len__(self):
        if self._flat_list is None:
            self._flat_list = self._build_flat_list()
        return len(self._flat_list)

    def __add__(self, other):
        extras = list(self.extra_responses)
        if isinstance(other, list):
            extras.extend(other)
        elif isinstance(other, BaankNetMockDispatcher):
            extras.extend(other.extra_responses)
        return BaankNetMockDispatcher(
            *self.raw_page_bodies,
            detail_responses=self.detail_responses,
            extra_responses=extras,
        )

    def __call__(self, request, *args, **kwargs) -> MagicMock:
        url = getattr(request, "full_url", None) or str(request)
        data = getattr(request, "data", None)

        if "property-filter" in url:
            page = 1
            if data:
                try:
                    payload = json.loads(
                        data.decode("utf-8") if isinstance(data, (bytes, bytearray)) else data
                    )
                    page = int(payload.get("page", 1))
                except Exception:
                    page = 1
            if page in self.page_bodies_by_page:
                return mock_urlopen_response(body=self.page_bodies_by_page[page])
            if self.raw_page_bodies:
                idx = min(page - 1, len(self.raw_page_bodies) - 1)
                return mock_urlopen_response(body=self.raw_page_bodies[max(0, idx)])
            if self.extra_responses:
                return self.extra_responses.pop(0)
            return mock_urlopen_response(body=b"{}")

        if "/detail/" in url:
            parts = url.rstrip("/").split("/")
            property_id = parts[-1]
            if property_id in self.detail_responses:
                body = self.detail_responses[property_id]
                encoded = json.dumps(body).encode("utf-8") if isinstance(body, dict) else body
                return mock_urlopen_response(body=encoded)
            return mock_detail_urlopen_response()

        if self.extra_responses:
            return self.extra_responses.pop(0)
        return mock_urlopen_response(body=b"{}")


def urlopen_side_effect_for_scrape(*page_bodies: bytes | dict) -> BaankNetMockDispatcher:
    """Request-aware mock dispatcher for listing and detail scrape calls."""
    return BaankNetMockDispatcher(*page_bodies)


def make_settings(**overrides: object) -> Settings:
    return Settings(scraper_request_delay_seconds=0.01, _env_file=None, **overrides)


# Tests skip real pacing; use BaankNetConfig() to assert production delays.
FAST_PACING: dict[str, object] = {
    "listing_request_delay_seconds": 0.01,
    "detail_request_delay_seconds": 0.01,
    "jitter_min_seconds": 0.0,
    "jitter_max_seconds": 0.0,
    "max_pages": None,
    "anomaly_retry_delay_seconds": 0.0,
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
