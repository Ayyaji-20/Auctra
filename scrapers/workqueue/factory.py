from __future__ import annotations

from config.settings import Settings
from scrapers.workqueue.sqs import SqsPropertyWorkQueue, create_sqs_client


def create_property_work_queue(
    settings: Settings,
    *,
    client=None,
) -> SqsPropertyWorkQueue:
    sqs_client = client or create_sqs_client(settings)
    return SqsPropertyWorkQueue(
        sqs_client,
        queue_name=settings.sqs_queue_name,
        visibility_timeout_seconds=settings.sqs_visibility_timeout_seconds,
        wait_time_seconds=settings.sqs_wait_time_seconds,
    )
