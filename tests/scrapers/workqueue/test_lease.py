from __future__ import annotations

import pytest

from scrapers.workqueue.errors import WorkQueueError
from scrapers.workqueue.lease import LeaseResolution, MessageLease


def test_message_lease_resolves_once_and_notifies_callback():
    resolutions: list[tuple[str, LeaseResolution]] = []

    lease = MessageLease(
        "receipt-1",
        on_resolve=lambda handle, resolution: resolutions.append((handle, resolution)),
    )
    lease.resolve(LeaseResolution.COMPLETE)

    assert resolutions == [("receipt-1", LeaseResolution.COMPLETE)]


def test_message_lease_rejects_double_resolve():
    lease = MessageLease("receipt-1", on_resolve=lambda *_args: None)
    lease.resolve(LeaseResolution.RETRY)

    with pytest.raises(WorkQueueError, match="already resolved"):
        lease.resolve(LeaseResolution.COMPLETE)
