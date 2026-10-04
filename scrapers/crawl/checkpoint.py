from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Literal, Protocol

from utils.json_types import JsonObject

#Status of the crawl checkpoint.
CheckpointStatus = Literal["active", "completed"]


class CheckpointError(Exception):
    """Raised when a checkpoint cannot be loaded or resumed safely."""

#The current saved position of one crawl.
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
    crawl_run_id: str | None = None  # Server run id, recorded once the API accepts the run start.
    enumeration_complete: bool = False
    ended_at: str | None = None
    discovered_count: int | None = None
    submitted_record_count: int | None = None
    locally_rejected_count: int | None = None
    is_complete: bool | None = None


    #Validate the checkpoint for resume.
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
    
    #Create a new checkpoint for a new run.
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

    #Update the checkpoint after a page is enumerated.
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
    
    #Mark the checkpoint as enumeration complete.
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
            is_complete=(
                is_complete if is_complete is not None else self.is_complete
            ),
            status="active",
            updated_at=_utc_now_iso(),
        )
    
    #Update the checkpoint after a page is accepted.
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
    
    #Update the checkpoint with the server run id.
    def with_crawl_run_id(self, crawl_run_id: str) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            crawl_run_id=crawl_run_id,
            updated_at=_utc_now_iso(),
        )
    
    #Update the checkpoint with the last accepted batch sequence.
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
    
    #Mark the checkpoint as completed, optionally with run-complete totals.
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
    
    #Get the run started at datetime.
    def run_started_at_datetime(self) -> datetime:
        return datetime.fromisoformat(self.run_started_at)
    
    #Converts the CrawlCheckpoint object into a dictionary that can be stored as JSON.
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
            "isComplete": self.is_complete,
        }
    
    #Loads a checkpoint from JSON and creates a CrawlCheckpoint object.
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
            is_complete=is_complete if isinstance(is_complete, bool) else None,
        )

#Defines what a checkpoint storage system must provide.
class CheckpointStore(Protocol):
    def load(self, client_run_id: str) -> CrawlCheckpoint | None: ...

    def save(self, checkpoint: CrawlCheckpoint) -> None: ...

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


def _optional_non_negative_int(value: object, *, field_name: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise CheckpointError(f"Invalid checkpoint {field_name}: {value!r}")
    return value


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()
