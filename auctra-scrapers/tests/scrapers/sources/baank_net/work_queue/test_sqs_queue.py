from __future__ import annotations

import json
from unittest.mock import MagicMock

import pytest

from scrapers.sources.baank_net.work_queue.errors import WorkQueueError
from scrapers.sources.baank_net.work_queue.factory import create_property_work_queue
from scrapers.sources.baank_net.messages import PropertyWorkItem
from scrapers.sources.baank_net.work_queue.sqs import SqsPropertyWorkQueue


@pytest.fixture(autouse=True)
def _no_retry_sleep(monkeypatch):
    monkeypatch.setattr("scrapers.workqueue.sqs_queue.time.sleep", lambda _seconds: None)


def _queue(client, *, visibility: int = 90) -> SqsPropertyWorkQueue:
    client.get_queue_url.side_effect = lambda QueueName: {
        "QueueUrl": "https://sqs.example/q-dlq" if QueueName.endswith("-dlq") else "https://sqs.example/q"
    }
    return SqsPropertyWorkQueue(
        client,
        queue_name="auctra-baanknet-properties",
        visibility_timeout_seconds=visibility,
        wait_time_seconds=2,
    )


def _item(property_detail_id: str) -> PropertyWorkItem:
    return PropertyWorkItem(
        client_run_id="run-1",
        property_detail_id=property_detail_id,
        discovered_on_page=1,
        listing={"propertyDetailId": property_detail_id},
    )


def test_receive_passes_visibility_timeout():
    client = MagicMock()
    client.receive_message.return_value = {"Messages": []}
    queue = _queue(client, visibility=90)

    queue.receive(max_messages=5)

    client.receive_message.assert_called_once()
    kwargs = client.receive_message.call_args.kwargs
    assert kwargs["VisibilityTimeout"] == 90
    assert kwargs["WaitTimeSeconds"] == 2
    assert kwargs["MaxNumberOfMessages"] == 5


def test_delete_raises_on_failed_entries():
    client = MagicMock()
    client.delete_message_batch.return_value = {
        "Failed": [{"Id": "0", "Code": "InternalError", "Message": "boom"}],
    }
    queue = _queue(client)

    with pytest.raises(WorkQueueError, match="delete failed"):
        queue.delete(["handle-1"])


def test_delete_ignores_invalid_receipt_handles():
    client = MagicMock()
    client.delete_message_batch.return_value = {
        "Failed": [{"Id": "0", "Code": "ReceiptHandleIsInvalid", "Message": "gone"}],
    }
    queue = _queue(client)

    queue.delete(["stale-handle"])


@pytest.mark.parametrize("code", ["ReceiptHandleIsInvalid", "InvalidParameterValue", "InternalError"])
def test_heartbeat_failure_is_reported_for_ownership_control(code):
    client = MagicMock()
    client.change_message_visibility_batch.return_value = {
        "Failed": [{"Id": "0", "Code": code, "Message": "extension failed"}],
    }
    with pytest.raises(WorkQueueError, match="change_message_visibility_batch failed"):
        _queue(client).heartbeat(["handle"], seconds=90)


def test_enqueue_many_caps_partial_send_retries():
    client = MagicMock()
    client.send_message_batch.return_value = {
        "Failed": [{"Id": "0", "Code": "ServiceUnavailable", "Message": "busy"}],
    }
    queue = _queue(client)
    items = [_item(str(index)) for index in range(50)]

    with pytest.raises(WorkQueueError, match="unsent after 5 attempt"):
        queue.enqueue_many(items)

    assert client.send_message_batch.call_count == 5


def test_enqueue_many_raises_when_whole_batch_fails():
    client = MagicMock()
    client.send_message_batch.return_value = {
        "Failed": [{"Id": "0", "Code": "InternalError", "Message": "boom"}],
    }
    queue = _queue(client)

    with pytest.raises(WorkQueueError, match="after 5 attempt"):
        queue.enqueue_many([_item("1001")])

    assert client.send_message_batch.call_count == 5


def test_enqueue_many_retries_whole_batch_failure_then_succeeds():
    client = MagicMock()
    client.send_message_batch.side_effect = [
        {"Failed": [{"Id": "0", "Code": "InternalError", "Message": "boom"}]},
        {"Failed": []},
    ]
    queue = _queue(client)

    queue.enqueue_many([_item("1001")])

    assert client.send_message_batch.call_count == 2


def test_factory_uses_explicit_queue_name(settings):
    client = MagicMock()
    queue = create_property_work_queue(
        settings,
        queue_name="source-owned-queue",
        client=client,
    )
    client.get_queue_attributes.return_value = {"Attributes": {}}
    queue.depth_snapshot()
    client.get_queue_url.assert_called_once_with(QueueName="source-owned-queue")


def test_receive_dead_letter_valid_message():
    client = MagicMock()
    valid_body = json.dumps(_item("2001").to_wire())
    client.receive_message.return_value = {
        "Messages": [
            {
                "Body": valid_body,
                "ReceiptHandle": "dlq-handle-1",
                "Attributes": {"ApproximateReceiveCount": "3"},
            }
        ]
    }
    queue = _queue(client)

    items = queue.receive_dead_letter(max_messages=5)

    client.receive_message.assert_called_once_with(
        QueueUrl="https://sqs.example/q-dlq",
        MaxNumberOfMessages=5,
        WaitTimeSeconds=0,
        VisibilityTimeout=30,
        AttributeNames=["ApproximateReceiveCount", "SentTimestamp"],
    )
    assert len(items) == 1
    item = items[0]
    assert item.receipt_handle == "dlq-handle-1"
    assert item.receive_count == 3
    assert item.raw_body == valid_body
    assert item.item is not None
    assert item.item.property_detail_id == "2001"
    assert item.item.client_run_id == "run-1"


def test_receive_dead_letter_malformed_message_preserves_raw_fields():
    client = MagicMock()
    malformed_body = "{invalid-json"
    client.receive_message.return_value = {
        "Messages": [
            {
                "Body": malformed_body,
                "ReceiptHandle": "dlq-handle-bad",
                "Attributes": {"ApproximateReceiveCount": "5"},
            }
        ]
    }
    queue = _queue(client)

    items = queue.receive_dead_letter()

    assert len(items) == 1
    item = items[0]
    assert item.receipt_handle == "dlq-handle-bad"
    assert item.receive_count == 5
    assert item.raw_body == malformed_body
    assert item.item is None


def test_receive_dead_letter_mixed_messages():
    client = MagicMock()
    valid_body = json.dumps(_item("3001").to_wire())
    client.receive_message.return_value = {
        "Messages": [
            {
                "Body": valid_body,
                "ReceiptHandle": "dlq-h1",
                "Attributes": {"ApproximateReceiveCount": "2"},
            },
            {
                "Body": "not json",
                "ReceiptHandle": "dlq-h2",
                "Attributes": {"ApproximateReceiveCount": "not-int"},
            },
            {
                "Body": None,
                "ReceiptHandle": "dlq-h3",
            },
        ]
    }
    queue = _queue(client)

    items = queue.receive_dead_letter()

    assert len(items) == 2
    assert items[0].receipt_handle == "dlq-h1"
    assert items[0].receive_count == 2
    assert items[0].item is not None
    assert items[0].item.property_detail_id == "3001"

    assert items[1].receipt_handle == "dlq-h2"
    assert items[1].receive_count == 1
    assert items[1].raw_body == "not json"
    assert items[1].item is None
