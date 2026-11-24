from __future__ import annotations

from pathlib import Path

from scrapers.sources.bankauctions_in.constants import SOURCE_NAME
from utils.json_store import JsonFileStore, JsonStoreError
from utils.json_types import JsonObject

SCHEMA_VERSION = 1
CHECKPOINT_KEY = "crawl"


class CheckpointError(ValueError):
    pass


class DetailCheckpoint:
    # Which View pages are already saved. Listings arrive in one response, so there is no page number.

    def __init__(self, completed_ids: list[str] | None = None) -> None:
        self.completed_ids = [str(listing_id) for listing_id in (completed_ids or [])]

    def mark_detail(self, listing_id: str) -> None:
        # Remember one View page so the next run starts after it.
        listing_id = str(listing_id)
        if listing_id not in self.completed_ids:
            self.completed_ids.append(listing_id)

    def to_json(self) -> JsonObject:
        return {
            "schemaVersion": SCHEMA_VERSION,
            "source": SOURCE_NAME,
            "completed_ids": list(self.completed_ids),
        }

    @classmethod
    def from_json(cls, data: JsonObject) -> DetailCheckpoint:
        if data.get("schemaVersion") != SCHEMA_VERSION or data.get("source") != SOURCE_NAME:
            raise CheckpointError("not a bankauctions.in checkpoint of a known version")
        completed = data.get("completed_ids")
        if not isinstance(completed, list):
            raise CheckpointError("checkpoint completed_ids is not a list")
        return cls(completed_ids=[str(listing_id) for listing_id in completed])


class CheckpointStore:
    # One checkpoint file for the local crawl.

    def __init__(self, directory: Path) -> None:
        self._files = JsonFileStore(directory)

    def load(self) -> DetailCheckpoint:
        # Start a new checkpoint when this crawl has no saved file.
        try:
            data = self._files.read(CHECKPOINT_KEY)
        except JsonStoreError as exc:
            raise CheckpointError(str(exc)) from exc
        if data is None:
            return DetailCheckpoint()
        return DetailCheckpoint.from_json(data)

    def save(self, checkpoint: DetailCheckpoint) -> None:
        self._files.write(CHECKPOINT_KEY, checkpoint.to_json())
