from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum

from scrapers.sources.baank_net.work_queue.errors import WorkQueueError


class OwnershipUncertainError(WorkQueueError):
    """The worker cannot safely act on its source receipts."""


class WorkerControl:
    """Sticky worker-wide pause set when receipt ownership can't be guaranteed."""

    def __init__(self) -> None:
        self._uncertain = threading.Event()

    @property
    def ownership_uncertain(self) -> bool:
        return self._uncertain.is_set()

    def signal_ownership_uncertain(self) -> None:
        self._uncertain.set()

    def check(self) -> None:
        if self.ownership_uncertain:
            raise OwnershipUncertainError("Receipt ownership is uncertain and requires recovery")


class LeaseResolution(str, Enum):
    COMPLETE = "complete"
    RETRY = "retry"
    DEAD_LETTER = "dead_letter"
    ABANDON = "abandon"


class ReceiptStage(str, Enum):
    REGISTERED = "registered"
    PROCESSING = "processing"
    PENDING_BATCH = "pending_batch"
    ACCEPTED_AWAITING_ACK = "accepted_awaiting_ack"
    RESOLVED = "resolved"


@dataclass
class ReceiptOwnershipRecord:
    receipt_handle: str
    stage: ReceiptStage = ReceiptStage.REGISTERED
    lease: MessageLease | None = None
    released: bool = False
    ownership_uncertain: bool = False


class ReceiptOwnershipTracker:
    """Explicitly tracks receipt lifecycle stages from initial registration to resolution."""

    def __init__(self, *, uncertainty_requested: Callable[[], bool] | None = None) -> None:
        self._uncertainty_requested = uncertainty_requested
        self._lock = threading.Lock()
        self._records: dict[str, ReceiptOwnershipRecord] = {}

    def forget_resolved(self) -> int:
        with self._lock:
            terminal = [key for key, record in self._records.items()
                        if not record.ownership_uncertain and (
                            record.released or record.stage == ReceiptStage.RESOLVED
                            or (record.lease is not None and record.lease.is_resolved))]
            for key in terminal:
                del self._records[key]
            return len(terminal)

    @property
    def tracked_count(self) -> int:
        with self._lock:
            return len(self._records)

    def register(self, receipt_handle: str) -> ReceiptOwnershipRecord:
        with self._lock:
            record = self._records.get(receipt_handle)
            if record is None:
                record = ReceiptOwnershipRecord(receipt_handle=receipt_handle)
                self._records[receipt_handle] = record
            return record

    def set_stage(
        self,
        receipt_handle: str,
        stage: ReceiptStage,
        lease: MessageLease | None = None,
    ) -> None:
        with self._lock:
            record = self._records.get(receipt_handle)
            if record is None:
                record = ReceiptOwnershipRecord(receipt_handle=receipt_handle)
                self._records[receipt_handle] = record
            record.stage = stage
            if lease is not None:
                record.lease = lease

    def mark_all_uncertain(self) -> None:
        # Called by the worker thread, preserving each receipt's lifecycle stage.
        with self._lock:
            for record in self._records.values():
                if record.stage != ReceiptStage.RESOLVED and not record.released:
                    record.ownership_uncertain = True

    def is_uncertain(self, receipt_handle: str) -> bool:
        with self._lock:
            record = self._records.get(receipt_handle)
            if record is not None:
                if record.stage == ReceiptStage.RESOLVED or record.released:
                    return False
                if record.ownership_uncertain:
                    return True
        return self._uncertainty_requested is not None and self._uncertainty_requested()

    def mark_released(self, receipt_handle: str) -> None:
        with self._lock:
            record = self._records.get(receipt_handle)
            if record is None:
                record = ReceiptOwnershipRecord(receipt_handle=receipt_handle)
                self._records[receipt_handle] = record
            record.released = True

    def get_stage(self, receipt_handle: str) -> ReceiptStage:
        with self._lock:
            record = self._records.get(receipt_handle)
            if record is None:
                return ReceiptStage.REGISTERED
            if record.lease is not None and record.lease.is_resolved:
                return ReceiptStage.RESOLVED
            return record.stage

    def is_released(self, receipt_handle: str) -> bool:
        with self._lock:
            record = self._records.get(receipt_handle)
            return record.released if record is not None else False

    def is_owned(self, receipt_handle: str) -> bool:
        stage = self.get_stage(receipt_handle)
        return stage in (
            ReceiptStage.PROCESSING,
            ReceiptStage.PENDING_BATCH,
            ReceiptStage.ACCEPTED_AWAITING_ACK,
        )

    def is_resolved(self, receipt_handle: str) -> bool:
        stage = self.get_stage(receipt_handle)
        return stage == ReceiptStage.RESOLVED

    def is_pending_or_uncertain(self, receipt_handle: str) -> bool:
        stage = self.get_stage(receipt_handle)
        return self.is_uncertain(receipt_handle) or stage in (
            ReceiptStage.PENDING_BATCH,
            ReceiptStage.ACCEPTED_AWAITING_ACK,
        )

    def is_unadmitted(self, receipt_handle: str) -> bool:
        with self._lock:
            record = self._records.get(receipt_handle)
            if record is None:
                return True
            return record.stage == ReceiptStage.REGISTERED and not record.released

    def is_accounted_for(self, receipt_handle: str) -> bool:
        """A receipt is accounted for if it is explicitly owned, resolved, or released."""
        return (
            self.is_uncertain(receipt_handle)
            or self.is_owned(receipt_handle)
            or self.is_resolved(receipt_handle)
            or self.is_released(receipt_handle)
        )


