from __future__ import annotations

import sys

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.handoff import HandoffError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from utils.logger import get_logger


def main(*, resume_client_run_id: str | None = None) -> None:
    logger = get_logger("baank_net")
    settings = Settings()
    if resume_client_run_id:
        settings = settings.model_copy(
            update={"ingestion_resume_client_run_id": resume_client_run_id}
        )
    scraper = BaankNetScraper(settings, source_config=BaankNetConfig())

    try:
        auctions = scraper.run()
        discovery = scraper.last_discovery
        if discovery is not None:
            logger.info(
                "Done: %d auctions from %d pages (%s, isComplete=%s, "
                "duplicatesSkipped=%d, %.3fs) -> %s",
                len(auctions),
                discovery.pages_visited,
                discovery.run_state,
                discovery.is_complete,
                discovery.duplicates_skipped,
                discovery.duration_seconds,
                scraper.output_file,
            )
        else:
            logger.info("Done: %d properties saved to %s", len(auctions), scraper.output_file)

        batch_run = scraper.last_batch_run
        if batch_run is not None:
            logger.info(
                "clientRunId=%s crawlRunId=%s",
                batch_run.client_run_id,
                scraper.last_crawl_run_id or "local",
            )
            logger.info(
                "Batches: %d files (%d records, lastSequence=%d, runState=%s, "
                "locallyRejected=%d) -> %s/%s",
                batch_run.batch_count,
                batch_run.submitted_record_count,
                batch_run.last_sequence,
                batch_run.run_state,
                batch_run.locally_rejected_count,
                scraper.batch_output_dir,
                batch_run.client_run_id,
            )
            if batch_run.error:
                logger.warning("Batch handoff error: %s", batch_run.error)
    except HandoffError as exc:
        failure = exc.failure
        logger.error(
            "Batch handoff failed: clientRunId=%s crawlRunId=%s page=%s "
            "batchId=%s sequence=%s attempts=%s/%s code=%s requestId=%s",
            failure.client_run_id,
            failure.crawl_run_id or "local",
            failure.page,
            failure.batch_id,
            failure.sequence,
            failure.attempt,
            failure.max_attempts,
            failure.error_code,
            failure.request_id or "-",
        )
        sys.exit(1)
    except ScrapeError:
        logger.exception("BaankNet scrape failed")
        sys.exit(1)
    except KeyboardInterrupt:
        checkpoint = scraper.last_checkpoint
        if checkpoint is not None:
            logger.warning(
                "Run interrupted; checkpoint preserved for clientRunId=%s at nextPage=%s",
                checkpoint.client_run_id,
                checkpoint.next_page,
            )
        else:
            logger.warning("Run interrupted")
        sys.exit(130)
