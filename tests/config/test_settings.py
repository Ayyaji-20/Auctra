import os
from pathlib import Path

import pytest

from config.settings import Settings


@pytest.fixture(autouse=True)
def _clear_scraper_env(monkeypatch: pytest.MonkeyPatch):
    for key in list(os.environ):
        upper = key.upper()
        if upper.endswith("_API_KEY") or upper.endswith("_REQUESTS_PER_SECOND"):
            if upper != "SCRAPER_REQUESTS_PER_SECOND":
                monkeypatch.delenv(key, raising=False)
        if upper.startswith("BAANK_NET_"):
            monkeypatch.delenv(key, raising=False)
        if upper.startswith("INGESTION_"):
            monkeypatch.delenv(key, raising=False)


def test_get_api_key_from_constructor_kwargs():
    settings = Settings(bank_a_api_key="from-kwargs", _env_file=None)
    assert settings.get_api_key("bank_a") == "from-kwargs"
    assert settings.get_api_key("BANK_A") == "from-kwargs"


def test_get_api_key_from_os_environ(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BANK_A_API_KEY", "from-os-env")
    settings = Settings(_env_file=None)
    assert settings.get_api_key("bank_a") == "from-os-env"


def test_get_api_key_from_env_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    env_file = tmp_path / ".env"
    env_file.write_text("BANK_B_API_KEY=from-env-file\n", encoding="utf-8")
    monkeypatch.chdir(tmp_path)

    settings = Settings(_env_file=str(env_file))
    assert settings.get_api_key("bank_b") == "from-env-file"


def test_get_api_key_missing_returns_none():
    settings = Settings(_env_file=None)
    assert settings.get_api_key("unknown_bank") is None


def test_per_scraper_requests_per_second_override(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BANK_A_REQUESTS_PER_SECOND", "0.25")
    settings = Settings(scraper_requests_per_second=1.0, _env_file=None)

    assert settings.get_requests_per_second("bank_a") == 0.25
    assert settings.get_requests_per_second("other") == 1.0


def test_invalid_per_scraper_rate_limit_raises(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BANK_A_REQUESTS_PER_SECOND", "not-a-number")
    settings = Settings(_env_file=None)

    with pytest.raises(ValueError, match="Invalid rate limit"):
        settings.get_requests_per_second("bank_a")


def test_invalid_http_timeout_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="http_timeout"):
        Settings(http_timeout=0, _env_file=None)


def test_invalid_http_retries_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="http_retries"):
        Settings(http_retries=-1, _env_file=None)


def test_baank_net_defaults():
    settings = Settings(_env_file=None)
    assert settings.baank_net_city_id == 3974
    assert settings.baank_net_city_name == "Bengaluru"
    assert settings.baank_net_bank_id == 11
    assert settings.baank_net_bank_name == "Union Bank of India"
    assert settings.baank_net_page == 1
    assert settings.baank_net_limit == 10
    assert settings.baank_net_page_limit is None
    assert settings.baank_net_fetch_detail is True


def test_baank_net_settings_from_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_CITY_ID", "5000")
    monkeypatch.setenv("BAANK_NET_BANK_ID", "99")
    monkeypatch.setenv("BAANK_NET_LIMIT", "3")
    monkeypatch.setenv("BAANK_NET_PAGE_LIMIT", "2")
    settings = Settings(_env_file=None)
    assert settings.baank_net_city_id == 5000
    assert settings.baank_net_bank_id == 99
    assert settings.baank_net_limit == 3
    assert settings.baank_net_page_limit == 2


def test_baank_net_page_limit_empty_env_is_none(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_PAGE_LIMIT", "")
    settings = Settings(_env_file=None)
    assert settings.baank_net_page_limit is None


def test_invalid_baank_net_limit_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="baank_net_page and baank_net_limit"):
        Settings(baank_net_limit=0, _env_file=None)


def test_invalid_baank_net_page_limit_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="baank_net_page_limit"):
        Settings(baank_net_page_limit=0, _env_file=None)


def test_ingestion_batch_size_default_and_cap(monkeypatch: pytest.MonkeyPatch):
    settings = Settings(_env_file=None)
    assert settings.ingestion_batch_size == 10
    assert settings.get_batch_size("baank_net") == 10

    monkeypatch.setenv("BAANK_NET_BATCH_SIZE", "150")
    settings = Settings(_env_file=None)
    assert settings.get_batch_size("baank_net") == 100


def test_invalid_ingestion_batch_size_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="ingestion_batch_size"):
        Settings(ingestion_batch_size=0, _env_file=None)
