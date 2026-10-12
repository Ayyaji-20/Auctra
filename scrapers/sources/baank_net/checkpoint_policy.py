from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ingestion.v1.constants import CONTRACT_VERSION
from scrapers.crawl.checkpoint import (
    CheckpointError,
    CheckpointStore,
    CrawlCheckpoint,
    checkpoint_last_progress_at,
)
from scrapers.crawl.local_checkpoint import LocalFileCheckpointStore
from scrapers.sources.baank_net.constants import SOURCE_LISTING_PREFIX
from utils.datetime_utils import require_iso_to_utc_datetime
from utils.json_types import JsonObject

ACTIVE_STATUS = "active"


# Checks whether a checkpoint is active, fresh, and in-scope for the current crawl run.
@dataclass(frozen=True)
class AutoResumeDecision:

    checkpoint: CrawlCheckpoint | None
    expired_discarded: int = 0

    @property
    def client_run_id(self) -> str | None:
        if self.checkpoint is None:
            return None
        return self.checkpoint.client_run_id

    @property
    def resumed(self) -> bool:
        return self.checkpoint is not None


@dataclass(frozen=True)
class RunResumePlan:
    """How the next crawl run should start."""

    client_run_id: str | None
    expired_discarded: int = 0
    auto_resumed: bool = False
    explicit_resume: bool = False
    checkpoint: CrawlCheckpoint | None = None

    @property
    def starts_new_run(self) -> bool:
        return self.client_run_id is None

    # Discovery is finished; the worker still has to drain and close the run.
    @property
    def awaits_worker(self) -> bool:
        return (
            self.checkpoint is not None
            and self.checkpoint.enumeration_complete
            and not self.explicit_resume
        )


def checkpoint_age(
    checkpoint: CrawlCheckpoint,
    *,
    now: datetime | None = None,
) -> timedelta:
    ref_now = now or datetime.now(timezone.utc)
    last_progress = checkpoint_last_progress_at(checkpoint)
    return ref_now - last_progress


def is_checkpoint_expired(
    checkpoint: CrawlCheckpoint,
    *,
    max_age_hours: int,
    now: datetime | None = None,
) -> bool:
    return checkpoint_age(checkpoint, now=now) >= timedelta(hours=max_age_hours)


def is_checkpoint_in_scope(
    checkpoint: CrawlCheckpoint,
    *,
    crawl_scope: JsonObject,
) -> bool:
    try:
        checkpoint.validate_for_resume(
            expected_source_name=SOURCE_LISTING_PREFIX,
            expected_scope=crawl_scope,
            expected_contract_version=CONTRACT_VERSION,
        )
    except CheckpointError:
        return False
    return True


def is_resumable(
    checkpoint: CrawlCheckpoint | None,
    *,
    crawl_scope: JsonObject,
    max_age_hours: int,
    now: datetime | None = None,
) -> bool:
    """A checkpoint is resumable when it is active, fresh, and same-scope."""
    if checkpoint is None or checkpoint.status != ACTIVE_STATUS:
        return False
    if is_checkpoint_expired(checkpoint, max_age_hours=max_age_hours, now=now):
        return False
    return is_checkpoint_in_scope(checkpoint, crawl_scope=crawl_scope)


# Read every readable checkpoint in the directory; skip corrupt files.
def load_checkpoints(
    store: CheckpointStore,
    checkpoint_dir: Path,
) -> list[CrawlCheckpoint]:
    checkpoints: list[CrawlCheckpoint] = []
    for path in sorted(checkpoint_dir.glob("*.json")):
        try:
            checkpoint = store.load(path.stem)
        except CheckpointError:
            continue
        if checkpoint is not None:
            checkpoints.append(checkpoint)
    return checkpoints

# Active, in-scope, enumerated checkpoints waiting for run close.
def list_awaiting_worker_checkpoints(
    checkpoint_dir: Path,
    *,
    crawl_scope: JsonObject,
    max_age_hours: int,
    now: datetime | None = None,
) -> list[CrawlCheckpoint]:
    if not checkpoint_dir.is_dir():
        return []

    store = LocalFileCheckpointStore(checkpoint_dir)
    awaiting: list[CrawlCheckpoint] = []
    for checkpoint in load_checkpoints(store, checkpoint_dir):
        if checkpoint.status != ACTIVE_STATUS:
            continue
        if not checkpoint.enumeration_complete:
            continue
        if not is_checkpoint_in_scope(checkpoint, crawl_scope=crawl_scope):
            continue
        if is_checkpoint_expired(checkpoint, max_age_hours=max_age_hours, now=now):
            continue
        awaiting.append(checkpoint)
    return sorted(awaiting, key=lambda item: item.updated_at)


