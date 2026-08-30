import pytest

from config.settings import Settings

pytest_plugins = ["tests.ingestion.v1.conftest"]


@pytest.fixture
def settings() -> Settings:
    return Settings(
        scraper_requests_per_second=100.0,
        bank_a_api_key="test-bank-a-key",
    )

