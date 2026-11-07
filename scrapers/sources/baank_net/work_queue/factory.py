from __future__ import annotations

from config.settings import Settings
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue
from scrapers.sources.baank_net.work_queue.sqs import SqsPropertyWorkQueue, create_sqs_client


def create_property_work_queue(
    settings: Settings,
    *,
    queue_name: str,
    client=None,
) -> PropertyWorkQueue:
    """Build the SQS work queue for a source-owned queue name."""
    if not queue_name.strip():
        raise ValueError("queue_name must be non-empty")
    sqs_client = client or create_sqs_client(settings)
    return SqsPropertyWorkQueue(
        sqs_client,
        queue_name=queue_name,
        visibility_timeout_seconds=settings.sqs_visibility_timeout_seconds,
        wait_time_seconds=settings.sqs_wait_time_seconds,
        enqueue_max_attempts=settings.sqs_enqueue_max_attempts,
    )
