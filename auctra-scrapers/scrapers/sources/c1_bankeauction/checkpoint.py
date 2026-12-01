"""C1 daemon checkpoint: where discovery stands and which auctions were queued.

One JSON file per run, keyed by clientRunId. The listener never reads it, so the daemon and
the listener don't need to share a disk.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path

from scrapers.sources.c1_bankeauction.constants import SOURCE_NAME
from scrapers.sources.c1_bankeauction.listing import ListingRow
from utils.datetime_utils import parse_iso_instant_utc
from utils.json_store import JsonFileStore
from utils.json_types import JsonObject

SCHEMA_VERSION = 1

STARTING = "starting"
DISCOVERING = "discovering"
HANDED_OFF = "handed_off"
CLOSED = "closed"
FAILED = "failed"
OPEN_STATUSES = frozenset({STARTING, DISCOVERING, HANDED_OFF})


class CheckpointError(ValueError):
    pass


@dataclass
class LeafState:
    lo_paise: int
    hi_paise: int
    count: int
    capped: bool = False
    whole_state: bool = False
    first_ids: list[str] = field(default_factory=list)
    seen_ids: list[str] = field(default_factory=list)
    pass_no: int = 1
    next_offset: int = 0
    malformed: int = 0
    done: bool = False


@dataclass
class StateProgress:
    name: str
    count: int | None = None
    leaves: list[LeafState] | None = None
    done: bool = False
    problems: list[str] = field(default_factory=list)


@dataclass
class LedgerEntry:
    product_id: str
    state: str | None
    sent: bool = False
    row: JsonObject | None = None


@dataclass
class C1Checkpoint:
    client_run_id: str
    mode: str
    status: str
    started_at: str
    updated_at: str
    crawl_run_id: str | None = None
    live_total_at_start: int | None = None
    live_total_at_end: int | None = None
    states: dict[str, StateProgress] = field(default_factory=dict)
    ledger: dict[str, LedgerEntry] = field(default_factory=dict)
    problems: list[str] = field(default_factory=list)
    capped: bool = False
    discovery_complete: bool | None = None
    format_failures: int = 0

    @property
    def is_open(self) -> bool:
        return self.status in OPEN_STATUSES

    @property
    def started_at_datetime(self) -> datetime:
        return parse_iso_instant_utc(self.started_at)

    @property
    def state_total(self) -> int:
        return sum(progress.count or 0 for progress in self.states.values())

    def unsent(self) -> list[tuple[str, LedgerEntry]]:
        return [(event_no, entry) for event_no, entry in self.ledger.items() if not entry.sent]

    def add_rows(self, rows: list[ListingRow], state_name: str) -> list[ListingRow]:
        """Record new rows in the ledger; returns only rows not seen before in this run."""
        added = []
        for row in rows:
            if row.event_id in self.ledger:
                continue
            self.ledger[row.event_id] = LedgerEntry(
                product_id=row.product_id, state=state_name, row=row_to_json(row)
            )
            added.append(row)
        return added

    def mark_sent(self, event_numbers: list[str]) -> None:
        for event_no in event_numbers:
            entry = self.ledger[event_no]
            entry.sent = True
            entry.row = None

    def to_json(self) -> JsonObject:
        data = asdict(self)
        data["schemaVersion"] = SCHEMA_VERSION
        data["source"] = SOURCE_NAME
        return data

    @classmethod
    def from_json(cls, data: JsonObject) -> C1Checkpoint:
        if data.get("schemaVersion") != SCHEMA_VERSION or data.get("source") != SOURCE_NAME:
            raise CheckpointError("not a C1 checkpoint of a known version")
        try:
            states = {
                state_id: StateProgress(
                    name=raw["name"],
                    count=raw.get("count"),
                    leaves=(
                        [LeafState(**leaf) for leaf in raw["leaves"]]
                        if raw.get("leaves") is not None
                        else None
                    ),
                    done=raw.get("done", False),
                    problems=list(raw.get("problems", [])),
                )
                for state_id, raw in data.get("states", {}).items()
            }
            ledger = {
                event_no: LedgerEntry(**raw) for event_no, raw in data.get("ledger", {}).items()
            }
            fields = {
                key: data[key]
                for key in (
                    "client_run_id", "mode", "status", "started_at", "updated_at", "crawl_run_id",
                    "live_total_at_start", "live_total_at_end", "problems", "capped",
                    "discovery_complete", "format_failures",
                )
                if key in data
            }
            return cls(**fields, states=states, ledger=ledger)
        except (KeyError, TypeError) as exc:
            raise CheckpointError(f"malformed C1 checkpoint: {exc}") from exc


def row_to_json(row: ListingRow) -> JsonObject:
    return {key: value for key, value in asdict(row).items() if value is not None}


def row_from_json(data: JsonObject) -> ListingRow:
    allowed = ListingRow.__dataclass_fields__
    values = {key: data[key] for key in allowed if isinstance(data.get(key), str)}
    if not values.get("event_id") or not values.get("product_id"):
        raise ValueError("listing row needs event_id and product_id")
    return ListingRow(**values)  # type: ignore[arg-type]


class CheckpointStore:
    def __init__(self, directory: Path) -> None:
        self._files = JsonFileStore(directory)

    def save(self, checkpoint: C1Checkpoint) -> None:
        self._files.write(checkpoint.client_run_id, checkpoint.to_json())

    def load(self, client_run_id: str) -> C1Checkpoint | None:
        data = self._files.read(client_run_id)
        return C1Checkpoint.from_json(data) if data is not None else None

    def open_runs(self) -> list[C1Checkpoint]:
        runs = []
        for key in self._files.keys():
            checkpoint = self.load(key)
            if checkpoint is not None and checkpoint.is_open:
                runs.append(checkpoint)
        return sorted(runs, key=lambda c: c.started_at)
