from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from scrapers.sources.baank_net.work_queue.errors import WorkQueueError
from scrapers.sources.baank_net.work_queue.heartbeat import WorkerControl
from scrapers.sources.baank_net.work_queue.lease import (
    LeaseResolution,
    MessageLease,
    OwnershipUncertainError,
    ReceiptOwnershipTracker,
    ReceiptStage,
)


def test_message_lease_resolves_once_and_notifies_callback():
    resolutions: list[tuple[str, LeaseResolution]] = []

    lease = MessageLease(
        "receipt-1",
        on_resolve=lambda handle, resolution: resolutions.append((handle, resolution)),
    )
    assert not lease.is_resolved
    lease.resolve(LeaseResolution.COMPLETE)

    assert resolutions == [("receipt-1", LeaseResolution.COMPLETE)]
    assert lease.is_resolved
    assert lease.resolution == LeaseResolution.COMPLETE


def test_message_lease_rejects_double_resolve():
    lease = MessageLease("receipt-1", on_resolve=lambda *_args: None)
    lease.resolve(LeaseResolution.RETRY)

    with pytest.raises(WorkQueueError, match="already resolved"):
        lease.resolve(LeaseResolution.COMPLETE)


def test_message_lease_callback_failure_leaves_lease_recoverable():
    attempts = {"n": 0}

    def flaky_on_resolve(handle: str, resolution: LeaseResolution) -> None:
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise RuntimeError("transient delete error")

    lease = MessageLease("receipt-flaky", on_resolve=flaky_on_resolve)

    # First attempt raises inside callback
    with pytest.raises(RuntimeError, match="transient delete error"):
        lease.resolve(LeaseResolution.COMPLETE)

    # Lease must NOT be marked resolved
    assert not lease.is_resolved
    assert lease.resolution is None

    # Retry succeeds and marks lease resolved
    lease.resolve(LeaseResolution.COMPLETE)
    assert lease.is_resolved
    assert lease.resolution == LeaseResolution.COMPLETE
    assert attempts["n"] == 2


def test_message_lease_concurrent_resolution_protected():
    resolving_started = False

    def blocking_on_resolve(handle: str, resolution: LeaseResolution) -> None:
        nonlocal resolving_started
        resolving_started = True
        # Attempt concurrent resolve while resolving is in progress
        with pytest.raises(WorkQueueError, match="currently resolving"):
            lease.resolve(LeaseResolution.RETRY)

    lease = MessageLease("receipt-concurrent", on_resolve=blocking_on_resolve)
    lease.resolve(LeaseResolution.COMPLETE)
    assert resolving_started
    assert lease.is_resolved
    assert lease.resolution == LeaseResolution.COMPLETE


def test_receipt_ownership_tracker_lifecycle():
    tracker = ReceiptOwnershipTracker()
    handle = "receipt-100"

    # 1. Registered but not admitted
    assert tracker.is_unadmitted(handle)
    assert not tracker.is_owned(handle)
    assert not tracker.is_resolved(handle)
    assert tracker.get_stage(handle) == ReceiptStage.REGISTERED

    # 2. Owned by processing
    lease = MessageLease(handle, on_resolve=lambda *_a: None, tracker=tracker)
    assert tracker.is_owned(handle)
    assert not tracker.is_unadmitted(handle)
    assert tracker.get_stage(handle) == ReceiptStage.PROCESSING

    # 3. Owned by pending batch
    lease.set_stage(ReceiptStage.PENDING_BATCH)
    assert tracker.is_owned(handle)
    assert tracker.is_pending_or_uncertain(handle)
    assert tracker.get_stage(handle) == ReceiptStage.PENDING_BATCH

    # 4. Backend accepted, awaiting local persistence/acknowledgement
    lease.set_stage(ReceiptStage.ACCEPTED_AWAITING_ACK)
    assert tracker.is_owned(handle)
    assert tracker.is_pending_or_uncertain(handle)
    assert tracker.get_stage(handle) == ReceiptStage.ACCEPTED_AWAITING_ACK

    # 5. Resolved
    lease.resolve(LeaseResolution.COMPLETE)
    assert tracker.is_resolved(handle)
    assert not tracker.is_owned(handle)
    assert tracker.get_stage(handle) == ReceiptStage.RESOLVED
    assert tracker.is_accounted_for(handle)


def test_uncertain_ownership_keeps_stage_and_blocks_resolution():
    control = WorkerControl()
    tracker = ReceiptOwnershipTracker(uncertainty_requested=lambda: control.ownership_uncertain)
    resolve = MagicMock()
    lease = MessageLease("receipt", on_resolve=resolve, tracker=tracker,
                         stage=ReceiptStage.ACCEPTED_AWAITING_ACK)
    control.signal_ownership_uncertain()
    tracker.mark_all_uncertain()
    for resolution in (LeaseResolution.COMPLETE, LeaseResolution.ABANDON):
        with pytest.raises(OwnershipUncertainError):
            lease.resolve(resolution)
    resolve.assert_not_called()
    assert not lease.is_resolved
    assert tracker.get_stage("receipt") == ReceiptStage.ACCEPTED_AWAITING_ACK
    assert tracker.is_pending_or_uncertain("receipt")


def test_tracker_evicts_terminal_receipts_and_keeps_uncertain_work():
    tracker = ReceiptOwnershipTracker()
    tracker.set_stage("pending", ReceiptStage.PENDING_BATCH)
    tracker.set_stage("uncertain", ReceiptStage.PROCESSING)
    tracker.mark_all_uncertain()
    for number in range(100000):
        handle = f"resolved-{number}"
        tracker.set_stage(handle, ReceiptStage.RESOLVED)
        tracker.forget_resolved()
    assert tracker.tracked_count == 2
    assert tracker.is_uncertain("uncertain")
    assert tracker.is_pending_or_uncertain("pending")
