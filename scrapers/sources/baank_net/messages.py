from __future__ import annotations

import json
from dataclasses import dataclass

from utils.identifiers import source_id, validate_run_id
from utils.json_types import JsonObject, JsonValue, as_json_object

CURRENT_SCHEMA_VERSION = 1
KIND_PROPERTY = "property"
KIND_ENUMERATION_COMPLETE = "enumeration_complete"


@dataclass(frozen=True)
class PropertyWorkItem:
    client_run_id: str
    property_detail_id: str
    discovered_on_page: int
    schema_version: int = CURRENT_SCHEMA_VERSION
    kind: str = KIND_PROPERTY
    listing: JsonObject | None = None
    discovered_count: int | None = None
    enumeration_is_complete: bool | None = None

    def is_enumeration_complete(self) -> bool:
        return self.kind == KIND_ENUMERATION_COMPLETE
    
    # Converts the Python dataclass into a clean dictionary.
    def to_wire(self) -> JsonObject:
        payload: JsonObject = {
            "schemaVersion": self.schema_version,
            "kind": self.kind,
            "clientRunId": self.client_run_id,
            "propertyDetailId": self.property_detail_id,
            "discoveredOnPage": self.discovered_on_page,
        }
        if self.listing is not None:
            payload["listing"] = self.listing
        if self.discovered_count is not None:
            payload["discoveredCount"] = self.discovered_count
        if self.enumeration_is_complete is not None:
            payload["enumerationIsComplete"] = self.enumeration_is_complete
        return payload

    # When the worker pulls a message from SQS, this validates every single field
    @classmethod
    def from_wire(cls, payload: JsonObject) -> PropertyWorkItem:
        schema_version = payload.get("schemaVersion")
        if type(schema_version) is not int or schema_version != CURRENT_SCHEMA_VERSION:
            raise ValueError(f"unsupported schemaVersion: {schema_version!r}")

        kind = payload.get("kind", KIND_PROPERTY)
        if kind not in (KIND_PROPERTY, KIND_ENUMERATION_COMPLETE):
            raise ValueError(f"unsupported kind: {kind!r}")

        client_run_id = payload.get("clientRunId")
        client_run_id = validate_run_id(client_run_id)

        if kind == KIND_ENUMERATION_COMPLETE:
            return cls._from_enumeration_complete(payload, client_run_id, schema_version)

        property_detail_id = payload.get("propertyDetailId")
        discovered_on_page = payload.get("discoveredOnPage")
        if not isinstance(property_detail_id, str) or source_id(property_detail_id) is None:
            raise ValueError("propertyDetailId is required")
        if type(discovered_on_page) is not int or discovered_on_page <= 0:
            raise ValueError("discoveredOnPage must be a positive integer")
        listing = payload.get("listing")
        if listing is not None and not isinstance(listing, dict):
            raise ValueError("listing must be a JSON object when present")
        return cls(
            client_run_id=client_run_id,
            property_detail_id=property_detail_id,
            discovered_on_page=discovered_on_page,
            schema_version=schema_version,
            kind=kind,
            listing=listing,
        )
    
    # Parses and validates the "enumeration_complete" payload.
    @classmethod
    def _from_enumeration_complete(
        cls,
        payload: JsonObject,
        client_run_id: str,
        schema_version: int,
    ) -> PropertyWorkItem:
        discovered_count = payload.get("discoveredCount", 0)
        if type(discovered_count) is not int or discovered_count < 0:
            raise ValueError("discoveredCount must be a non-negative integer")
        is_complete = payload.get("enumerationIsComplete", True)
        if not isinstance(is_complete, bool):
            raise ValueError("enumerationIsComplete must be a boolean")
        return cls(
            client_run_id=client_run_id,
            property_detail_id="",
            discovered_on_page=1,
            schema_version=schema_version,
            kind=KIND_ENUMERATION_COMPLETE,
            discovered_count=discovered_count,
            enumeration_is_complete=is_complete,
        )

    @classmethod
    def enumeration_complete(
        cls,
        *,
        client_run_id: str,
        discovered_count: int,
        is_complete: bool,
    ) -> PropertyWorkItem:
        return cls(
            client_run_id=client_run_id,
            property_detail_id="",
            discovered_on_page=1,
            kind=KIND_ENUMERATION_COMPLETE,
            discovered_count=discovered_count,
            enumeration_is_complete=is_complete,
        )


@dataclass(frozen=True)
class ReceivedWorkItem:
    item: PropertyWorkItem | None
    receipt_handle: str
    receive_count: int
    raw_body: str

# Converts the raw text string pulled from AWS SQS into a  PropertyWorkItem
def parse_message_body(body: str) -> PropertyWorkItem:
    try:
        loaded: object = json.loads(body)
    except json.JSONDecodeError as exc:
        raise ValueError("message body is not valid JSON") from exc
    payload = as_json_object(loaded)
    if payload is None:
        raise ValueError("message body must be a JSON object")
    return PropertyWorkItem.from_wire(payload)


def original_message_payload(raw_body: str) -> JsonValue | str:
    try:
        loaded: object = json.loads(raw_body)
    except json.JSONDecodeError:
        return raw_body
    return loaded if isinstance(loaded, (dict, list, str, int, float, bool)) or loaded is None else raw_body
