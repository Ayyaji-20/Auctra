import pytest

from config.settings import Settings


@pytest.fixture
def settings() -> Settings:
    return Settings(
        scraper_default_rate_limit=100.0,
        bank_a_api_key="test-bank-a-key",
    )

