import pytest
from pydantic import ValidationError

from scrapers.sources.baank_net import BaankNetConfig


def test_baank_net_defaults():
    config = BaankNetConfig()
    assert config.city_id == 3974
    assert config.city_name == "Bengaluru"
    assert config.bank_id == 11
    assert config.bank_name == "Union Bank of India"
    assert config.page == 1
    assert config.limit == 10
    assert config.page_limit is None
    assert config.fetch_detail is True
    assert config.request_delay_seconds == 6.0
    assert config.jitter_min_seconds == 0.3
    assert config.jitter_max_seconds == 1.2
    assert config.batch_size is None
    assert config.output_dir == "output/baank_net"
    assert config.scraper_credential is None


def test_baank_net_no_filters_when_ids_cleared():
    config = BaankNetConfig(
        city_id=None,
        city_name=None,
        bank_id=None,
        bank_name=None,
    )
    assert config.city_id is None
    assert config.bank_id is None
    assert config.city_name is None
    assert config.bank_name is None


def test_baank_net_settings_from_constructor_overrides():
    config = BaankNetConfig(
        city_id=5000,
        bank_id=99,
        limit=3,
        page_limit=2,
    )
    assert config.city_id == 5000
    assert config.bank_id == 99
    assert config.limit == 3
    assert config.page_limit == 2


def test_invalid_baank_net_limit_raises():
    with pytest.raises(ValidationError, match="page and limit"):
        BaankNetConfig(limit=0)


def test_invalid_baank_net_page_limit_raises():
    with pytest.raises(ValidationError, match="page_limit"):
        BaankNetConfig(page_limit=0)


def test_baank_net_batch_size_and_credential_from_constructor():
    config = BaankNetConfig(
        batch_size=25,
        output_dir="output/custom-discoveries",
        scraper_credential="ak_key.secret",
    )
    assert config.batch_size == 25
    assert config.output_dir == "output/custom-discoveries"
    assert config.scraper_credential == "ak_key.secret"


def test_invalid_baank_net_batch_size_raises():
    with pytest.raises(ValidationError, match="batch_size"):
        BaankNetConfig(batch_size=0)


def test_invalid_baank_net_jitter_bounds_raise():
    with pytest.raises(ValidationError, match="jitter_max_seconds"):
        BaankNetConfig(
            jitter_min_seconds=2.0,
            jitter_max_seconds=1.0,
        )