class MessageLease:
    def __init__(
        self,
        receipt_handle: str,
        *,
        on_resolve: Callable[[str, LeaseResolution], None],
        stage: ReceiptStage = ReceiptStage.PROCESSING,
        tracker: ReceiptOwnershipTracker | None = None,
    ) -> None:
        self.receipt_handle = receipt_handle
        self._on_resolve = on_resolve
        self._resolution: LeaseResolution | None = None
        self._resolving: bool = False
        self._lock = threading.Lock()
        self._stage = stage
        self._tracker = tracker
        if tracker is not None:
            tracker.set_stage(receipt_handle, stage, lease=self)

    @property
    def stage(self) -> ReceiptStage:
        if self._resolution is not None:
            return ReceiptStage.RESOLVED
        return self._stage

    def set_stage(self, stage: ReceiptStage) -> None:
        self._stage = stage
        if self._tracker is not None:
            self._tracker.set_stage(self.receipt_handle, stage, lease=self)

    @property
    def is_resolved(self) -> bool:
        return self._resolution is not None

    @property
    def resolution(self) -> LeaseResolution | None:
        return self._resolution

    def resolve(self, resolution: LeaseResolution) -> None:
        """Resolve the lease: attempt callback first, mark resolved only on success."""
        with self._lock:
            if self._resolution is not None:
                if self._resolution != resolution:
                    raise WorkQueueError(
                        f"lease for {self.receipt_handle!r} already resolved as {self._resolution}"
                    )
                return
            if self._resolving:
                raise WorkQueueError(
                    f"lease for {self.receipt_handle!r} is currently resolving"
                )
            self._resolving = True

        if self._tracker is not None and self._tracker.is_uncertain(self.receipt_handle):
            with self._lock:
                self._resolving = False
            raise OwnershipUncertainError(f"Ownership uncertain for receipt {self.receipt_handle!r}")

        # Attempt resolution callback
        try:
            self._on_resolve(self.receipt_handle, resolution)
        except Exception:
            with self._lock:
                self._resolving = False
            # Leave lease recoverable for retry
            raise

        # Callback confirmed success -> mark lease resolved
        with self._lock:
            self._resolution = resolution
            self._stage = ReceiptStage.RESOLVED
            self._resolving = False
            if self._tracker is not None:
                self._tracker.set_stage(self.receipt_handle, ReceiptStage.RESOLVED, lease=self)
