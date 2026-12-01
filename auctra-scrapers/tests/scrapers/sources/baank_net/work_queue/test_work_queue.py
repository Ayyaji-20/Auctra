from __future__ import annotations

import json

import pytest

from scrapers.sources.baank_net.listener.failure_policy import WorkFailureAction, classify_work_failure
from scrapers.sources.baank_net.work_queue.backoff import release_delay_seconds
from tests.support.in_memory_queue import InMemoryPropertyWorkQueue
from scrapers.sources.baank_net.messages import KIND_ENUMERATION_COMPLETE, PropertyWorkItem


@pytest.mark.parametrize("handles", [[], ["invalid-handle"], ["dlq-handle-not-a-number"]])
def test_invalid_dlq_deletion_does_not_clear_evidence(handles):
    queue = InMemoryPropertyWorkQueue()
    queue.simulate_automatic_redrive("run-1", "a")
    queue.delete_dead_letter(handles)
    assert len(queue.dead_letters) == 1


def test_property_work_item_wire_round_trip():
    item = PropertyWorkItem(
        client_run_id="run-1",
        property_detail_id="297171",
        discovered_on_page=4,
    )
    wire = item.to_wire()
    assert set(wire.keys()) == {
        "schemaVersion",
        "kind",
        "clientRunId",
        "propertyDetailId",
        "discoveredOnPage",
    }
    restored = PropertyWorkItem.from_wire(wire)
    assert restored == item


def test_property_work_item_includes_listing_payload():
    item = PropertyWorkItem(
        client_run_id="run-1",
        property_detail_id="297171",
        discovered_on_page=1,
        listing={"propertyDetailId": "297171"},
    )
    restored = PropertyWorkItem.from_wire(item.to_wire())
    assert restored.listing == {"propertyDetailId": "297171"}


def test_enumeration_complete_work_item_round_trip():
    item = PropertyWorkItem.enumeration_complete(
        client_run_id="run-1",
        discovered_count=12,
        is_complete=True,
    )
    restored = PropertyWorkItem.from_wire(item.to_wire())
    assert restored.kind == KIND_ENUMERATION_COMPLETE
    assert restored.is_enumeration_complete()
    assert restored.discovered_count == 12
    assert restored.enumeration_is_complete is True


def test_release_delay_seconds_table():
    assert release_delay_seconds(1, base_seconds=30, max_seconds=300) == 30
    assert release_delay_seconds(2, base_seconds=30, max_seconds=300) == 60
    assert release_delay_seconds(5, base_seconds=30, max_seconds=300) == 300


def test_in_memory_queue_enqueue_receive_delete():
    queue = InMemoryPropertyWorkQueue()
    queue.enqueue_many(
        [
            PropertyWorkItem(
                client_run_id="run-1",
                property_detail_id="100",
                discovered_on_page=1,
            )
        ]
    )
    received = queue.receive(max_messages=10)
    assert len(received) == 1
    assert received[0].item is not None
    queue.delete([received[0].receipt_handle])
    assert queue.pending_count() == 0


def test_classify_poison_message():
    decision = classify_work_failure(ValueError("unsupported schemaVersion: 9"))
    assert decision.action is WorkFailureAction.DEAD_LETTER


def test_dead_letter_envelope():
    queue = InMemoryPropertyWorkQueue()
    item = PropertyWorkItem(
        client_run_id="run-1",
        property_detail_id="100",
        discovered_on_page=1,
    )
    queue.enqueue_many([item])
    received = queue.receive(max_messages=1)[0]
    queue.publish_dead_letter(
        received,
        reason="TEST",
        error_code="PERMANENT",
        error_message="boom",
    )
    queue.delete([received.receipt_handle])
    assert len(queue.dead_letters) == 1
    assert queue.pending_count() == 0
    body = queue.dead_letters[0]
    assert body["reason"] == "TEST"
    assert body["originalMessage"]["propertyDetailId"] == "100"
