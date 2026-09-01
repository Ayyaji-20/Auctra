import os
from pathlib import Path

import pytest

from config.settings import Settings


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


def test_get_scraper_credential_from_os_environ(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_SCRAPER_CREDENTIAL", "ak_key.secret")
    settings = Settings(_env_file=None)
    assert settings.get_scraper_credential("baank_net") == "ak_key.secret"


def test_get_scraper_credential_missing_returns_none():
    settings = Settings(_env_file=None)
    assert settings.get_scraper_credential("baank_net") is None


def test_per_scraper_request_delay_seconds_override(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BANK_A_REQUEST_DELAY_SECONDS", "4.0")
    settings = Settings(scraper_request_delay_seconds=1.0, _env_file=None)

    assert settings.get_request_delay_seconds("bank_a") == 4.0
    assert settings.get_request_delay_seconds("other") == 1.0


def test_invalid_per_scraper_request_delay_raises(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BANK_A_REQUEST_DELAY_SECONDS", "not-a-number")
    settings = Settings(_env_file=None)

    with pytest.raises(ValueError, match="Invalid request delay"):
        settings.get_request_delay_seconds("bank_a")


def test_invalid_http_timeout_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="http_timeout"):
        Settings(http_timeout=0, _env_file=None)


def test_invalid_http_retries_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="http_retries"):
        Settings(http_retries=-1, _env_file=None)


def test_invalid_scraper_request_delay_seconds_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="scraper_request_delay_seconds"):
        Settings(scraper_request_delay_seconds=0, _env_file=None)


def test_resolve_batch_size_uses_default_then_source_override_and_caps():
    settings = Settings(_env_file=None)
    assert settings.ingestion_batch_size == 10
    assert settings.resolve_batch_size() == 10

    # A source override wins over the app default, but never over the contract cap.
    assert settings.resolve_batch_size(50) == 50
    assert settings.resolve_batch_size(150) == 100


def test_invalid_ingestion_batch_size_raises():
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="ingestion_batch_size"):
        Settings(ingestion_batch_size=0, _env_file=None)
