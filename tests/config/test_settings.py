from pathlib import Path

import pytest
from pydantic import ValidationError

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
    with pytest.raises(ValidationError, match="http_timeout"):
        Settings(http_timeout=0, _env_file=None)


def test_invalid_http_retries_raises():
    with pytest.raises(ValidationError, match="http_retries"):
        Settings(http_retries=-1, _env_file=None)


def test_invalid_scraper_request_delay_seconds_raises():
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
    with pytest.raises(ValidationError, match="ingestion_batch_size"):
        Settings(ingestion_batch_size=0, _env_file=None)


def test_sqs_queue_name_from_os_environ(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("SQS_QUEUE_NAME", "custom-baanknet-queue")
    settings = Settings(_env_file=None)
    assert settings.sqs_queue_name == "custom-baanknet-queue"


def test_aws_region_from_os_environ(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AWS_REGION", "eu-west-1")
    settings = Settings(_env_file=None)
    assert settings.aws_region == "eu-west-1"


def test_sqs_and_region_from_env_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("SQS_QUEUE_NAME", raising=False)
    monkeypatch.delenv("AWS_REGION", raising=False)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "SQS_QUEUE_NAME=from-env-file\nAWS_REGION=us-east-1\n",
        encoding="utf-8",
    )
    settings = Settings(_env_file=str(env_file))
    assert settings.sqs_queue_name == "from-env-file"
    assert settings.aws_region == "us-east-1"


def test_empty_sqs_queue_name_rejected():
    with pytest.raises(ValidationError):
        Settings(sqs_queue_name="", _env_file=None)


def test_sqs_queue_name_and_region_required(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("SQS_QUEUE_NAME", raising=False)
    monkeypatch.delenv("AWS_REGION", raising=False)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_aws_sqs_client_kwargs_localstack_from_env_file(tmp_path: Path):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                "AWS_ENDPOINT_URL=http://localhost:4566",
                "AWS_ACCESS_KEY_ID=test",
                "AWS_SECRET_ACCESS_KEY=test",
                "AWS_REGION=ap-south-1",
            ]
        ),
        encoding="utf-8",
    )
    settings = Settings(_env_file=str(env_file))
    kwargs = settings.aws_sqs_client_kwargs()
    assert kwargs["endpoint_url"] == "http://localhost:4566"
    assert kwargs["aws_access_key_id"] == "test"
    assert kwargs["aws_secret_access_key"] == "test"
    assert kwargs["region_name"] == "ap-south-1"


def test_aws_sqs_client_kwargs_production_omits_endpoint_and_optional_keys():
    settings = Settings(
        aws_region="ap-south-1",
        _env_file=None,
    )
    kwargs = settings.aws_sqs_client_kwargs()
    assert kwargs == {"region_name": "ap-south-1"}


def test_aws_endpoint_url_empty_string_becomes_none():
    settings = Settings(aws_endpoint_url="", _env_file=None)
    assert settings.aws_endpoint_url is None
