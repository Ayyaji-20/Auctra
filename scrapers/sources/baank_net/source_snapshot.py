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


def build_source_snapshot_bytes(snapshot: BaankNetSourceSnapshot) -> bytes:
    payload = {
        "propertyDetailId": snapshot.property_detail_id,
        "listing": snapshot.listing,
        "detail": snapshot.detail,
        "propertyDetail": snapshot.property_detail,
    }
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
