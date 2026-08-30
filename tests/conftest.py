import os

import pytest

from config.settings import Settings

pytest_plugins = ["tests.ingestion.v1.conftest"]


@pytest.fixture(autouse=True)
def _clear_scraper_env(monkeypatch: pytest.MonkeyPatch):
    """Prevent local shell/.env BAANK_NET_* and INGESTION_* vars from affecting tests."""
    for key in list(os.environ):
        upper = key.upper()
        if upper.endswith("_API_KEY") or upper.endswith("_REQUESTS_PER_SECOND"):
            if upper != "SCRAPER_REQUESTS_PER_SECOND":
                monkeypatch.delenv(key, raising=False)
        if upper.startswith("BAANK_NET_"):
            monkeypatch.delenv(key, raising=False)
        if upper.startswith("INGESTION_"):
            monkeypatch.delenv(key, raising=False)


@pytest.fixture
def settings() -> Settings:
    return Settings(
        scraper_requests_per_second=100.0,
        bank_a_api_key="test-bank-a-key",
    )

