#Crawl-run identity and resume resolution for BaankNet.

from __future__ import annotations

import uuid
from typing import TYPE_CHECKING

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint import CheckpointError, CheckpointStore, CrawlCheckpoint
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from scrapers.sources.baank_net.models import CrawlRunIdentity

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper

#Load and validate a checkpoint; every failure becomes ScrapeError.
def load_resume_checkpoint(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
    resume_id: str,
) -> CrawlCheckpoint:
    try:
        checkpoint = checkpoint_store.load(resume_id)
    except CheckpointError as exc:
        raise ScrapeError(f"Cannot resume crawl run: {exc}") from exc
    if checkpoint is None:
        raise ScrapeError(
            f"Cannot resume crawl run: no checkpoint for clientRunId={resume_id!r}"
        )
    try:
        checkpoint.validate_for_resume(
            expected_source_name=SOURCE_LISTING_PREFIX,
            expected_scope=scraper._batch_crawl_scope(),
            expected_contract_version=CONTRACT_VERSION,
        )
    except CheckpointError as exc:
        raise ScrapeError(f"Cannot resume crawl run: {exc}") from exc
    return checkpoint

#Resumes the crawl
def resume_run_identity(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
    resume_id: str,
) -> CrawlRunIdentity:
    checkpoint = load_resume_checkpoint(scraper, checkpoint_store, resume_id)
    scraper.last_checkpoint = checkpoint
    scraper.last_crawl_run_id = checkpoint.crawl_run_id
    scraper.logger.info(
        "Resuming BaankNet crawl run %s from page %s (last batch sequence %s)",
        checkpoint.client_run_id,
        checkpoint.next_page,
        checkpoint.last_accepted_batch_sequence,
    )
    scraper._log_crawl_scope()
    return CrawlRunIdentity(
        client_run_id=checkpoint.client_run_id,
        start_page=checkpoint.next_page,
        starting_batch_sequence=checkpoint.last_accepted_batch_sequence + 1,
        run_started_at=checkpoint.run_started_at_datetime(),
    )

# Creates a brand new crawl session
def new_run_identity(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
) -> CrawlRunIdentity:
    client_run_id = str(uuid.uuid4())
    initial = CrawlCheckpoint.new_run(
        client_run_id=client_run_id,
        source_name=SOURCE_LISTING_PREFIX,
        crawl_scope=scraper._batch_crawl_scope(),
        start_page=scraper.start_page,
        contract_version=CONTRACT_VERSION,
    )
    checkpoint_store.create(initial)
    scraper.last_checkpoint = initial
    scraper.last_crawl_run_id = None
    scraper.logger.info(
        "Started BaankNet crawl run %s at page %s",
        client_run_id,
        scraper.start_page,
    )
    scraper._log_crawl_scope()
    return CrawlRunIdentity(
        client_run_id=client_run_id,
        start_page=scraper.start_page,
        starting_batch_sequence=1,
        run_started_at=initial.run_started_at_datetime(),
    )

#Resolves where the crawl is new or resume
def resolve_run_identity(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
) -> CrawlRunIdentity:
    resume_id = scraper.settings.ingestion_resume_client_run_id
    if resume_id:
        return resume_run_identity(scraper, checkpoint_store, resume_id)
    return new_run_identity(scraper, checkpoint_store)


def attach_worker_identity(
    scraper: BaankNetScraper,
    checkpoint_store: CheckpointStore,
    client_run_id: str,
) -> CrawlRunIdentity:
    checkpoint = checkpoint_store.load(client_run_id)
    if checkpoint is None:
        raise ScrapeError(
            f"Cannot attach worker: no checkpoint for clientRunId={client_run_id!r}"
        )
    scraper.last_checkpoint = checkpoint
    scraper.last_crawl_run_id = checkpoint.crawl_run_id
    return CrawlRunIdentity(
        client_run_id=checkpoint.client_run_id,
        start_page=checkpoint.next_page,
        starting_batch_sequence=checkpoint.last_accepted_batch_sequence + 1,
        run_started_at=checkpoint.run_started_at_datetime(),
    )


