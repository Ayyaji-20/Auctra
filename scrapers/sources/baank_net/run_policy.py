"""One-shot start policy: may we begin source work right now?"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from scrapers.base.runtime_config import ScraperRuntimeConfig
from scrapers.sources.baank_net import exit_codes as codes


@dataclass(frozen=True)
class RunStartDecision:
    """Whether a scheduled run should crawl now, or exit without source work."""

    exit_code: int
    reason: str | None = None

    @property
    def should_crawl(self) -> bool:
        return self.exit_code == codes.SUCCESS and self.reason is None


def evaluate_run_start(
    runtime: ScraperRuntimeConfig,
    *,
    now: datetime,
) -> RunStartDecision:
    if not runtime.is_active:
        return RunStartDecision(
            exit_code=codes.SKIPPED,
            reason=f"scraper status is {runtime.status!r}, not ACTIVE",
        )
    if not runtime.is_run_time(now):
        next_run = (
            runtime.next_run_at.isoformat()
            if runtime.next_run_at is not None
            else "unknown"
        )
        return RunStartDecision(
            exit_code=codes.SKIPPED,
            reason=f"before scheduled nextRunAt ({next_run})",
        )
    return RunStartDecision(exit_code=codes.SUCCESS)
