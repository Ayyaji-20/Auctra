from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Callable, Literal, Protocol

from utils.json_types import JsonObject

# Status of the crawl checkpoint.
CheckpointStatus = Literal["active", "completed"]


class CheckpointError(Exception):
    """Raised when a checkpoint cannot be loaded or resumed safely."""


# The current saved position of one crawl.
@dataclass(frozen=True)
class CrawlCheckpoint:
    client_run_id: str
    source_name: str
    crawl_scope: JsonObject
    next_page: int
    last_completed_page: int | None
    last_accepted_batch_sequence: int
    contract_version: str
    status: CheckpointStatus
    updated_at: str
    run_started_at: str = field(default_factory=lambda: _utc_now_iso())
    crawl_run_id: str | None = (
        None  # Server run id, recorded once the API accepts the run start.
    )
    enumeration_complete: bool = False
    ended_at: str | None = None
    discovered_count: int | None = None
    submitted_record_count: int | None = None
    locally_rejected_count: int | None = None
    dead_lettered_count: int = 0
    is_complete: bool | None = None
    outcomes: dict[str, str] = field(default_factory=dict)
    enqueued_ids: set[str] = field(default_factory=set)

    # Validate the checkpoint for resume.
    def validate_for_resume(
        self,
        *,
        expected_source_name: str,
        expected_scope: JsonObject,
        expected_contract_version: str,
    ) -> None:
        if self.status != "active":
            raise CheckpointError(
                f"Checkpoint for run {self.client_run_id!r} is not resumable "
                f"(status={self.status!r})"
            )
        if self.source_name != expected_source_name:
            raise CheckpointError(
                f"Checkpoint source {self.source_name!r} does not match "
                f"expected {expected_source_name!r}"
            )
        if self.contract_version != expected_contract_version:
            raise CheckpointError(
                f"Checkpoint contract version {self.contract_version!r} is incompatible "
                f"with current {expected_contract_version!r}"
            )
        if self.crawl_scope != expected_scope:
            raise CheckpointError(
                "Checkpoint crawl scope does not match current configuration"
            )
        if self.next_page <= 0:
            raise CheckpointError(
                f"Checkpoint next_page must be positive, got {self.next_page}"
            )

    # Create a new checkpoint for a new run.
    @classmethod
    def new_run(
        cls,
        *,
        client_run_id: str,
        source_name: str,
        crawl_scope: JsonObject,
        start_page: int,
        contract_version: str,
        run_started_at: str | None = None,
    ) -> CrawlCheckpoint:
        return cls(
            client_run_id=client_run_id,
            source_name=source_name,
            crawl_scope=dict(crawl_scope),
            next_page=start_page,
            last_completed_page=None,
            last_accepted_batch_sequence=0,
            contract_version=contract_version,
            status="active",
            updated_at=_utc_now_iso(),
            run_started_at=run_started_at or _utc_now_iso(),
        )

    # Update the checkpoint after a page is enumerated.
    def after_page_enumerated(
        self,
        *,
        completed_page: int,
        discovered_count: int | None = None,
    ) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            next_page=completed_page + 1,
            last_completed_page=completed_page,
            status="active",
            enumeration_complete=False,
            discovered_count=(
                discovered_count
                if discovered_count is not None
                else self.discovered_count
            ),
            updated_at=_utc_now_iso(),
        )

    # Mark the checkpoint as enumeration complete.
    def mark_enumeration_complete(
        self,
        *,
        discovered_count: int | None = None,
        is_complete: bool | None = None,
    ) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            enumeration_complete=True,
            discovered_count=(
                discovered_count
                if discovered_count is not None
                else self.discovered_count
            ),
            is_complete=(is_complete if is_complete is not None else self.is_complete),
            status="active",
            updated_at=_utc_now_iso(),
        )

    # Update the checkpoint after a page is accepted.
    def after_page_accepted(
        self,
        *,
        completed_page: int,
        last_accepted_batch_sequence: int,
    ) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            next_page=completed_page + 1,
            last_completed_page=completed_page,
            last_accepted_batch_sequence=last_accepted_batch_sequence,
            status="active",
            updated_at=_utc_now_iso(),
        )

    # Update the checkpoint with the server run id.
    def with_crawl_run_id(self, crawl_run_id: str) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            crawl_run_id=crawl_run_id,
            updated_at=_utc_now_iso(),
        )

    # Update the checkpoint with the last accepted batch sequence.
    def with_last_accepted_batch_sequence(
        self,
        last_accepted_batch_sequence: int,
    ) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            last_accepted_batch_sequence=last_accepted_batch_sequence,
            updated_at=_utc_now_iso(),
        )

    def with_dead_lettered_count(self, dead_lettered_count: int) -> CrawlCheckpoint:
        if dead_lettered_count < 0:
            raise CheckpointError(
                f"dead_lettered_count must be >= 0, got {dead_lettered_count}"
            )
        if dead_lettered_count <= self.dead_lettered_count:
            return self
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            dead_lettered_count=dead_lettered_count,
            updated_at=_utc_now_iso(),
        )

    def with_outcomes(self, new_outcomes: dict[str, str]) -> CrawlCheckpoint:
        if not new_outcomes:
            return self
        outcomes = dict(self.outcomes)
        outcomes.update(new_outcomes)
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            outcomes=outcomes,
            updated_at=_utc_now_iso(),
        )

    def with_enqueued_ids(self, ids: list[str]) -> CrawlCheckpoint:
        if not ids:
            return self
        enqueued_ids = set(self.enqueued_ids)
        enqueued_ids.update(ids)
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            enqueued_ids=enqueued_ids,
            updated_at=_utc_now_iso(),
        )

    def mark_completed(
        self,
        *,
        ended_at: str | None = None,
        discovered_count: int | None = None,
        submitted_record_count: int | None = None,
        locally_rejected_count: int | None = None,
        is_complete: bool | None = None,
        last_accepted_batch_sequence: int | None = None,
    ) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            status="completed",
            updated_at=_utc_now_iso(),
            ended_at=ended_at if ended_at is not None else self.ended_at,
            discovered_count=(
                discovered_count
                if discovered_count is not None
                else self.discovered_count
            ),
            submitted_record_count=(
                submitted_record_count
                if submitted_record_count is not None
                else self.submitted_record_count
            ),
            locally_rejected_count=(
                locally_rejected_count
                if locally_rejected_count is not None
                else self.locally_rejected_count
            ),
            is_complete=is_complete if is_complete is not None else self.is_complete,
            last_accepted_batch_sequence=(
                last_accepted_batch_sequence
                if last_accepted_batch_sequence is not None
                else self.last_accepted_batch_sequence
            ),
        )

    # Get the run started at datetime.
    def run_started_at_datetime(self) -> datetime:
        return datetime.fromisoformat(self.run_started_at)

    # Converts the CrawlCheckpoint object into a dictionary that can be stored as JSON.
    def to_wire(self) -> JsonObject:
        return {
            "clientRunId": self.client_run_id,
            "sourceName": self.source_name,
            "crawlScope": self.crawl_scope,
            "nextPage": self.next_page,
            "lastCompletedPage": self.last_completed_page,
            "lastAcceptedBatchSequence": self.last_accepted_batch_sequence,
            "contractVersion": self.contract_version,
            "status": self.status,
            "updatedAt": self.updated_at,
            "runStartedAt": self.run_started_at,
            "crawlRunId": self.crawl_run_id,
            "enumerationComplete": self.enumeration_complete,
            "endedAt": self.ended_at,
            "discoveredCount": self.discovered_count,
            "submittedRecordCount": self.submitted_record_count,
            "locallyRejectedCount": self.locally_rejected_count,
            "deadLetteredCount": self.dead_lettered_count,
            "isComplete": self.is_complete,
            "outcomes": self.outcomes,
            "enqueuedIds": sorted(list(self.enqueued_ids)),
        }

    # Loads a checkpoint from JSON and creates a CrawlCheckpoint object.
    @classmethod
    def from_wire(cls, payload: JsonObject) -> CrawlCheckpoint:
        required = (
            "clientRunId",
            "sourceName",
            "crawlScope",
            "nextPage",
            "lastAcceptedBatchSequence",
            "contractVersion",
            "status",
            "updatedAt",
        )
        missing = [key for key in required if key not in payload]
        if missing:
            raise CheckpointError(
                f"Checkpoint file is missing required fields: {', '.join(missing)}"
            )

        status = payload["status"]
        if status not in ("active", "completed"):
            raise CheckpointError(f"Invalid checkpoint status: {status!r}")

        next_page = payload["nextPage"]
        last_sequence = payload["lastAcceptedBatchSequence"]
        if not isinstance(next_page, int) or next_page <= 0:
            raise CheckpointError(f"Invalid checkpoint nextPage: {next_page!r}")
        if not isinstance(last_sequence, int) or last_sequence < 0:
            raise CheckpointError(
                f"Invalid checkpoint lastAcceptedBatchSequence: {last_sequence!r}"
            )

        last_completed = payload.get("lastCompletedPage")
        if last_completed is not None and (
            not isinstance(last_completed, int) or last_completed <= 0
        ):
            raise CheckpointError(
                f"Invalid checkpoint lastCompletedPage: {last_completed!r}"
            )

        crawl_scope = payload["crawlScope"]
        if not isinstance(crawl_scope, dict):
            raise CheckpointError("Checkpoint crawlScope must be an object")

        crawl_run_id = payload.get("crawlRunId")
        updated_at = str(payload["updatedAt"])
        run_started_at = payload.get("runStartedAt")
        enumeration_complete = payload.get("enumerationComplete", False)
        if not isinstance(enumeration_complete, bool):
            raise CheckpointError(
                f"Invalid checkpoint enumerationComplete: {enumeration_complete!r}"
            )

        ended_at = payload.get("endedAt")
        discovered_count = _optional_non_negative_int(
            payload.get("discoveredCount"),
            field_name="discoveredCount",
        )
        submitted_record_count = _optional_non_negative_int(
            payload.get("submittedRecordCount"),
            field_name="submittedRecordCount",
        )
        locally_rejected_count = _optional_non_negative_int(
            payload.get("locallyRejectedCount"),
            field_name="locallyRejectedCount",
        )
        dead_lettered_raw = payload.get("deadLetteredCount", 0)
        dead_lettered_count = _optional_non_negative_int(
            dead_lettered_raw,
            field_name="deadLetteredCount",
        )
        is_complete = payload.get("isComplete")
        if is_complete is not None and not isinstance(is_complete, bool):
            raise CheckpointError(f"Invalid checkpoint isComplete: {is_complete!r}")

        return cls(
            client_run_id=str(payload["clientRunId"]),
            source_name=str(payload["sourceName"]),
            crawl_scope=dict(crawl_scope),
            next_page=next_page,
            last_completed_page=last_completed,
            last_accepted_batch_sequence=last_sequence,
            contract_version=str(payload["contractVersion"]),
            status=status,
            updated_at=updated_at,
            # Older checkpoints without runStartedAt reuse updatedAt.
            run_started_at=str(run_started_at) if run_started_at else updated_at,
            crawl_run_id=str(crawl_run_id) if crawl_run_id else None,
            enumeration_complete=enumeration_complete,
            ended_at=str(ended_at) if ended_at else None,
            discovered_count=discovered_count,
            submitted_record_count=submitted_record_count,
            locally_rejected_count=locally_rejected_count,
            dead_lettered_count=dead_lettered_count or 0,
            is_complete=is_complete if isinstance(is_complete, bool) else None,
            outcomes=payload.get("outcomes", {}),
            enqueued_ids=set(payload.get("enqueuedIds", [])),
        )


