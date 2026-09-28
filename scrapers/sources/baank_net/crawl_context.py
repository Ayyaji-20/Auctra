from __future__ import annotations

from email.iterators import walk
import time
from dataclasses import dataclass, field
from datetime import datetime

from ingestion.v1.batching import BatchBuffer
from scrapers.crawl.checkpoint import CheckpointStore
from scrapers.handoff import PageHandoffCoordinator
from scrapers.sinks.base import BatchSink
from scrapers.sources.baank_net.models import (
    BaankNetListingRef,
    CrawlRunIdentity,
    RunState,
)
from scrapers.workqueue.base import PropertyWorkQueue
from scrapers.workqueue.processor import PropertyWorkQueueProcessor
from utils.json_types import JsonValue


# Mutable state for one discovery walk.
@dataclass
class DiscoveryProgress:

    listing_refs: list[BaankNetListingRef] = field(default_factory=list)
    raw_properties: list[dict[str, JsonValue]] = field(default_factory=list)
    pages_visited: int = 0
    start_page: int = 1


# Terminal discovery-walk result.
@dataclass(frozen=True)
class DiscoveryStop:

    stop_reason: str
    run_state: RunState
    is_complete: bool


@dataclass
class CrawlRunContext:
    checkpoint_store: CheckpointStore
    identity: CrawlRunIdentity
    batch_sink: BatchSink
    batch_buffer: BatchBuffer
    handoff: PageHandoffCoordinator
    observed_at: datetime
    work_queue: PropertyWorkQueue
    drain_queue: bool
    queue_processor: PropertyWorkQueueProcessor | None = None

    @property
    def client_run_id(self) -> str:
        return self.identity.client_run_id


SOURCE_EXHAUSTED = DiscoveryStop("source_termination", "complete", True)
PAGE_LIMIT_REACHED = DiscoveryStop("page_limit", "limited", False)


def elapsed_seconds(started: float) -> float:
    return round(time.monotonic() - started, 3)


def index_listing_ref(ref: BaankNetListingRef) -> BaankNetListingRef:
    """Keep identity fields only; the listing body lives on the queue message."""
    return BaankNetListingRef(
        property_detail_id=ref.property_detail_id,
        source_url=ref.source_url,
        discovered_on_page=ref.discovered_on_page,
        auction_id=ref.auction_id,
    )
