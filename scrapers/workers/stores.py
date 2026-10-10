from __future__ import annotations

import json
from pathlib import Path

from utils.atomic_json import atomic_write_json


from typing import Literal

OutcomeType = Literal["accepted", "skipped", "failed"]

class RunOutcomeStore:
    """Outcomes for a worker session (file-backed or in-memory)."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._outcomes: dict[str, OutcomeType] = {}
        self._dirty = False
        if path is not None:
            self._load()

    def mark(self, property_detail_id: str, outcome: OutcomeType) -> None:
        """Remember the outcome in memory."""
        if self._outcomes.get(property_detail_id) != outcome:
            self._outcomes[property_detail_id] = outcome
            self._dirty = True

    def flush(self) -> None:
        """Write dirty outcomes to disk once."""
        if self._path is None or not self._dirty:
            return
        self._persist()
        self._dirty = False

    def write_outcome(self, property_detail_id: str, outcome: OutcomeType) -> None:
        """Record and persist one outcome immediately."""
        self.mark(property_detail_id, outcome)
        self.flush()

    def is_processed(self, property_detail_id: str) -> bool:
        return property_detail_id in self._outcomes

    def get_outcome(self, property_detail_id: str) -> OutcomeType | None:
        return self._outcomes.get(property_detail_id)

    @property
    def outcomes(self) -> dict[str, OutcomeType]:
        return dict(self._outcomes)

    @property
    def accounted_count(self) -> int:
        return len(self._outcomes)

    def _load(self) -> None:
        assert self._path is not None
        if not self._path.is_file():
            return
        try:
            payload = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        outcomes = payload.get("outcomes")
        if isinstance(outcomes, dict):
            self._outcomes = {
                k: v for k, v in outcomes.items()
                if v in ("accepted", "skipped", "failed")
            }
        else:
            old_ids = payload.get("propertyDetailIds")
            if isinstance(old_ids, list):
                self._outcomes = {str(k): "accepted" for k in old_ids}

    def _persist(self) -> None:
        if self._path is None:
            return
        atomic_write_json(
            self._path,
            {"outcomes": self._outcomes},
        )