# Defines what a checkpoint storage system must provide.
class CheckpointStore(Protocol):
    def load(self, client_run_id: str) -> CrawlCheckpoint | None: ...

    def create(self, checkpoint: CrawlCheckpoint) -> CrawlCheckpoint: ...

    def update(
        self,
        client_run_id: str,
        mutation: Callable[[CrawlCheckpoint], CrawlCheckpoint],
    ) -> CrawlCheckpoint | None: ...

    def finalize(
        self,
        client_run_id: str,
        *,
        ended_at: str | None = None,
        discovered_count: int | None = None,
        submitted_record_count: int | None = None,
        locally_rejected_count: int | None = None,
        is_complete: bool | None = None,
        last_accepted_batch_sequence: int | None = None,
    ) -> CrawlCheckpoint | None: ...


def _max_optional_int(left: int | None, right: int | None) -> int | None:
    if left is None:
        return right
    if right is None:
        return left
    return max(left, right)


def _or_optional_bool(left: bool | None, right: bool | None) -> bool | None:
    if left is True or right is True:
        return True
    if left is False or right is False:
        return False
    return None


# Merge a proposed checkpoint onto disk state without rewinding progress.
def reconcile_checkpoint_transition(
    previous: CrawlCheckpoint,
    proposed: CrawlCheckpoint,
) -> CrawlCheckpoint:
    if previous.client_run_id != proposed.client_run_id:
        raise CheckpointError(
            "Checkpoint client_run_id is immutable "
            f"(existing={previous.client_run_id!r}, proposed={proposed.client_run_id!r})"
        )
    if previous.source_name != proposed.source_name:
        raise CheckpointError(
            "Checkpoint source_name is immutable "
            f"(existing={previous.source_name!r}, proposed={proposed.source_name!r})"
        )
    if previous.contract_version != proposed.contract_version:
        raise CheckpointError(
            "Checkpoint contract_version is immutable "
            f"(existing={previous.contract_version!r}, "
            f"proposed={proposed.contract_version!r})"
        )
    if previous.crawl_scope != proposed.crawl_scope:
        raise CheckpointError(
            "Checkpoint crawl scope does not match current configuration"
        )
    if previous.run_started_at != proposed.run_started_at:
        raise CheckpointError(
            "Checkpoint run_started_at is immutable "
            f"(existing={previous.run_started_at!r}, proposed={proposed.run_started_at!r})"
        )
    if (
        previous.crawl_run_id
        and proposed.crawl_run_id
        and previous.crawl_run_id != proposed.crawl_run_id
    ):
        raise CheckpointError(
            "Conflicting checkpoint crawl_run_id "
            f"(existing={previous.crawl_run_id!r}, proposed={proposed.crawl_run_id!r})"
        )

    last_accepted = max(
        previous.last_accepted_batch_sequence,
        proposed.last_accepted_batch_sequence,
    )

    # Completed runs stay completed.
    if previous.status == "completed":
        dead_lettered_count = max(
            previous.dead_lettered_count,
            proposed.dead_lettered_count,
        )
        if (
            last_accepted == previous.last_accepted_batch_sequence
            and dead_lettered_count == previous.dead_lettered_count
        ):
            return previous
        return replace(
            previous,
            crawl_scope=dict(previous.crawl_scope),
            last_accepted_batch_sequence=last_accepted,
            dead_lettered_count=dead_lettered_count,
            updated_at=_utc_now_iso(),
        )

    status: CheckpointStatus = (
        "completed" if proposed.status == "completed" else "active"
    )
    enumeration_complete = (
        previous.enumeration_complete or proposed.enumeration_complete
    )
    next_page = max(previous.next_page, proposed.next_page)
    last_completed_page = _max_optional_int(
        previous.last_completed_page,
        proposed.last_completed_page,
    )
    discovered_count = _max_optional_int(
        previous.discovered_count,
        proposed.discovered_count,
    )
    is_complete = _or_optional_bool(previous.is_complete, proposed.is_complete)
    crawl_run_id = previous.crawl_run_id or proposed.crawl_run_id

    dead_lettered_count = max(
        previous.dead_lettered_count,
        proposed.dead_lettered_count,
    )

    if status == "completed":
        ended_at = proposed.ended_at or previous.ended_at
        submitted_record_count = (
            proposed.submitted_record_count
            if proposed.submitted_record_count is not None
            else previous.submitted_record_count
        )
        locally_rejected_count = (
            proposed.locally_rejected_count
            if proposed.locally_rejected_count is not None
            else previous.locally_rejected_count
        )
        if proposed.discovered_count is not None:
            discovered_count = proposed.discovered_count
        if proposed.is_complete is not None:
            is_complete = proposed.is_complete
    else:
        ended_at = previous.ended_at
        submitted_record_count = previous.submitted_record_count
        locally_rejected_count = previous.locally_rejected_count

    return replace(
        previous,
        crawl_scope=dict(previous.crawl_scope),
        next_page=next_page,
        last_completed_page=last_completed_page,
        last_accepted_batch_sequence=last_accepted,
        status=status,
        updated_at=_utc_now_iso(),
        crawl_run_id=crawl_run_id,
        enumeration_complete=enumeration_complete,
        ended_at=ended_at,
        discovered_count=discovered_count,
        submitted_record_count=submitted_record_count,
        locally_rejected_count=locally_rejected_count,
        dead_lettered_count=dead_lettered_count,
        is_complete=is_complete,
        outcomes={**previous.outcomes, **proposed.outcomes},
        enqueued_ids=previous.enqueued_ids | proposed.enqueued_ids,
    )


def _optional_non_negative_int(value: object, *, field_name: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise CheckpointError(f"Invalid checkpoint {field_name}: {value!r}")
    return value


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()
