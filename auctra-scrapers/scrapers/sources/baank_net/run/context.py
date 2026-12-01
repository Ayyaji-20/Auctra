#Crawl-run wiring for one BaankNet crawl (sink, queue, checkpoint).

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime

from ingestion.v1.batching import BatchBuffer
from scrapers.sources.baank_net.checkpoint import CheckpointStore
from scrapers.sources.baank_net.handoff import PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.sources.baank_net.discovery.progress import (
    PAGE_LIMIT_REACHED,
    SOURCE_EXHAUSTED,
    DiscoveryProgress,
    DiscoveryStop,
)
from scrapers.sources.baank_net.models import CrawlRunIdentity
from scrapers.sources.baank_net.work_queue.base import PropertyWorkQueue

__all__ = [
    "CrawlRunContext",
    "DiscoveryProgress",
    "DiscoveryStop",
    "PAGE_LIMIT_REACHED",
    "SOURCE_EXHAUSTED",
    "elapsed_seconds",
]


@dataclass
class CrawlRunContext:
    #Run wiring only; worker processor stays on the scraper while draining.
    checkpoint_store: CheckpointStore
    identity: CrawlRunIdentity
    batch_sink: BatchSink
    batch_buffer: BatchBuffer
    handoff: PageHandoffCoordinator
    observed_at: datetime
    work_queue: PropertyWorkQueue
    drain_queue: bool

    @property
    def client_run_id(self) -> str:
        return self.identity.client_run_id


def elapsed_seconds(started: float) -> float:
    return round(time.monotonic() - started, 3)
