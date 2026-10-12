from __future__ import annotations

import json
import random
import time
from datetime import datetime, timezone

import boto3
import botocore.exceptions

from config.settings import Settings
from scrapers.workqueue.errors import (
    PersistentWorkQueueError,
    TransientWorkQueueError,
    WorkQueueError,
)
from scrapers.workqueue.models import (
    PropertyWorkItem,
    ReceivedWorkItem,
    original_message_payload,
    parse_message_body,
)
from utils.logger import get_logger

logger = get_logger(__name__)

_BATCH_SEND_SIZE = 10
_MAX_PARTIAL_SEND_RETRIES = 5
_DEFAULT_ENQUEUE_MAX_ATTEMPTS = 5
_INVALID_HANDLE_CODES = frozenset(
    {
        "ReceiptHandleIsInvalid",
        "InvalidParameterValue",
    }
)


def create_sqs_client(settings: Settings):
    return boto3.client("sqs", **settings.aws_sqs_client_kwargs())


def _map_sqs_error(exc: Exception) -> WorkQueueError:
    if isinstance(exc, botocore.exceptions.NoCredentialsError):
        return PersistentWorkQueueError(f"Persistent queue error: missing credentials - {exc}")
    if not isinstance(exc, botocore.exceptions.ClientError):
        return TransientWorkQueueError(f"Transient queue error: {exc}")
    error_code = exc.response.get("Error", {}).get("Code", "")
    if error_code in ("AWS.SimpleQueueService.NonExistentQueue", "AccessDenied", "InvalidClientTokenId", "SignatureDoesNotMatch", "UnrecognizedClientException", "AccessDeniedException"):
        return PersistentWorkQueueError(f"Persistent queue error: {error_code} - {exc}")
    return TransientWorkQueueError(f"Transient queue error: {error_code} - {exc}")


