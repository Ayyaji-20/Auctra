from __future__ import annotations


class RecordingHeartbeat:
    """Records which receipts BaankNet code currently marks as in work."""

    def __init__(self) -> None:
        self._handles: set[str] = set()

    def register(self, receipt_handle: str) -> None:
        self._handles.add(receipt_handle)

    def deregister(self, receipt_handle: str) -> None:
        self._handles.discard(receipt_handle)
