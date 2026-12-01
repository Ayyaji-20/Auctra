from __future__ import annotations

import logging
import random
import time
from dataclasses import dataclass
from datetime import datetime, timezone

import boto3
import botocore.exceptions

from scrapers.workqueue.queue import (
    PersistentQueueError,
    QueueDepth,
    QueueError,
    RawMessage,
    TransientQueueError,
)

__all__ = ["SqsConfig", "SqsQueue"]

_logger = logging.getLogger(__name__)
_BATCH = 10
_STALE_HANDLE_CODES = frozenset(
    {"ReceiptHandleIsInvalid", "InvalidParameterValue", "MessageNotInflight"}
)
_PERSISTENT_CODES = frozenset(
    {
        "AWS.SimpleQueueService.NonExistentQueue",
        "QueueDoesNotExist",
        "AccessDenied",
        "AccessDeniedException",
        "InvalidClientTokenId",
        "SignatureDoesNotMatch",
        "UnrecognizedClientException",
    }
)


@dataclass(frozen=True)
class SqsConfig:
    queue_name: str
    region: str
    endpoint_url: str | None = None
    access_key_id: str | None = None
    secret_access_key: str | None = None
    dead_letter_queue_name: str | None = None
    send_max_attempts: int = 5

# Translates low-level Amazon exceptions into our clean domain errors
def _map_error(exc: Exception) -> QueueError:
    if isinstance(exc, QueueError):
        return exc
    if isinstance(exc, botocore.exceptions.NoCredentialsError):
        return PersistentQueueError(f"missing AWS credentials: {exc}")
    if isinstance(exc, botocore.exceptions.ClientError):
        code = exc.response.get("Error", {}).get("Code", "")
        if code in _PERSISTENT_CODES:
            return PersistentQueueError(f"{code}: {exc}")
        return TransientQueueError(f"{code}: {exc}")
    return TransientQueueError(str(exc))

# helper to extract the AWS error code string
def _error_code(exc: Exception) -> str:
    if isinstance(exc, botocore.exceptions.ClientError):
        return str(exc.response.get("Error", {}).get("Code", ""))
    return ""