class SqsPropertyWorkQueue:
    """AWS SQS (or LocalStack) backed property work queue."""

    def __init__(
        self,
        client,
        *,
        queue_name: str,
        visibility_timeout_seconds: int,
        wait_time_seconds: int,
        enqueue_max_attempts: int = _DEFAULT_ENQUEUE_MAX_ATTEMPTS,
    ) -> None:
        self._client = client
        self._queue_name = queue_name
        self._visibility_timeout_seconds = visibility_timeout_seconds
        self._wait_time_seconds = wait_time_seconds
        self._enqueue_max_attempts = enqueue_max_attempts
        self._queue_url: str | None = None
        self._dlq_url: str | None = None

    @property
    def queue_url(self) -> str:
        if self._queue_url is None:
            try:
                response = self._client.get_queue_url(QueueName=self._queue_name)
            except self._client.exceptions.QueueDoesNotExist as exc:
                raise PersistentWorkQueueError(
                    f"SQS queue {self._queue_name!r} does not exist. "
                    "LocalStack: create queues with AWS CLI against "
                    "http://localhost:4566 (see README Step 3). "
                    "Production AWS: create the queue in your account or use IaC."
                ) from exc
            except Exception as exc:
                raise _map_sqs_error(exc) from exc
            self._queue_url = str(response["QueueUrl"])
        return self._queue_url

    @property
    def dlq_url(self) -> str:
        if self._dlq_url is None:
            dlq_name = f"{self._queue_name}-dlq"
            try:
                response = self._client.get_queue_url(QueueName=dlq_name)
            except self._client.exceptions.QueueDoesNotExist as exc:
                raise PersistentWorkQueueError(
                    f"SQS dead-letter queue {dlq_name!r} does not exist."
                ) from exc
            except Exception as exc:
                raise _map_sqs_error(exc) from exc
            self._dlq_url = str(response["QueueUrl"])
        return self._dlq_url

    def enqueue_many(self, items: list[PropertyWorkItem]) -> None:
        if not items:
            return
        pending = list(items)
        partial_retries = 0
        while pending:
            batch = pending[:_BATCH_SEND_SIZE]
            pending = pending[_BATCH_SEND_SIZE:]
            failed_items = self._send_batch_with_retry(batch)
            if not failed_items:
                partial_retries = 0
                continue
            partial_retries += 1
            if partial_retries >= _MAX_PARTIAL_SEND_RETRIES:
                codes = "partial send exhaustion"
                raise WorkQueueError(
                    f"send_message_batch failed after {_MAX_PARTIAL_SEND_RETRIES} "
                    f"partial retries: {codes}"
                )
            pending = failed_items + pending

    def _send_batch_with_retry(
        self,
        batch: list[PropertyWorkItem],
    ) -> list[PropertyWorkItem]:
        """Send one SQS batch; return failed items (empty when fully accepted)."""
        remaining = list(batch)
        for attempt in range(1, self._enqueue_max_attempts + 1):
            entries = [
                {
                    "Id": str(index),
                    "MessageBody": json.dumps(item.to_wire(), separators=(",", ":")),
                }
                for index, item in enumerate(remaining)
            ]
            try:
                response = self._client.send_message_batch(
                    QueueUrl=self.queue_url,
                    Entries=entries,
                )
            except Exception as exc:
                if attempt >= self._enqueue_max_attempts:
                    raise WorkQueueError(
                        f"send_message_batch failed for all entries after "
                        f"{self._enqueue_max_attempts} attempt(s): {exc}"
                    ) from exc
                self._sleep_before_enqueue_retry(attempt, str(exc))
                continue

            failed = response.get("Failed") or []
            if not failed:
                return []
            if len(failed) == len(remaining):
                codes = ", ".join(entry.get("Code", "?") for entry in failed)
                if attempt >= self._enqueue_max_attempts:
                    raise WorkQueueError(
                        f"send_message_batch failed for all entries after "
                        f"{self._enqueue_max_attempts} attempt(s): {codes}"
                    )
                self._sleep_before_enqueue_retry(attempt, codes)
                continue

            failed_ids = {entry["Id"] for entry in failed}
            return [remaining[int(entry_id)] for entry_id in sorted(failed_ids)]

        raise AssertionError("unreachable")

    def _sleep_before_enqueue_retry(self, attempt: int, detail: str) -> None:
        delay = min(2.0 ** (attempt - 1), 8.0) + random.uniform(0.1, 0.5)
        logger.warning(
            "SQS enqueue retry in %.1fs (attempt %d/%d): %s",
            delay,
            attempt,
            self._enqueue_max_attempts,
            detail,
        )
        time.sleep(delay)

    def _to_received_items(self, response: dict) -> list[ReceivedWorkItem]:
        messages = response.get("Messages") or []
        received: list[ReceivedWorkItem] = []
        for message in messages:
            body = message.get("Body")
            handle = message.get("ReceiptHandle")
            if not isinstance(body, str) or not isinstance(handle, str):
                continue
            attrs = message.get("Attributes") or {}
            raw_count = attrs.get("ApproximateReceiveCount", "1")
            try:
                receive_count = int(raw_count)
            except ValueError:
                receive_count = 1
            try:
                item = parse_message_body(body)
            except ValueError:
                item = None
            received.append(
                ReceivedWorkItem(
                    item=item,
                    receipt_handle=handle,
                    receive_count=receive_count,
                    raw_body=body,
                )
            )
        return received

    def receive(self, *, max_messages: int) -> list[ReceivedWorkItem]:
        try:
            response = self._client.receive_message(
                QueueUrl=self.queue_url,
                MaxNumberOfMessages=min(max_messages, 10),
                WaitTimeSeconds=self._wait_time_seconds,
                VisibilityTimeout=self._visibility_timeout_seconds,
                AttributeNames=["ApproximateReceiveCount"],
            )
        except Exception as exc:
            raise _map_sqs_error(exc) from exc
        return self._to_received_items(response)

    def delete(self, receipt_handles: list[str]) -> None:
        if not receipt_handles:
            return
        for start in range(0, len(receipt_handles), _BATCH_SEND_SIZE):
            chunk = receipt_handles[start : start + _BATCH_SEND_SIZE]
            entries = [
                {"Id": str(index), "ReceiptHandle": handle}
                for index, handle in enumerate(chunk)
            ]
            response = self._client.delete_message_batch(
                QueueUrl=self.queue_url,
                Entries=entries,
            )
            failed = response.get("Failed") or []
            for entry in failed:
                code = entry.get("Code")
                if code in _INVALID_HANDLE_CODES:
                    logger.debug(
                        "delete dropped stale receipt handle (%s)",
                        code,
                    )
                    continue
                raise WorkQueueError(
                    f"delete_message_batch failed: {entry.get('Message')}"
                )

    def release(self, receipt_handle: str, *, delay_seconds: int) -> None:
        self._client.change_message_visibility(
            QueueUrl=self.queue_url,
            ReceiptHandle=receipt_handle,
            VisibilityTimeout=max(0, delay_seconds),
        )

    def heartbeat(self, receipt_handles: list[str], *, seconds: int) -> None:
        if not receipt_handles:
            return
        for start in range(0, len(receipt_handles), _BATCH_SEND_SIZE):
            chunk = receipt_handles[start : start + _BATCH_SEND_SIZE]
            entries = [
                {
                    "Id": str(index),
                    "ReceiptHandle": handle,
                    "VisibilityTimeout": seconds,
                }
                for index, handle in enumerate(chunk)
            ]
            response = self._client.change_message_visibility_batch(
                QueueUrl=self.queue_url,
                Entries=entries,
            )
            failed = response.get("Failed") or []
            for entry in failed:
                code = entry.get("Code")
                raise WorkQueueError(
                    f"change_message_visibility_batch failed ({code}): {entry.get('Message')}"
                )

    def publish_dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None:
        envelope = {
            "schemaVersion": 1,
            "failedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            "reason": reason,
            "errorCode": error_code,
            "errorMessage": error_message,
            "receiveCount": item.receive_count,
            "clientRunId": item.item.client_run_id if item.item is not None else None,
            "originalMessage": original_message_payload(item.raw_body),
        }
        self._client.send_message(
            QueueUrl=self.dlq_url,
            MessageBody=json.dumps(envelope, separators=(",", ":")),
        )

    def dead_letter(
        self,
        item: ReceivedWorkItem,
        *,
        reason: str,
        error_code: str,
        error_message: str,
    ) -> None:
        self.publish_dead_letter(
            item,
            reason=reason,
            error_code=error_code,
            error_message=error_message,
        )
        self.delete([item.receipt_handle])

    def receive_dead_letter(
        self, *, max_messages: int = 10
    ) -> list[ReceivedWorkItem]:
        try:
            response = self._client.receive_message(
                QueueUrl=self.dlq_url,
                MaxNumberOfMessages=min(max(1, max_messages), 10),
                WaitTimeSeconds=0,
                AttributeNames=["ApproximateReceiveCount"],
            )
        except Exception as exc:
            raise _map_sqs_error(exc) from exc
        return self._to_received_items(response)

    def delete_dead_letter(self, receipt_handles: list[str]) -> None:
        if not receipt_handles:
            return
        for start in range(0, len(receipt_handles), _BATCH_SEND_SIZE):
            chunk = receipt_handles[start : start + _BATCH_SEND_SIZE]
            entries = [
                {"Id": str(i), "ReceiptHandle": handle}
                for i, handle in enumerate(chunk)
            ]
            response = self._client.delete_message_batch(
                QueueUrl=self.dlq_url,
                Entries=entries,
            )
            failed = response.get("Failed") or []
            for entry in failed:
                code = entry.get("Code")
                if code in _INVALID_HANDLE_CODES:
                    continue
                raise WorkQueueError(
                    f"delete_message_batch failed: {entry.get('Message')}"
                )

    def pending_count(self) -> int:
        return self._approximate_count("ApproximateNumberOfMessages")

    def not_visible_count(self) -> int:
        return self._approximate_count("ApproximateNumberOfMessagesNotVisible")

    def depth_snapshot(self) -> tuple[int, int]:
        try:
            response = self._client.get_queue_attributes(
                QueueUrl=self.queue_url,
                AttributeNames=[
                    "ApproximateNumberOfMessages",
                    "ApproximateNumberOfMessagesNotVisible",
                ],
            )
        except Exception as exc:
            raise _map_sqs_error(exc) from exc
        attrs = response.get("Attributes") or {}
        try:
            pending = int(attrs.get("ApproximateNumberOfMessages", "0"))
        except ValueError:
            pending = 0
        try:
            in_flight = int(attrs.get("ApproximateNumberOfMessagesNotVisible", "0"))
        except ValueError:
            in_flight = 0
        return pending, in_flight

    def _approximate_count(self, attribute: str) -> int:
        try:
            response = self._client.get_queue_attributes(
                QueueUrl=self.queue_url,
                AttributeNames=[attribute],
            )
        except Exception as exc:
            raise _map_sqs_error(exc) from exc
        attrs = response.get("Attributes") or {}
        raw = attrs.get(attribute, "0")
        try:
            return int(raw)
        except ValueError:
            return 0

    def peek_foreign_client_run_ids(
        self,
        *,
        active_client_run_id: str,
        max_messages: int = 10,
    ) -> set[str]:
        """Sample queued messages and return clientRunIds that are not the active run."""
        response = self._client.receive_message(
            QueueUrl=self.queue_url,
            MaxNumberOfMessages=min(max_messages, 10),
            WaitTimeSeconds=0,
            VisibilityTimeout=0,
        )
        foreign: set[str] = set()
        handles_to_release: list[str] = []
        for message in response.get("Messages") or []:
            body = message.get("Body")
            handle = message.get("ReceiptHandle")
            if not isinstance(body, str) or not isinstance(handle, str):
                continue
            try:
                item = parse_message_body(body)
            except ValueError:
                handles_to_release.append(handle)
                continue
            if item.client_run_id != active_client_run_id:
                foreign.add(item.client_run_id)
            handles_to_release.append(handle)
        for handle in handles_to_release:
            try:
                self.release(handle, delay_seconds=0)
            except Exception:
                logger.debug("could not release peeked message", exc_info=True)
        return foreign
