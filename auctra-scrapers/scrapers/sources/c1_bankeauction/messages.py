"""C1's own queue messages: one per auction, plus one when discovery has finished."""

from __future__ import annotations

import json
from dataclasses import dataclass, field

from scrapers.sources.c1_bankeauction.checkpoint import row_from_json, row_to_json
from scrapers.sources.c1_bankeauction.constants import SOURCE_NAME
from scrapers.sources.c1_bankeauction.listing import ListingRow
from utils.json_types import JsonObject

SCHEMA_VERSION = 1
LISTING = "listing"
DISCOVERY_FINISHED = "discovery_finished"


class MessageError(ValueError):
    """Not a C1 message this listener understands (wrong source, version or shape)."""


@dataclass(frozen=True)
class ListingMessage:
    client_run_id: str
    crawl_run_id: str
    row: ListingRow


@dataclass(frozen=True)
class DiscoveryFinished:
    client_run_id: str
    crawl_run_id: str
    mode: str
    discovered_count: int
    discovery_complete: bool
    live_total_at_start: int | None = None
    live_total_at_end: int | None = None
    state_total: int = 0
    problems: list[str] = field(default_factory=list)


C1Message = ListingMessage | DiscoveryFinished


def encode(message: C1Message) -> str:
    body: JsonObject = {
        "schemaVersion": SCHEMA_VERSION,
        "source": SOURCE_NAME,
        "clientRunId": message.client_run_id,
        "crawlRunId": message.crawl_run_id,
    }
    if isinstance(message, ListingMessage):
        body.update(
            kind=LISTING,
            eventNo=message.row.event_id,
            productId=message.row.product_id,
            listing=row_to_json(message.row),
        )
    else:
        body.update(
            kind=DISCOVERY_FINISHED,
            mode=message.mode,
            discoveredCount=message.discovered_count,
            discoveryComplete=message.discovery_complete,
            liveTotalAtStart=message.live_total_at_start,
            liveTotalAtEnd=message.live_total_at_end,
            stateTotal=message.state_total,
            problems=list(message.problems),
        )
    return json.dumps(body, separators=(",", ":"))


def _text(body: JsonObject, key: str) -> str:
    value = body.get(key)
    if not isinstance(value, str) or not value:
        raise MessageError(f"{key} missing")
    return value


def decode(raw: str) -> C1Message:
    try:
        body = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise MessageError("body is not JSON") from exc
    if not isinstance(body, dict):
        raise MessageError("body is not a JSON object")
    if body.get("source") != SOURCE_NAME:
        raise MessageError(f"message is for source {body.get('source')!r}")
    if body.get("schemaVersion") != SCHEMA_VERSION:
        raise MessageError(f"unknown schemaVersion {body.get('schemaVersion')!r}")
    client_run_id = _text(body, "clientRunId")
    crawl_run_id = _text(body, "crawlRunId")
    kind = body.get("kind")
    if kind == LISTING:
        listing = body.get("listing")
        if not isinstance(listing, dict):
            raise MessageError("listing missing")
        try:
            row = row_from_json(listing)
        except ValueError as exc:
            raise MessageError(str(exc)) from exc
        if row.event_id != _text(body, "eventNo"):
            raise MessageError("eventNo does not match the listing")
        return ListingMessage(client_run_id, crawl_run_id, row)
    if kind == DISCOVERY_FINISHED:
        count = body.get("discoveredCount")
        complete = body.get("discoveryComplete")
        if type(count) is not int or count < 0 or not isinstance(complete, bool):
            raise MessageError("discoveredCount/discoveryComplete missing")
        problems = body.get("problems") or []
        return DiscoveryFinished(
            client_run_id=client_run_id,
            crawl_run_id=crawl_run_id,
            mode=_text(body, "mode"),
            discovered_count=count,
            discovery_complete=complete,
            live_total_at_start=body.get("liveTotalAtStart"),
            live_total_at_end=body.get("liveTotalAtEnd"),
            state_total=int(body.get("stateTotal") or 0),
            problems=[str(p) for p in problems] if isinstance(problems, list) else [],
        )
    raise MessageError(f"unknown kind {kind!r}")
