"""BaankNet adapter: collect scraper state and publish crawl-run summaries."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.crawl.failure_category import classify_run_outcome
from scrapers.crawl.run_metrics import RunMetrics
from scrapers.crawl.run_reporting import log_run_final, log_run_start, run_summary_path, write_run_summary
from scrapers.crawl.run_summary import (
    CrawlRunSummary,
    build_final_summary,
    build_run_counters,
    build_start_summary,
    checkpoint_snapshot,
)
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX

if TYPE_CHECKING:
    from scrapers.sources.baank_net.scraper import BaankNetScraper, CrawlRunContext


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _elapsed_seconds(started_monotonic: float) -> float:
    return round(time.monotonic() - started_monotonic, 3)


def publish_run_start(
    scraper: BaankNetScraper,
    ctx: CrawlRunContext,
    *,
    logger: logging.Logger,
    run_metrics: RunMetrics,
) -> CrawlRunSummary:
    resumed = ctx.identity.starting_batch_sequence > 1
    summary = build_start_summary(
        client_run_id=ctx.client_run_id,
        source_name=SOURCE_LISTING_PREFIX,
        contract_version=CONTRACT_VERSION,
        crawl_scope=scraper.crawl_scope(),
        run_mode=scraper.settings.ingestion_run_mode,
        run_started_at=ctx.identity.run_started_at,
        resumed=resumed,
        crawl_run_id=scraper.last_crawl_run_id,
    )
    summary = _with_metrics(summary, run_metrics)
    path = run_summary_path(Path(scraper.output_root), ctx.client_run_id)
    write_run_summary(path, summary)
    log_run_start(logger, summary)
    scraper.last_run_summary = summary
    scraper._run_summary_start = summary
    return summary


def publish_run_final(
    scraper: BaankNetScraper,
    start: CrawlRunSummary | None,
    *,
    logger: logging.Logger,
    run_metrics: RunMetrics,
    scrape_error: BaseException | None,
    run_aborted: bool,
    started_monotonic: float,
) -> CrawlRunSummary | None:
    if start is None:
        return None

    discovery = scraper.last_discovery
    batch = scraper.last_batch_run
    discovered = len(discovery.listing_refs) if discovery is not None else 0
    duplicated = discovery.duplicates_skipped if discovery is not None else 0
    pages_visited = discovery.pages_visited if discovery is not None else 0
    visited_states = (
        list(discovery.visited_discovery_states) if discovery is not None else []
    )
    pagination_loop = (
        discovery.pagination_loop_detected if discovery is not None else False
    )
    run_state = discovery.run_state if discovery is not None else batch.run_state if batch else "failed"
    stop_reason = discovery.stop_reason if discovery is not None else None
    is_complete = discovery.is_complete if discovery is not None else False

    rejected_validation = scraper.local_skip_count
    normalized = max(discovered - rejected_validation, 0)
    counters = build_run_counters(
        pages_visited=pages_visited,
        discovered=discovered,
        duplicated=duplicated,
        normalized=normalized,
        mapping_error_count=len(scraper.mapping_errors),
        local_skip_count=rejected_validation,
        submitted=batch.submitted_record_count if batch is not None else 0,
        batch_count=batch.batch_count if batch is not None else 0,
        last_sequence=batch.last_sequence if batch is not None else 0,
    )
    failure = classify_run_outcome(
        scrape_error=scrape_error,
        handoff_failure=scraper.last_handoff_failure,
        mapping_error_count=len(scraper.mapping_errors),
        pagination_loop_detected=pagination_loop,
        run_aborted=run_aborted,
    )
    checkpoint = checkpoint_snapshot(scraper.last_checkpoint)
    summary = build_final_summary(
        start,
        counters=counters,
        visited_discovery_states=visited_states,
        run_state=run_state,
        stop_reason=stop_reason,
        is_complete=is_complete,
        failure=failure,
        checkpoint=checkpoint,
        metrics=run_metrics,
        run_ended_at=_utc_now(),
        duration_seconds=_elapsed_seconds(started_monotonic),
        crawl_run_id=scraper.last_crawl_run_id,
    )
    path = run_summary_path(Path(scraper.output_root), start.client_run_id)
    write_run_summary(path, summary)
    log_run_final(logger, summary)
    if summary.is_complete:
        logger.info(
            "Run reported isComplete=true; stale-listing review applies only after "
            "API run status is COMPLETED"
        )
    elif summary.is_complete is False:
        logger.info(
            "Run is not a complete inventory scope (discovery isComplete=false); "
            "stale-listing review must not use this run"
        )
    scraper.last_run_summary = summary
    return summary


def _with_metrics(summary: CrawlRunSummary, metrics: RunMetrics) -> CrawlRunSummary:
    return CrawlRunSummary(
        phase=summary.phase,
        client_run_id=summary.client_run_id,
        source_name=summary.source_name,
        contract_version=summary.contract_version,
        crawl_scope=summary.crawl_scope,
        run_mode=summary.run_mode,
        run_started_at=summary.run_started_at,
        run_ended_at=summary.run_ended_at,
        duration_seconds=summary.duration_seconds,
        crawl_run_id=summary.crawl_run_id,
        resumed=summary.resumed,
        counters=summary.counters,
        visited_discovery_states=summary.visited_discovery_states,
        run_state=summary.run_state,
        stop_reason=summary.stop_reason,
        is_complete=summary.is_complete,
        failure=summary.failure,
        checkpoint=summary.checkpoint,
        metrics=metrics,
        reconcile_warnings=summary.reconcile_warnings,
    )
