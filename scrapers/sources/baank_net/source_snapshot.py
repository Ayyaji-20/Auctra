"""BaankNet raw API snapshot payload for ingestion asset upload."""

from __future__ import annotations

import json
from dataclasses import dataclass

from utils.json_types import JsonValue


@dataclass
class BaankNetSourceSnapshot:
    property_detail_id: str
    listing: dict[str, JsonValue] | None = None
    detail: dict[str, JsonValue] | None = None
    property_detail: dict[str, JsonValue] | None = None
    auction_id: str | None = None
    auction_detail: dict[str, JsonValue] | None = None
    auction_detail_state: str = "not_requested"


def build_source_snapshot_bytes(snapshot: BaankNetSourceSnapshot) -> bytes:
    payload = {
        "propertyDetailId": snapshot.property_detail_id,
        "listing": snapshot.listing,
        "detail": snapshot.detail,
        "propertyDetail": snapshot.property_detail,
    }
    if snapshot.auction_detail_state != "not_requested":
        payload["auctionId"] = snapshot.auction_id
        payload["auctionDetail"] = snapshot.auction_detail
        payload["auctionDetailState"] = snapshot.auction_detail_state
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
