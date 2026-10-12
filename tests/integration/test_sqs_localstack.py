"""LocalStack SQS smoke test. Skipped if localhost:4566 is down."""

from __future__ import annotations

import socket
import uuid

import pytest

from config.settings import Settings
from scrapers.workqueue.factory import create_property_work_queue
from scrapers.workqueue.models import PropertyWorkItem


def _localstack_available() -> bool:
    try:
        with socket.create_connection(("localhost", 4566), timeout=0.5):
            return True
    except OSError:
        return False


pytestmark = pytest.mark.skipif(
    not _localstack_available(),
    reason="LocalStack is not running on localhost:4566",
)


@pytest.fixture
def localstack_settings() -> Settings:
    return Settings(
        scraper_request_delay_seconds=0.01,
        aws_region="ap-south-1",
        aws_endpoint_url="http://localhost:4566",
        aws_access_key_id="test",
        aws_secret_access_key="test",
        sqs_wait_time_seconds=1,
        sqs_visibility_timeout_seconds=30,
        sqs_empty_receive_streak=1,
        _env_file=None,
    )


def test_sqs_enqueue_receive_delete_round_trip(localstack_settings: Settings):
    queue = create_property_work_queue(
        localstack_settings,
        queue_name="auctra-baanknet-properties",
    )
    client_run_id = str(uuid.uuid4())
    item = PropertyWorkItem(
        client_run_id=client_run_id,
        property_detail_id="297171",
        discovered_on_page=1,
    )

    # Drain any lingering messages from prior test runs in LocalStack
    while True:
        stale = queue.receive(max_messages=10)
        if not stale:
            break
        queue.delete([m.receipt_handle for m in stale])

    queue.enqueue_many([item])
    received = queue.receive(max_messages=1)
    assert len(received) == 1
    assert received[0].item == item

    queue.delete([received[0].receipt_handle])
