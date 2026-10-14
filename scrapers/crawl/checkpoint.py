# Status of the crawl checkpoint.

from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Callable, Literal, Protocol

from scrapers.workqueue.models import PropertyWorkItem
from utils.identifiers import validate_run_id
from utils.json_types import JsonObject

CheckpointStatus = Literal["active", "cancelling", "cancelled", "completed"]
ExpectedIdsState = Literal["unknown", "building", "sealed"]
CHECKPOINT_FORMAT_VERSION = 1
TERMINAL_OUTCOMES = frozenset({"accepted", "skipped", "failed"})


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
    run_started_at: str | None = None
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
    checkpoint_format_version: int = CHECKPOINT_FORMAT_VERSION
    expected_ids_state: ExpectedIdsState = "unknown"
    expected_unique_count: int | None = None
    pending_enqueues: dict[str, JsonObject] = field(default_factory=dict)

    discovery_progress_at: str | None = None
    processing_progress_at: str | None = None
    cancellation_requested_at: str | None = None
    cancellation_reason: str | None = None
    backend_cancellation_confirmed: bool = False

    @property
    def recovery_problem(self) -> str | None:
        if self.expected_ids_state == "unknown":
            return "Expected identities are unknown; authoritative discovery ledger recovery is required"
        return None

    def accounts_for(self, durable_outcomes: dict[str, str]) -> bool:
        if not isinstance(durable_outcomes, dict):
            return False
        if (
            self.expected_ids_state != "sealed"
            or not self.enumeration_complete
            or self.pending_enqueues
            or self.expected_unique_count != len(self.enqueued_ids)
        ):
            return False
        outcomes = dict(self.outcomes)
        for identity, outcome in durable_outcomes.items():
            if identity in outcomes and outcomes[identity] != outcome:
                return False
            outcomes[identity] = outcome
        return set(outcomes) == self.enqueued_ids and all(
            isinstance(value, str) and value in TERMINAL_OUTCOMES
            for value in outcomes.values()
        )

    def __post_init__(self) -> None:
        if self.run_started_at is None:
            object.__setattr__(self, "run_started_at", self.updated_at)
        if self.discovery_progress_at is None:
            object.__setattr__(self, "discovery_progress_at", self.run_started_at)
        if self.processing_progress_at is None:
            object.__setattr__(self, "processing_progress_at", self.run_started_at)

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
        now_iso = _utc_now_iso()
        started_at = run_started_at or now_iso
        return cls(
            client_run_id=client_run_id,
            source_name=source_name,
            crawl_scope=dict(crawl_scope),
            next_page=start_page,
            last_completed_page=None,
            last_accepted_batch_sequence=0,
            contract_version=contract_version,
            status="active",
            updated_at=now_iso,
            run_started_at=started_at,
            expected_ids_state="building",
            discovery_progress_at=started_at,
            processing_progress_at=started_at,
        )

    # Update the checkpoint after a page is enumerated.
    def after_page_enumerated(
        self,
        *,
        completed_page: int,
        discovered_count: int | None = None,
    ) -> CrawlCheckpoint:
        now_iso = _utc_now_iso()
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
            discovery_progress_at=now_iso,
            updated_at=now_iso,
        )

    # Mark the checkpoint as enumeration complete.
    def mark_enumeration_complete(
        self,
        *,
        discovered_count: int | None = None,
        is_complete: bool | None = None,
    ) -> CrawlCheckpoint:
        if self.pending_enqueues:
            raise CheckpointError("Cannot finish enumeration with unresolved enqueue attempts")
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            enumeration_complete=True,
            expected_ids_state=(
                "sealed" if self.expected_ids_state != "unknown" else "unknown"
            ),
            expected_unique_count=(
                len(self.enqueued_ids) if self.expected_ids_state != "unknown" else None
            ),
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
        now_iso = _utc_now_iso()
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            next_page=completed_page + 1,
            last_completed_page=completed_page,
            last_accepted_batch_sequence=last_accepted_batch_sequence,
            status="active",
            discovery_progress_at=now_iso,
            updated_at=now_iso,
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
    # A newly accepted batch is processing progress, so a run that keeps
    # uploading is never treated as idle by the inactivity expiry.
    def with_last_accepted_batch_sequence(
        self,
        last_accepted_batch_sequence: int,
    ) -> CrawlCheckpoint:
        now_iso = _utc_now_iso()
        advanced = last_accepted_batch_sequence > self.last_accepted_batch_sequence
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            last_accepted_batch_sequence=last_accepted_batch_sequence,
            processing_progress_at=(
                _latest_progress_iso(self.processing_progress_at, now_iso)
                if advanced
                else self.processing_progress_at
            ),
            updated_at=now_iso,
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
        has_new = any(k not in outcomes for k in new_outcomes)
        outcomes.update(new_outcomes)
        now_iso = _utc_now_iso()
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            outcomes=outcomes,
            processing_progress_at=now_iso if has_new else self.processing_progress_at,
            updated_at=now_iso,
        )

    def with_enqueued_ids(self, ids: list[str]) -> CrawlCheckpoint:
        if not ids:
            return self
        enqueued_ids = set(self.enqueued_ids)
        enqueued_ids.update(ids)
        if self.expected_ids_state == "sealed" and enqueued_ids != self.enqueued_ids:
            raise CheckpointError("Cannot add identities to a sealed ledger")
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            enqueued_ids=enqueued_ids,
            pending_enqueues={
                key: value for key, value in self.pending_enqueues.items()
                if key not in enqueued_ids
            },
            updated_at=_utc_now_iso(),
        )

    def with_pending_enqueues(self, items: dict[str, JsonObject]) -> CrawlCheckpoint:
        if self.status != "active":
            raise CheckpointError("Cannot enqueue properties for an inactive run")
        if self.expected_ids_state == "sealed":
            raise CheckpointError("Cannot enqueue properties after the ledger is sealed")
        return replace(
            self,
            pending_enqueues={**self.pending_enqueues, **items},
            updated_at=_utc_now_iso(),
        )

    def with_discovery_progress(
        self,
        progress_at: str | None = None,
    ) -> CrawlCheckpoint:
        ts = progress_at or _utc_now_iso()
        latest = _latest_progress_iso(self.discovery_progress_at, ts)
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            discovery_progress_at=latest,
            updated_at=_utc_now_iso(),
        )

    def with_processing_progress(
        self,
        progress_at: str | None = None,
    ) -> CrawlCheckpoint:
        ts = progress_at or _utc_now_iso()
        latest = _latest_progress_iso(self.processing_progress_at, ts)
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            processing_progress_at=latest,
            updated_at=_utc_now_iso(),
        )

    def request_cancellation(
        self,
        *,
        reason: str = "CHECKPOINT_EXPIRED",
        requested_at: str | None = None,
    ) -> CrawlCheckpoint:
        if self.status == "completed":
            raise CheckpointError(
                f"Cannot cancel completed checkpoint for run {self.client_run_id!r}"
            )
        if self.status == "cancelled":
            return self
        req_at = self.cancellation_requested_at or requested_at or _utc_now_iso()
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            status="cancelling",
            cancellation_requested_at=req_at,
            cancellation_reason=self.cancellation_reason or reason,
            updated_at=_utc_now_iso(),
        )

    def mark_cancelled(
        self,
        *,
        reason: str | None = None,
        backend_confirmed: bool = False,
        ended_at: str | None = None,
    ) -> CrawlCheckpoint:
        if self.status == "completed":
            raise CheckpointError(
                f"Cannot mark completed checkpoint for run {self.client_run_id!r} as cancelled"
            )
        now_iso = _utc_now_iso()
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            status="cancelled",
            cancellation_reason=reason or self.cancellation_reason or "CHECKPOINT_EXPIRED",
            backend_cancellation_confirmed=(
                self.backend_cancellation_confirmed or backend_confirmed
            ),
            ended_at=ended_at or self.ended_at or now_iso,
            updated_at=now_iso,
        )

    def confirm_backend_cancellation(self) -> CrawlCheckpoint:
        return replace(
            self,
            crawl_scope=dict(self.crawl_scope),
            backend_cancellation_confirmed=True,
            updated_at=_utc_now_iso(),
        )

    @property
    def is_terminal(self) -> bool:
        return self.status in ("completed", "cancelled")

    @property
    def is_cancelling(self) -> bool:
        return self.status == "cancelling"

    @property
    def is_cancelled(self) -> bool:
        return self.status == "cancelled"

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
        if self.status in ("cancelling", "cancelled"):
            raise CheckpointError(
                f"Cannot mark {self.status} checkpoint for run {self.client_run_id!r} as completed"
            )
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
            "checkpointFormatVersion": self.checkpoint_format_version,
            "expectedIdsState": self.expected_ids_state,
            "expectedUniqueCount": self.expected_unique_count,
            "pendingEnqueues": self.pending_enqueues,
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
            "discoveryProgressAt": self.discovery_progress_at,
            "processingProgressAt": self.processing_progress_at,
            "cancellationRequestedAt": self.cancellation_requested_at,
            "cancellationReason": self.cancellation_reason,
            "backendCancellationConfirmed": self.backend_cancellation_confirmed,
        }

    # Loads a checkpoint from JSON and creates a CrawlCheckpoint object.
    @classmethod
    def from_wire(cls, payload: JsonObject) -> CrawlCheckpoint:
        if not isinstance(payload, dict):
            raise CheckpointError("Checkpoint must be an object")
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

        try:
            validate_run_id(payload["clientRunId"])
        except ValueError as exc:
            raise CheckpointError(str(exc)) from exc
        status = payload["status"]
        if status not in ("active", "cancelling", "cancelled", "completed"):
            raise CheckpointError(f"Invalid checkpoint status: {status!r}")

        next_page = payload["nextPage"]
        last_sequence = payload["lastAcceptedBatchSequence"]
        if type(next_page) is not int or next_page <= 0:
            raise CheckpointError(f"Invalid checkpoint nextPage: {next_page!r}")
        if type(last_sequence) is not int or last_sequence < 0:
            raise CheckpointError(
                f"Invalid checkpoint lastAcceptedBatchSequence: {last_sequence!r}"
            )

        last_completed = payload.get("lastCompletedPage")
        if last_completed is not None and (
            type(last_completed) is not int or last_completed <= 0
        ):
            raise CheckpointError(
                f"Invalid checkpoint lastCompletedPage: {last_completed!r}"
            )
        if last_completed is not None and last_completed >= next_page:
            raise CheckpointError("Checkpoint lastCompletedPage must precede nextPage")

        crawl_scope = payload["crawlScope"]
        if not isinstance(crawl_scope, dict):
            raise CheckpointError("Checkpoint crawlScope must be an object")

        for key in ("clientRunId", "sourceName", "contractVersion", "updatedAt"):
            _non_empty_string(payload[key], field_name=key)
        for key in (
            "crawlRunId", "runStartedAt", "endedAt", "discoveryProgressAt",
            "processingProgressAt", "cancellationRequestedAt", "cancellationReason",
        ):
            if payload.get(key) is not None:
                _non_empty_string(payload[key], field_name=key)
        backend_confirmed = payload.get("backendCancellationConfirmed", False)
        if not isinstance(backend_confirmed, bool):
            raise CheckpointError("Checkpoint backendCancellationConfirmed must be a boolean")
        crawl_run_id = payload.get("crawlRunId")
        updated_at = payload["updatedAt"]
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
        if dead_lettered_count is None:
            raise CheckpointError("Checkpoint deadLetteredCount cannot be null")
        is_complete = payload.get("isComplete")
        if is_complete is not None and not isinstance(is_complete, bool):
            raise CheckpointError(f"Invalid checkpoint isComplete: {is_complete!r}")

        version = payload.get("checkpointFormatVersion", 0)
        if type(version) is not int or version not in (0, CHECKPOINT_FORMAT_VERSION):
            raise CheckpointError(f"Unsupported checkpoint format version: {version!r}")
        state = payload.get("expectedIdsState", "unknown")
        if state not in ("unknown", "building", "sealed"):
            raise CheckpointError(f"Invalid checkpoint expectedIdsState: {state!r}")
        if version == 0 and state != "unknown":
            raise CheckpointError("Legacy checkpoint cannot claim an authoritative ledger")
        ids = payload.get("enqueuedIds", [])
        if not isinstance(ids, list):
            raise CheckpointError("Checkpoint enqueuedIds must be an array")
        for identity in ids:
            _non_empty_string(identity, field_name="enqueuedIds identity")
        if len(set(ids)) != len(ids):
            raise CheckpointError("Checkpoint enqueuedIds contains duplicate identities")
        if state != "unknown" and "enqueuedIds" not in payload:
            raise CheckpointError("Authoritative checkpoint requires enqueuedIds")
        count = _optional_non_negative_int(
            payload.get("expectedUniqueCount"), field_name="expectedUniqueCount"
        )
        if state == "sealed":
            if count != len(ids) or not enumeration_complete:
                raise CheckpointError("Sealed ledger count or enumeration state is inconsistent")
        elif count is not None:
            raise CheckpointError("Unsealed ledger cannot have expectedUniqueCount")
        if state == "building" and enumeration_complete:
            raise CheckpointError("Completed enumeration cannot have a building ledger")
        outcomes = payload.get("outcomes", {})
        if not isinstance(outcomes, dict):
            raise CheckpointError("Checkpoint outcomes must be an object")
        for identity, outcome in outcomes.items():
            _non_empty_string(identity, field_name="outcomes identity")
            if not isinstance(outcome, str) or outcome not in TERMINAL_OUTCOMES:
                raise CheckpointError(f"Invalid checkpoint outcome: {outcome!r}")
        pending = payload.get("pendingEnqueues", {})
        if not isinstance(pending, dict):
            raise CheckpointError("Checkpoint pendingEnqueues must be an object")
        # Validate replay payloads before lifecycle code can consume them.

        for identity, wire in pending.items():
            _non_empty_string(identity, field_name="pendingEnqueues identity")
            if not isinstance(wire, dict):
                raise CheckpointError("Pending enqueue must be an object")
            if (type(wire.get("schemaVersion")) is not int
                    or type(wire.get("discoveredOnPage")) is not int):
                raise CheckpointError("Pending enqueue version and page must be integers")
            try:
                item = PropertyWorkItem.from_wire(wire)
            except (ValueError, TypeError) as exc:
                raise CheckpointError(f"Invalid pending enqueue: {exc}") from exc
            if (item.is_enumeration_complete() or item.property_detail_id != identity
                    or item.client_run_id != payload["clientRunId"] or identity in ids):
                raise CheckpointError("Pending enqueue identity is inconsistent")
        if pending and (state == "sealed" or enumeration_complete):
            raise CheckpointError("Finished enumeration has unresolved enqueue attempts")

        return cls(
            client_run_id=payload["clientRunId"],
            source_name=payload["sourceName"],
            crawl_scope=dict(crawl_scope),
            next_page=next_page,
            last_completed_page=last_completed,
            last_accepted_batch_sequence=last_sequence,
            contract_version=payload["contractVersion"],
            status=status,
            updated_at=updated_at,
            # Older checkpoints without runStartedAt reuse updatedAt.
            run_started_at=run_started_at if run_started_at is not None else updated_at,
            crawl_run_id=crawl_run_id,
            enumeration_complete=enumeration_complete,
            ended_at=ended_at,
            discovered_count=discovered_count,
            submitted_record_count=submitted_record_count,
            locally_rejected_count=locally_rejected_count,
            dead_lettered_count=dead_lettered_count,
            is_complete=is_complete,
            outcomes=dict(outcomes),
            enqueued_ids=set(ids),
            checkpoint_format_version=CHECKPOINT_FORMAT_VERSION,
            expected_ids_state=state,
            expected_unique_count=count,
            pending_enqueues=dict(pending),
            discovery_progress_at=payload.get("discoveryProgressAt") or run_started_at or updated_at,
            processing_progress_at=payload.get("processingProgressAt") or run_started_at or updated_at,
            cancellation_requested_at=payload.get("cancellationRequestedAt"),
            cancellation_reason=payload.get("cancellationReason"),
            backend_cancellation_confirmed=backend_confirmed,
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

    def request_cancellation_if_expired(
        self,
        client_run_id: str,
        *,
        max_idle_hours: int,
        now: datetime | None = None,
        reason: str = "CHECKPOINT_EXPIRED",
    ) -> tuple[CrawlCheckpoint | None, bool]: ...

    def mark_cancelled(
        self,
        client_run_id: str,
        *,
        reason: str | None = None,
        backend_confirmed: bool = False,
        ended_at: str | None = None,
    ) -> CrawlCheckpoint | None: ...


def _parse_iso_utc(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except (ValueError, TypeError):
        return None


def _latest_progress_iso(left: str | None, right: str | None) -> str | None:
    if not left:
        return right
    if not right:
        return left
    left_dt = _parse_iso_utc(left)
    right_dt = _parse_iso_utc(right)
    if left_dt is None:
        return right
    if right_dt is None:
        return left
    return left if left_dt >= right_dt else right


def checkpoint_last_progress_at(checkpoint: CrawlCheckpoint) -> datetime:
    disc_dt = _parse_iso_utc(checkpoint.discovery_progress_at)
    proc_dt = _parse_iso_utc(checkpoint.processing_progress_at)
    candidates = [dt for dt in (disc_dt, proc_dt) if dt is not None]
    if candidates:
        return max(candidates)
    start_dt = _parse_iso_utc(checkpoint.run_started_at)
    if start_dt is not None:
        return start_dt
    upd_dt = _parse_iso_utc(checkpoint.updated_at)
    if upd_dt is not None:
        return upd_dt
    return datetime.now(timezone.utc)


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
    dead_lettered_count = max(
        previous.dead_lettered_count,
        proposed.dead_lettered_count,
    )
    outcomes = {**previous.outcomes, **proposed.outcomes}
    enqueued_ids = previous.enqueued_ids | proposed.enqueued_ids

    sealed = next(
        (item for item in (previous, proposed) if item.expected_ids_state == "sealed"),
        None,
    )
    for ledger in (previous, proposed):
        if ledger.expected_ids_state == "sealed" and (
            ledger.enqueued_ids != enqueued_ids
            or ledger.expected_unique_count != len(enqueued_ids)
        ):
            raise CheckpointError("Checkpoint transition changes a sealed identity ledger")
    state = "sealed" if sealed is not None else previous.expected_ids_state
    if previous.expected_ids_state == "unknown" and proposed.expected_ids_state != "unknown":
        raise CheckpointError("Cannot recover unknown identities from a checkpoint transition")
    pending = {
        key: value for key, value in {**previous.pending_enqueues, **proposed.pending_enqueues}.items()
        if key not in enqueued_ids
    }
    if pending and (previous.enumeration_complete or proposed.enumeration_complete):
        raise CheckpointError("Cannot finish enumeration with unresolved enqueue attempts")

    # Merged progress timestamps (monotonic based on parsed UTC datetime).
    discovery_progress_at = _latest_progress_iso(
        previous.discovery_progress_at,
        proposed.discovery_progress_at,
    )
    processing_progress_at = _latest_progress_iso(
        previous.processing_progress_at,
        proposed.processing_progress_at,
    )

    cancellation_requested_at = (
        previous.cancellation_requested_at or proposed.cancellation_requested_at
    )
    cancellation_reason = (
        previous.cancellation_reason or proposed.cancellation_reason
    )
    backend_cancellation_confirmed = (
        previous.backend_cancellation_confirmed
        or proposed.backend_cancellation_confirmed
    )

    # Completed runs keep their terminal status.
    if previous.status == "completed":
        if (
            last_accepted == previous.last_accepted_batch_sequence
            and dead_lettered_count == previous.dead_lettered_count
            and len(outcomes) == len(previous.outcomes)
            and len(enqueued_ids) == len(previous.enqueued_ids)
            and discovery_progress_at == previous.discovery_progress_at
            and processing_progress_at == previous.processing_progress_at
        ):
            return previous
        return replace(
            previous,
            crawl_scope=dict(previous.crawl_scope),
            last_accepted_batch_sequence=last_accepted,
            dead_lettered_count=dead_lettered_count,
            outcomes=outcomes,
            enqueued_ids=enqueued_ids,
            expected_ids_state=state,
            expected_unique_count=sealed.expected_unique_count if sealed is not None else None,
            pending_enqueues=pending,
            discovery_progress_at=discovery_progress_at,
            processing_progress_at=processing_progress_at,
            updated_at=_utc_now_iso(),
        )

    # Cancellation cannot be overwritten by stale completion.
    if previous.status == "cancelled":
        return replace(
            previous,
            crawl_scope=dict(previous.crawl_scope),
            last_accepted_batch_sequence=last_accepted,
            dead_lettered_count=dead_lettered_count,
            outcomes=outcomes,
            enqueued_ids=enqueued_ids,
            expected_ids_state=state,
            expected_unique_count=sealed.expected_unique_count if sealed is not None else None,
            pending_enqueues=pending,
            discovery_progress_at=discovery_progress_at,
            processing_progress_at=processing_progress_at,
            backend_cancellation_confirmed=backend_cancellation_confirmed,
            cancellation_requested_at=cancellation_requested_at,
            cancellation_reason=cancellation_reason,
            updated_at=_utc_now_iso(),
        )

    # Cancelling runs can advance only to cancelled.
    if previous.status == "cancelling":
        if proposed.status == "cancelled":
            status: CheckpointStatus = "cancelled"
        else:
            status = "cancelling"
    elif proposed.status in ("completed", "cancelled", "cancelling"):
        status = proposed.status
    else:
        status = "active"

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

    if status in ("completed", "cancelled"):
        ended_at = proposed.ended_at or previous.ended_at or _utc_now_iso()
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
        ended_at = None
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
        outcomes=outcomes,
        enqueued_ids=enqueued_ids,
        expected_ids_state=state,
        expected_unique_count=sealed.expected_unique_count if sealed is not None else None,
        pending_enqueues=pending,
        discovery_progress_at=discovery_progress_at,
        processing_progress_at=processing_progress_at,
        cancellation_requested_at=cancellation_requested_at,
        cancellation_reason=cancellation_reason,
        backend_cancellation_confirmed=backend_cancellation_confirmed,
    )


def _non_empty_string(value: object, *, field_name: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise CheckpointError(f"Invalid checkpoint {field_name}: {value!r}")


def _optional_non_negative_int(value: object, *, field_name: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise CheckpointError(f"Invalid checkpoint {field_name}: {value!r}")
    return value


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()
