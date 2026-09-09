from __future__ import annotations


class ProcessedMarkerStore:
    """In-process set of accepted property IDs for this worker session."""

    def __init__(self) -> None:
        self._seen: set[str] = set()

    def write_marker(self, property_detail_id: str) -> None:
        self._seen.add(property_detail_id)

    def is_processed(self, property_detail_id: str) -> bool:
        return property_detail_id in self._seen
