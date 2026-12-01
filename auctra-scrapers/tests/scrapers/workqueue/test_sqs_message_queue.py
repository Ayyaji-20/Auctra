from unittest.mock import MagicMock

import botocore.exceptions
import pytest

from scrapers.workqueue.queue import PersistentQueueError, TransientQueueError
from scrapers.workqueue.sqs_queue import SqsQueue


def _client():
    client = MagicMock()
    client.get_queue_url.side_effect = lambda QueueName: {"QueueUrl": f"url/{QueueName}"}
    return client


def _client_error(code):
    return botocore.exceptions.ClientError({"Error": {"Code": code, "Message": code}}, "op")


def test_receive_maps_messages_and_uses_explicit_visibility():
    client = _client()
    client.receive_message.return_value = {
        "Messages": [
            {
                "MessageId": "id1",
                "ReceiptHandle": "h1",
                "Body": "{}",
                "Attributes": {"ApproximateReceiveCount": "3", "SentTimestamp": "1700000000000"},
            },
            {"MessageId": "bad", "Body": None, "ReceiptHandle": "h2"},
        ]
    }
    queue = SqsQueue(client, queue_name="q")
    [message] = queue.receive(max_messages=20, wait_seconds=10, visibility_seconds=120)
    assert (message.message_id, message.receipt_handle, message.receive_count) == ("id1", "h1", 3)
    assert message.sent_at is not None
    kwargs = client.receive_message.call_args.kwargs
    assert kwargs["QueueUrl"] == "url/q"
    assert kwargs["MaxNumberOfMessages"] == 10
    assert kwargs["VisibilityTimeout"] == 120


def test_extend_visibility_returns_failed_handles_only():
    client = _client()
    client.change_message_visibility_batch.return_value = {"Failed": [{"Id": "1", "Code": "ReceiptHandleIsInvalid"}]}
    queue = SqsQueue(client, queue_name="q")
    assert queue.extend_visibility(["h0", "h1", "h2"], 60) == ["h1"]


def test_delete_ignores_stale_handles_and_raises_on_other_failures():
    client = _client()
    client.delete_message_batch.return_value = {"Failed": [{"Id": "0", "Code": "ReceiptHandleIsInvalid"}]}
    SqsQueue(client, queue_name="q").delete(["h0"])
    client.delete_message_batch.return_value = {"Failed": [{"Id": "0", "Code": "InternalError"}]}
    with pytest.raises(TransientQueueError):
        SqsQueue(client, queue_name="q").delete(["h0"])


def test_change_visibility_ignores_stale_handle():
    client = _client()
    client.change_message_visibility.side_effect = _client_error("MessageNotInflight")
    SqsQueue(client, queue_name="q").change_visibility("h", 0)


def test_errors_are_mapped_to_transient_or_persistent():
    client = _client()
    client.receive_message.side_effect = _client_error("AccessDenied")
    with pytest.raises(PersistentQueueError):
        SqsQueue(client, queue_name="q").receive(max_messages=1, wait_seconds=0, visibility_seconds=30)
    client.receive_message.side_effect = _client_error("ServiceUnavailable")
    with pytest.raises(TransientQueueError):
        SqsQueue(client, queue_name="q").receive(max_messages=1, wait_seconds=0, visibility_seconds=30)


def test_missing_queue_is_persistent():
    client = MagicMock()
    client.get_queue_url.side_effect = _client_error("AWS.SimpleQueueService.NonExistentQueue")
    with pytest.raises(PersistentQueueError, match="does not exist"):
        SqsQueue(client, queue_name="q").depth()


def test_send_many_retries_partial_failures(monkeypatch):
    monkeypatch.setattr("scrapers.workqueue.sqs_queue.time.sleep", lambda _s: None)
    client = _client()
    client.send_message_batch.side_effect = [
        {"Failed": [{"Id": "1"}]},
        {"Failed": []},
    ]
    SqsQueue(client, queue_name="q").send_many(["a", "b"])
    second = client.send_message_batch.call_args_list[1].kwargs["Entries"]
    assert [entry["MessageBody"] for entry in second] == ["b"]


def test_dead_letter_queue_defaults_to_dlq_suffix():
    client = _client()
    SqsQueue(client, queue_name="q").send_dead_letter("x")
    assert client.send_message.call_args.kwargs["QueueUrl"] == "url/q-dlq"
