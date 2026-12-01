from __future__ import annotations

from unittest.mock import MagicMock, patch

from config.settings import Settings
from scrapers.sources.baank_net.work_queue.sqs import create_sqs_client


def test_create_sqs_client_passes_localstack_kwargs_from_settings():
    settings = Settings(
        aws_region="ap-south-1",
        aws_endpoint_url="http://localhost:4566",
        aws_access_key_id="test",
        aws_secret_access_key="test",
        _env_file=None,
    )
    with patch("boto3.client") as mock_client:
        create_sqs_client(settings)
    mock_client.assert_called_once_with(
        "sqs",
        region_name="ap-south-1",
        endpoint_url="http://localhost:4566",
        aws_access_key_id="test",
        aws_secret_access_key="test",
    )


def test_create_sqs_client_production_uses_region_only():
    settings = Settings(aws_region="ap-south-1", _env_file=None)
    with patch("boto3.client") as mock_client:
        create_sqs_client(settings)
    mock_client.assert_called_once_with("sqs", region_name="ap-south-1")
