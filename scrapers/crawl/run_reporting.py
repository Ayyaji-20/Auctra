"""Write and log crawl-run summaries at the process edge."""

from __future__ import annotations

import logging
from pathlib import Path

from scrapers.crawl.run_summary import (
    CrawlRunSummary,
    format_run_summary_line,
    safe_run_summary_payload,
)
from utils.atomic_json import atomic_write_json


def run_summary_path(output_root: Path, client_run_id: str) -> Path:
    return output_root / "runs" / client_run_id / "crawl-run-summary.json"


def write_run_summary(path: Path, summary: CrawlRunSummary) -> None:
    atomic_write_json(path, safe_run_summary_payload(summary))


def log_run_start(logger: logging.Logger, summary: CrawlRunSummary) -> None:
    logger.info("Run started: %s", format_run_summary_line(summary))


def log_run_final(logger: logging.Logger, summary: CrawlRunSummary) -> None:
    logger.info("Run summary: %s", format_run_summary_line(summary))
    for warning in summary.reconcile_warnings:
        logger.warning("Run summary reconcile: %s", warning)