# Resume the newest fresh active checkpoint; count expired ones as discarded.
def resolve_auto_resume(
    checkpoint_dir: Path,
    *,
    crawl_scope: JsonObject,
    max_age_hours: int,
    now: datetime | None = None,
) -> AutoResumeDecision:
    if not checkpoint_dir.is_dir():
        return AutoResumeDecision(checkpoint=None, expired_discarded=0)

    store = LocalFileCheckpointStore(checkpoint_dir)
    expired_discarded = 0
    candidates: list[CrawlCheckpoint] = []

    for checkpoint in load_checkpoints(store, checkpoint_dir):
        if checkpoint.status != ACTIVE_STATUS:
            continue
        if not is_checkpoint_in_scope(checkpoint, crawl_scope=crawl_scope):
            continue
        if is_checkpoint_expired(checkpoint, max_age_hours=max_age_hours, now=now):
            expired_discarded += 1
            continue
        candidates.append(checkpoint)

    if not candidates:
        return AutoResumeDecision(checkpoint=None, expired_discarded=expired_discarded)

    return AutoResumeDecision(
        checkpoint=max(candidates, key=lambda item: item.updated_at),
        expired_discarded=expired_discarded,
    )


# Return the newest active checkpoint that is in scope and not expired."
def find_resumable_checkpoint(
    checkpoint_dir: Path,
    *,
    crawl_scope: JsonObject,
    max_age_hours: int,
    now: datetime | None = None,
) -> CrawlCheckpoint | None:
    return resolve_auto_resume(
        checkpoint_dir,
        crawl_scope=crawl_scope,
        max_age_hours=max_age_hours,
        now=now,
    ).checkpoint


# Prefer an explicit id; otherwise auto-resume a fresh in-scope checkpoint.
def plan_run_resume(
    checkpoint_dir: Path,
    *,
    crawl_scope: JsonObject,
    max_age_hours: int,
    explicit_resume_id: str | None = None,
    now: datetime | None = None,
) -> RunResumePlan:
    if explicit_resume_id:
        return RunResumePlan(
            client_run_id=explicit_resume_id,
            explicit_resume=True,
        )

    decision = resolve_auto_resume(
        checkpoint_dir,
        crawl_scope=crawl_scope,
        max_age_hours=max_age_hours,
        now=now,
    )
    if decision.checkpoint is None:
        return RunResumePlan(
            client_run_id=None,
            expired_discarded=decision.expired_discarded,
        )
    return RunResumePlan(
        client_run_id=decision.checkpoint.client_run_id,
        expired_discarded=decision.expired_discarded,
        auto_resumed=True,
        checkpoint=decision.checkpoint,
    )


def log_run_resume_plan(
    logger: logging.Logger,
    plan: RunResumePlan,
    *,
    max_age_hours: int,
) -> None:
    if plan.expired_discarded:
        logger.info(
            "Discarded %d expired checkpoint(s) older than %sh for this crawl scope",
            plan.expired_discarded,
            max_age_hours,
        )
    if plan.awaits_worker and plan.client_run_id:
        logger.info(
            "Enumeration already finished for clientRunId=%s; "
            "waiting for the worker to close the run",
            plan.client_run_id,
        )
        return
    if plan.explicit_resume and plan.client_run_id:
        logger.info(
            "Resuming BaankNet crawl from explicit clientRunId=%s",
            plan.client_run_id,
        )
        return
    if plan.auto_resumed and plan.client_run_id:
        checkpoint = plan.checkpoint
        if checkpoint is not None:
            logger.info(
                "Resuming BaankNet crawl clientRunId=%s from page %s "
                "(last updated %s)",
                plan.client_run_id,
                checkpoint.next_page,
                checkpoint.updated_at,
            )
        else:
            logger.info(
                "Resuming BaankNet crawl clientRunId=%s",
                plan.client_run_id,
            )
        return
    logger.info("No resumable checkpoint; starting new BaankNet crawl run")
