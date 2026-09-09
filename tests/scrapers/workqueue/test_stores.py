from __future__ import annotations

from scrapers.workqueue.stores import ProcessedMarkerStore


def test_processed_marker_store_tracks_ids_in_memory():
    store = ProcessedMarkerStore()
    assert not store.is_processed("1001")
    store.write_marker("1001")
    assert store.is_processed("1001")
    assert not store.is_processed("1002")
