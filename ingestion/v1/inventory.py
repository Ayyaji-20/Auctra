from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from ingestion.v1.batching import BatchRunSummary
from ingestion.v1.envelope import build_complete_request
from utils.json_types import JsonObject


@dataclass(frozen=True)
class DiscoveryInventory:
    """Deduped discovery outcome used to build a run-complete inventory report."""

    run_state: str
    is_complete: bool
    discovered_count: int


def discovery_inventory(
    *,
    run_state: str,
    is_complete: bool,
    discovered_count: int,
) -> DiscoveryInventory:
    return DiscoveryInventory(
        run_state=run_state,
        is_complete=is_complete,
        discovered_count=discovered_count,
    )


def unique_discovered_count(inventory: DiscoveryInventory | None) -> int:
    if inventory is None:
        return 0
    return inventory.discovered_count


def resolve_is_complete(inventory: DiscoveryInventory | None) -> bool:
    if inventory is None:
        return False
    return inventory.is_complete and inventory.run_state == "complete"


def may_report_run_complete(
    *,
    scrape_error: BaseException | None,
    run_aborted: bool,
    http_sink: bool,
) -> bool:
    return scrape_error is None and not run_aborted and http_sink


def supports_stale_review(*, api_status: str, is_complete: bool) -> bool:
    """Documented gate: only a committed complete inventory run may infer absence."""
    return api_status == "COMPLETED" and is_complete


def build_run_complete_request(
    *,
    ended_at: datetime,
    summary: BatchRunSummary,
    inventory: DiscoveryInventory | None,
) -> JsonObject:
    return build_complete_request(
        ended_at=ended_at,
        last_sequence=summary.last_sequence,
        discovered_count=unique_discovered_count(inventory),
        submitted_record_count=summary.submitted_record_count,
        locally_rejected_count=summary.locally_rejected_count,
        is_complete=resolve_is_complete(inventory),
    )
