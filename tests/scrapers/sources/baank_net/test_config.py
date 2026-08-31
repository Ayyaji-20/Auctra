import pytest
from pydantic import ValidationError

from scrapers.sources.baank_net import BaankNetConfig


def test_baank_net_defaults():
    config = BaankNetConfig(_env_file=None)
    assert config.city_id == 3974
    assert config.city_name == "Bengaluru"
    assert config.bank_id == 11
    assert config.bank_name == "Union Bank of India"
    assert config.page == 1
    assert config.limit == 10
    assert config.page_limit is None
    assert config.fetch_detail is True
    assert config.request_delay_seconds == 10.0
    assert config.jitter_min_seconds == 0.3
    assert config.jitter_max_seconds == 1.2
    assert config.batch_size is None
    assert config.output_dir == "output/discoveries/baank_net"
    assert config.scraper_credential is None


def test_baank_net_settings_from_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_CITY_ID", "5000")
    monkeypatch.setenv("BAANK_NET_BANK_ID", "99")
    monkeypatch.setenv("BAANK_NET_LIMIT", "3")
    monkeypatch.setenv("BAANK_NET_PAGE_LIMIT", "2")
    config = BaankNetConfig(_env_file=None)
    assert config.city_id == 5000
    assert config.bank_id == 99
    assert config.limit == 3
    assert config.page_limit == 2


def test_baank_net_page_limit_empty_env_is_none(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_PAGE_LIMIT", "")
    config = BaankNetConfig(_env_file=None)
    assert config.page_limit is None


def test_invalid_baank_net_limit_raises():
    with pytest.raises(ValidationError, match="page and limit"):
        BaankNetConfig(limit=0, _env_file=None)


def test_invalid_baank_net_page_limit_raises():
    with pytest.raises(ValidationError, match="page_limit"):
        BaankNetConfig(page_limit=0, _env_file=None)


def test_baank_net_batch_size_and_credential_from_env(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_BATCH_SIZE", "25")
    monkeypatch.setenv("BAANK_NET_OUTPUT_DIR", "output/custom-discoveries")
    monkeypatch.setenv("BAANK_NET_SCRAPER_CREDENTIAL", "ak_key.secret")
    config = BaankNetConfig(_env_file=None)
    assert config.batch_size == 25
    assert config.output_dir == "output/custom-discoveries"
    assert config.scraper_credential == "ak_key.secret"


def test_baank_net_empty_env_values_are_none(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BAANK_NET_BATCH_SIZE", "")
    monkeypatch.setenv("BAANK_NET_SCRAPER_CREDENTIAL", "")
    config = BaankNetConfig(_env_file=None)
    assert config.batch_size is None
    assert config.scraper_credential is None


def test_invalid_baank_net_batch_size_raises():
    with pytest.raises(ValidationError, match="batch_size"):
        BaankNetConfig(batch_size=0, _env_file=None)


def test_invalid_baank_net_jitter_bounds_raise():
    with pytest.raises(ValidationError, match="jitter_max_seconds"):
        BaankNetConfig(
            _env_file=None,
            jitter_min_seconds=2.0,
            jitter_max_seconds=1.0,
        )