class SqsQueue:
    # MessageQueue over AWS SQS (or LocalStack).

    def __init__(
        self,
        client,
        *,
        queue_name: str,
        dead_letter_queue_name: str | None = None,
        send_max_attempts: int = 5,
    ) -> None:
        self._client = client
        self._queue_name = queue_name
        self._dlq_name = dead_letter_queue_name or f"{queue_name}-dlq"
        self._send_max_attempts = send_max_attempts
        self._urls: dict[str, str] = {}

    @classmethod
    def from_config(cls, config: SqsConfig) -> SqsQueue:
        kwargs: dict[str, str] = {"region_name": config.region}
        if config.endpoint_url:
            kwargs["endpoint_url"] = config.endpoint_url
        if config.access_key_id and config.secret_access_key:
            kwargs["aws_access_key_id"] = config.access_key_id
            kwargs["aws_secret_access_key"] = config.secret_access_key
        return cls(
            boto3.client("sqs", **kwargs),
            queue_name=config.queue_name,
            dead_letter_queue_name=config.dead_letter_queue_name,
            send_max_attempts=config.send_max_attempts,
        )

    def _url(self, name: str) -> str:
        if name not in self._urls:
            try:
                self._urls[name] = str(self._client.get_queue_url(QueueName=name)["QueueUrl"])
            except Exception as exc:
                if _error_code(exc) in ("AWS.SimpleQueueService.NonExistentQueue", "QueueDoesNotExist"):
                    raise PersistentQueueError(f"SQS queue {name!r} does not exist") from exc
                raise _map_error(exc) from exc
        return self._urls[name]

    def send_many(self, bodies: list[str]) -> None:
        for start in range(0, len(bodies), _BATCH):
            pending = list(bodies[start : start + _BATCH])
            for attempt in range(1, self._send_max_attempts + 1):
                entries = [{"Id": str(i), "MessageBody": body} for i, body in enumerate(pending)]
                try:
                    response = self._client.send_message_batch(
                        QueueUrl=self._url(self._queue_name), Entries=entries
                    )
                except Exception as exc:
                    error = _map_error(exc)
                    if isinstance(error, PersistentQueueError) or attempt >= self._send_max_attempts:
                        raise error from exc
                    self._sleep_before_retry(attempt, str(exc))
                    continue
                failed_ids = sorted(int(entry["Id"]) for entry in response.get("Failed") or [])
                if not failed_ids:
                    break
                if attempt >= self._send_max_attempts:
                    raise TransientQueueError(
                        f"send_message_batch left {len(failed_ids)} message(s) unsent after "
                        f"{self._send_max_attempts} attempt(s)"
                    )
                pending = [pending[i] for i in failed_ids]
                self._sleep_before_retry(attempt, f"{len(failed_ids)} entries failed")

    # Exponential Backoff with Jitter
    def _sleep_before_retry(self, attempt: int, detail: str) -> None:
        delay = min(2.0 ** (attempt - 1), 8.0) + random.uniform(0.1, 0.5)
        _logger.warning("SQS send retry in %.1fs (attempt %d): %s", delay, attempt, detail)
        time.sleep(delay)
    

    
    def receive(
        self, *, max_messages: int, wait_seconds: int, visibility_seconds: int
    ) -> list[RawMessage]:
        return self._receive(self._queue_name, max_messages, wait_seconds, visibility_seconds)

    def receive_dead_letter(
        self, *, max_messages: int, visibility_seconds: int
    ) -> list[RawMessage]:
        return self._receive(self._dlq_name, max_messages, 0, visibility_seconds)

    def _receive(
        self, name: str, max_messages: int, wait_seconds: int, visibility_seconds: int
    ) -> list[RawMessage]:
        try:
            response = self._client.receive_message(
                QueueUrl=self._url(name),
                MaxNumberOfMessages=min(max(1, max_messages), _BATCH),
                WaitTimeSeconds=wait_seconds,
                VisibilityTimeout=visibility_seconds,
                AttributeNames=["ApproximateReceiveCount", "SentTimestamp"],
            )
        except Exception as exc:
            raise _map_error(exc) from exc
        messages: list[RawMessage] = []
        for item in response.get("Messages") or []:
            body, handle = item.get("Body"), item.get("ReceiptHandle")
            if not isinstance(body, str) or not isinstance(handle, str):
                continue
            attrs = item.get("Attributes") or {}
            messages.append(
                RawMessage(
                    message_id=str(item.get("MessageId") or handle),
                    receipt_handle=handle,
                    body=body,
                    receive_count=_int(attrs.get("ApproximateReceiveCount"), 1),
                    sent_at=_sent_at(attrs.get("SentTimestamp")),
                )
            )
        return messages

    def delete(self, receipt_handles: list[str]) -> None:
        self._delete(self._queue_name, receipt_handles)

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        self._delete(self._dlq_name, receipt_handles)

    def _delete(self, name: str, receipt_handles: list[str]) -> None:
        for start in range(0, len(receipt_handles), _BATCH):
            chunk = receipt_handles[start : start + _BATCH]
            try:
                response = self._client.delete_message_batch(
                    QueueUrl=self._url(name),
                    Entries=[{"Id": str(i), "ReceiptHandle": h} for i, h in enumerate(chunk)],
                )
            except Exception as exc:
                raise _map_error(exc) from exc
            for entry in response.get("Failed") or []:
                if entry.get("Code") in _STALE_HANDLE_CODES:
                    continue
                raise TransientQueueError(f"delete failed ({entry.get('Code')}): {entry.get('Message')}")

    def change_visibility(self, receipt_handle: str, seconds: int) -> None:
        try:
            self._client.change_message_visibility(
                QueueUrl=self._url(self._queue_name),
                ReceiptHandle=receipt_handle,
                VisibilityTimeout=max(0, seconds),
            )
        except Exception as exc:
            if _error_code(exc) in _STALE_HANDLE_CODES:
                return
            raise _map_error(exc) from exc

    def extend_visibility(self, receipt_handles: list[str], seconds: int) -> list[str]:
        failed: list[str] = []
        for start in range(0, len(receipt_handles), _BATCH):
            chunk = receipt_handles[start : start + _BATCH]
            try:
                response = self._client.change_message_visibility_batch(
                    QueueUrl=self._url(self._queue_name),
                    Entries=[
                        {"Id": str(i), "ReceiptHandle": h, "VisibilityTimeout": seconds}
                        for i, h in enumerate(chunk)
                    ],
                )
            except Exception as exc:
                raise _map_error(exc) from exc
            failed.extend(chunk[int(entry["Id"])] for entry in response.get("Failed") or [])
        return failed

    def send_dead_letter(self, body: str) -> None:
        try:
            self._client.send_message(QueueUrl=self._url(self._dlq_name), MessageBody=body)
        except Exception as exc:
            raise _map_error(exc) from exc

    def depth(self) -> QueueDepth:
        try:
            response = self._client.get_queue_attributes(
                QueueUrl=self._url(self._queue_name),
                AttributeNames=["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"],
            )
        except Exception as exc:
            raise _map_error(exc) from exc
        attrs = response.get("Attributes") or {}
        return QueueDepth(
            visible=_int(attrs.get("ApproximateNumberOfMessages"), 0),
            in_flight=_int(attrs.get("ApproximateNumberOfMessagesNotVisible"), 0),
        )


def _int(value: object, default: int) -> int:
    try:
        return int(str(value))
    except (TypeError, ValueError):
        return default


def _sent_at(value: object) -> datetime | None:
    millis = _int(value, -1)
    if millis < 0:
        return None
    return datetime.fromtimestamp(millis / 1000, tz=timezone.utc)
