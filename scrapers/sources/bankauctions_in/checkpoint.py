from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path

from utils.datetime_utils import parse_iso_datetime_utc
from utils.json_store import JsonFileStore, JsonStoreError
from utils.json_types import JsonObject

DAEMON_KEY = "daemon"
CHECKPOINT_MAX_AGE = timedelta(hours=24)


class CheckpointError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class CheckpointStore:
    # One checkpoint file for ids the daemon has, or has not, sent to the queue.

    def __init__(self, directory: Path) -> None:
        self._files = JsonFileStore(directory)

    def load_daemon(self) -> DaemonCheckpoint | None:
        # No daemon file means this crawl has not stored its listing ids yet.
        try:
            data = self._files.read(DAEMON_KEY)
        except JsonStoreError as exc:
            raise CheckpointError(str(exc)) from exc
        if data is None:
            return None
        return DaemonCheckpoint.from_json(data)

    def save_daemon(self, checkpoint: DaemonCheckpoint) -> None:
        self._files.write(DAEMON_KEY, checkpoint.to_json())


class DaemonCheckpoint:
    # Every homepage id, and whether that id has been sent to the queue.

    def __init__(
        self,
        listings: list[dict] | None = None,
        updated_at: str | None = None,
        started_at: str | None = None,
        discovery_finished: bool = False,
        client_run_id: str | None = None,
        crawl_run_id: str | None = None,
    ) -> None:
        self.listings = list(listings or [])
        now = _now()
        self.updated_at = now if updated_at is None else updated_at
        self.started_at = now if started_at is None else started_at
        self.discovery_finished = discovery_finished
        self.client_run_id = client_run_id or ""
        self.crawl_run_id = crawl_run_id or ""

    def is_expired(self) -> bool:
        # A checkpoint that is 24 hours old or older is not resumed.
        started = parse_iso_datetime_utc(self.started_at)
        if started is None:
            return True
        return datetime.now(timezone.utc) - started >= CHECKPOINT_MAX_AGE

    def unsent(self) -> list[dict]:
        return [row for row in self.listings if not row.get("sent")]

    def mark_sent(self, listing_ids: list[str]) -> None:
        # Mark one sent batch so a stop continues at the next batch.
        wanted = {str(listing_id) for listing_id in listing_ids}
        for row in self.listings:
            if str(row.get("listing_id") or "") in wanted:
                row["sent"] = True
        self.updated_at = _now()

    def to_json(self) -> JsonObject:
        return {
            "started_at": self.started_at,
            "updated_at": self.updated_at,
            "discovery_finished": self.discovery_finished,
            "client_run_id": self.client_run_id,
            "crawl_run_id": self.crawl_run_id,
            "listings": list(self.listings),
        }

    @classmethod
    def from_json(cls, data: JsonObject) -> DaemonCheckpoint:
        listings = data.get("listings")
        if not isinstance(listings, list):
            raise CheckpointError("daemon checkpoint listings is not a list")
        return cls(
            listings=[row for row in listings if isinstance(row, dict)],
            updated_at=data.get("updated_at") if isinstance(data.get("updated_at"), str) else "",
            started_at=data.get("started_at") if isinstance(data.get("started_at"), str) else "",
            discovery_finished=bool(data.get("discovery_finished")),
            client_run_id=data.get("client_run_id") if isinstance(data.get("client_run_id"), str) else "",
            crawl_run_id=data.get("crawl_run_id") if isinstance(data.get("crawl_run_id"), str) else "",
        )
