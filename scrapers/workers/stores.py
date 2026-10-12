from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from utils.atomic_json import atomic_write_json

OutcomeType = Literal["accepted", "skipped", "failed"]
VALID_OUTCOMES: frozenset[OutcomeType] = frozenset({"accepted", "skipped", "failed"})


class OutcomeStoreError(Exception):
    """Raised when an outcome store file is corrupt, invalid, or unreadable."""


class RunOutcomeStore:
    """Outcomes for a worker session (file-backed or in-memory)."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._persisted_outcomes: dict[str, OutcomeType] = {}
        self._pending_outcomes: dict[str, OutcomeType] = {}
        if path is not None:
            self._load()

    def mark(self, property_detail_id: str, outcome: OutcomeType = "accepted") -> None:
        """Add or update a pending outcome in memory."""
        if not isinstance(property_detail_id, str) or not property_detail_id.strip():
            raise ValueError(
                f"property_detail_id must be a non-empty string, got {property_detail_id!r}"
            )
        if not isinstance(outcome, str) or outcome not in VALID_OUTCOMES:
            raise ValueError(
                f"outcome must be one of {sorted(VALID_OUTCOMES)}, got {outcome!r}"
            )
        self._pending_outcomes[property_detail_id] = outcome

    def flush(self) -> None:
        """Write pending changes to disk and commit to persisted memory only on success."""
        if not self._pending_outcomes:
            return
        if self._path is None:
            self._persisted_outcomes.update(self._pending_outcomes)
            self._pending_outcomes.clear()
            return

        candidate = dict(self._persisted_outcomes)
        candidate.update(self._pending_outcomes)
        atomic_write_json(
            self._path,
            {"outcomes": candidate},
        )
        self._persisted_outcomes = candidate
        self._pending_outcomes.clear()

    def write_marker(self, property_detail_id: str, outcome: OutcomeType = "accepted") -> None:
        """Compatibility alias for recording and persisting an outcome immediately."""
        self.write_outcome(property_detail_id, outcome)

    def write_outcome(self, property_detail_id: str, outcome: OutcomeType) -> None:
        """Record and persist one outcome immediately."""
        self.mark(property_detail_id, outcome)
        self.flush()

    def is_processed(self, property_detail_id: str) -> bool:
        """Consult confirmed persisted outcomes."""
        return property_detail_id in self._persisted_outcomes

    def get_outcome(self, property_detail_id: str) -> OutcomeType | None:
        """Consult confirmed persisted outcomes."""
        return self._persisted_outcomes.get(property_detail_id)

    def count_by_outcome(self, outcome: OutcomeType) -> int:
        return sum(1 for v in self._persisted_outcomes.values() if v == outcome)

    @property
    def accepted_count(self) -> int:
        return self.count_by_outcome("accepted")

    @property
    def failed_count(self) -> int:
        return self.count_by_outcome("failed")

    @property
    def skipped_count(self) -> int:
        return self.count_by_outcome("skipped")

    @property
    def outcomes(self) -> dict[str, OutcomeType]:
        return dict(self._persisted_outcomes)

    @property
    def pending_outcomes(self) -> dict[str, OutcomeType]:
        return dict(self._pending_outcomes)

    @property
    def accounted_count(self) -> int:
        return len(self._persisted_outcomes)

    def _load(self) -> None:
        assert self._path is not None
        if not self._path.exists():
            # File does not exist: start with an empty store
            self._persisted_outcomes = {}
            return

        if not self._path.is_file():
            raise OutcomeStoreError(
                f"Outcome store path {self._path} is not a regular file"
            )

        try:
            content = self._path.read_text(encoding="utf-8")
        except OSError as exc:
            raise OutcomeStoreError(
                f"Permission or read error reading outcome file {self._path}: {exc}"
            ) from exc

        try:
            payload = json.loads(content)
        except json.JSONDecodeError as exc:
            raise OutcomeStoreError(
                f"Invalid JSON in outcome file {self._path}: {exc}"
            ) from exc

        if not isinstance(payload, dict):
            raise OutcomeStoreError(
                f"Outcome store root must be an object, got {type(payload).__name__} in {self._path}"
            )

        has_outcomes = "outcomes" in payload
        has_legacy = "propertyDetailIds" in payload

        if has_outcomes and has_legacy:
            raise OutcomeStoreError(
                f"Conflicting format in outcome file {self._path}: contains both 'outcomes' and legacy 'propertyDetailIds'"
            )
        if not has_outcomes and not has_legacy:
            raise OutcomeStoreError(
                f"Unsupported format in outcome file {self._path}: missing 'outcomes' or legacy 'propertyDetailIds'"
            )

        if has_outcomes:
            outcomes = payload["outcomes"]
            if not isinstance(outcomes, dict):
                raise OutcomeStoreError(
                    f"'outcomes' mapping must be an object in {self._path}, got {type(outcomes).__name__}"
                )
            loaded: dict[str, OutcomeType] = {}
            for key, value in outcomes.items():
                if not isinstance(key, str) or not key.strip():
                    raise OutcomeStoreError(
                        f"Property ID must be a non-empty string in {self._path}, got {key!r}"
                    )
                if not isinstance(value, str) or value not in VALID_OUTCOMES:
                    raise OutcomeStoreError(
                        f"Invalid outcome value for property {key!r} in {self._path}: {value!r}"
                    )
                loaded[key] = value
            self._persisted_outcomes = loaded
        else:
            legacy_ids = payload["propertyDetailIds"]
            if not isinstance(legacy_ids, list):
                raise OutcomeStoreError(
                    f"Legacy 'propertyDetailIds' must be a list in {self._path}, got {type(legacy_ids).__name__}"
                )
            loaded_legacy: dict[str, OutcomeType] = {}
            for item in legacy_ids:
                if not isinstance(item, str) or not item.strip():
                    raise OutcomeStoreError(
                        f"Legacy property ID list must contain non-empty strings in {self._path}, got {item!r}"
                    )
                loaded_legacy[item] = "accepted"
            self._persisted_outcomes = loaded_legacy

