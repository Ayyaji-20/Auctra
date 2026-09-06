"""Map a finished crawl into a documented process exit code."""

from __future__ import annotations

from scrapers.sources.baank_net import BaankNetScraper, exit_codes as codes
from scrapers.sources.baank_net.models import DiscoveryRunResult


def resolve_exit_code(
    scraper: BaankNetScraper,
    *,
    interrupted: bool = False,
) -> int:
    if interrupted:
        return codes.INTERRUPTED

    batch = scraper.last_batch_run
    if batch is not None and batch.run_state == "failed":
        return codes.RUNTIME_FAILURE

    discovery = scraper.last_discovery
    if discovery is None:
        return codes.SUCCESS

    if discovery.run_state == "failed":
        return codes.RUNTIME_FAILURE
    if discovery.stop_reason == "paused_by_policy":
        return codes.PARTIAL
    if discovery.run_state in {"partial", "aborted"}:
        return codes.PARTIAL
    return codes.SUCCESS


def discovery_summary_line(discovery: DiscoveryRunResult | None) -> str:
    if discovery is None:
        return "no discovery summary"
    return (
        f"state={discovery.run_state} isComplete={discovery.is_complete} "
        f"stopReason={discovery.stop_reason}"
    )
