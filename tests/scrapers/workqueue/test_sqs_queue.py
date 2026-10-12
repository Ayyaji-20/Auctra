from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from scrapers.workqueue.errors import WorkQueueError
from scrapers.workqueue.factory import create_property_work_queue
from scrapers.workqueue.models import PropertyWorkItem
from scrapers.workqueue.sqs import SqsPropertyWorkQueue


def _queue(client, *, visibility: int = 90) -> SqsPropertyWorkQueue:
    queue = SqsPropertyWorkQueue(
        client,
        queue_name="auctra-baanknet-properties",
        visibility_timeout_seconds=visibility,
        wait_time_seconds=2,
    )
    queue._queue_url = "https://sqs.example/q"
    queue._dlq_url = "https://sqs.example/q-dlq"
    return queue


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

    with pytest.raises(WorkQueueError, match="delete_message_batch failed"):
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

    with pytest.raises(WorkQueueError, match="partial retries"):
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
    assert queue._queue_name == "source-owned-queue"
