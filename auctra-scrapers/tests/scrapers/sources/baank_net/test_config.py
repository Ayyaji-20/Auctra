import pytest
from pydantic import ValidationError

from scrapers.sources.baank_net.daemon_config import DaemonConfig
from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig, load_baank_net_config


def test_baank_net_defaults():
    config = BaankNetConfig()
    assert config.city_id is None
    assert config.city_name is None
    assert config.bank_id is None
    assert config.bank_name is None
    assert config.only_active_auctions is True
    assert config.start_page == 1
    assert config.page_size == 25
    assert config.end_page is None
    assert config.max_pages is None
    assert config.submit_incomplete_records is True
    assert config.listing_request_delay_seconds == 60.0
    assert config.detail_request_delay_seconds == 12.0
    assert config.jitter_min_seconds == 0.3
    assert config.jitter_max_seconds == 1.2
    assert config.batch_size is None
    assert config.output_dir == "output/baank_net"
    assert config.sqs_queue_name == "auctra-baanknet-properties"


def test_daemon_config_defaults():
    config = DaemonConfig()
    assert config.polling_interval_seconds == 300
    assert config.checkpoint_max_age_hours == 24


def test_invalid_daemon_config_raises():
    with pytest.raises(ValidationError, match="greater than 0"):
        DaemonConfig(polling_interval_seconds=0)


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
        page_size=3,
        max_pages=2,
    )
    assert config.city_id == 5000
    assert config.bank_id == 99
    assert config.page_size == 3
    assert config.max_pages == 2


def test_effective_end_page_from_end_page():
    config = BaankNetConfig(start_page=5, end_page=10, max_pages=None)
    assert config.effective_end_page() == 10
    assert config.is_page_bounded() is True


def test_effective_end_page_from_max_pages():
    config = BaankNetConfig(start_page=5, max_pages=6)
    assert config.effective_end_page() == 10


def test_start_page_after_first_is_page_bounded():
    config = BaankNetConfig(start_page=3, max_pages=None)
    assert config.effective_end_page() is None
    assert config.is_page_bounded() is True


def test_unbounded_crawl_has_no_effective_end_page():
    config = BaankNetConfig(max_pages=None)
    assert config.effective_end_page() is None
    assert config.is_page_bounded() is False


def test_end_page_and_max_pages_are_mutually_exclusive():
    with pytest.raises(ValidationError, match="end_page or max_pages"):
        BaankNetConfig(end_page=10, max_pages=5)


def test_end_page_must_be_gte_start_page():
    with pytest.raises(ValidationError, match="end_page"):
        BaankNetConfig(start_page=10, end_page=5)


def test_invalid_baank_net_page_size_raises():
    with pytest.raises(ValidationError, match="start_page and page_size"):
        BaankNetConfig(page_size=0)


def test_invalid_baank_net_max_pages_raises():
    with pytest.raises(ValidationError, match="max_pages"):
        BaankNetConfig(max_pages=0)


def test_invalid_baank_net_end_page_raises():
    with pytest.raises(ValidationError, match="end_page"):
        BaankNetConfig(end_page=0)


def test_baank_net_batch_size_and_output_dir_from_constructor():
    config = BaankNetConfig(
        batch_size=25,
        output_dir="output/custom-discoveries",
    )
    assert config.batch_size == 25
    assert config.output_dir == "output/custom-discoveries"


def test_invalid_baank_net_batch_size_raises():
    with pytest.raises(ValidationError, match="batch_size"):
        BaankNetConfig(batch_size=0)


def test_invalid_baank_net_jitter_bounds_raise():
    with pytest.raises(ValidationError, match="jitter_max_seconds"):
        BaankNetConfig(
            jitter_min_seconds=2.0,
            jitter_max_seconds=1.0,
        )


def test_empty_sqs_queue_name_rejected():
    with pytest.raises(ValidationError, match="sqs_queue_name"):
        BaankNetConfig(sqs_queue_name="")


def test_load_baank_net_config_uses_default_queue_name():
    config = load_baank_net_config(Settings())
    assert config.sqs_queue_name == "auctra-baanknet-properties"


def test_load_baank_net_config_applies_sqs_queue_env_override(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setenv("BAANK_NET_SQS_QUEUE_NAME", "auctra-baanknet-staging")
    config = load_baank_net_config(Settings())
    assert config.sqs_queue_name == "auctra-baanknet-staging"


def test_load_baank_net_config_applies_sqs_queue_env_file_override(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "AWS_REGION=ap-south-1\n"
        "BAANK_NET_SQS_QUEUE_NAME=dev-auctra-baanknet-properties\n",
        encoding="utf-8",
    )

    config = load_baank_net_config(Settings(_env_file=str(env_file)))

    assert config.sqs_queue_name == "dev-auctra-baanknet-properties"
