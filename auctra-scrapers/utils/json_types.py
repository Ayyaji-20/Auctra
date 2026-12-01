# Types for JSON request/response bodies and query params.

from __future__ import annotations

from typing import TypeGuard

JsonPrimitive = str | int | float | bool | None
JsonValue = JsonPrimitive | list["JsonValue"] | dict[str, "JsonValue"]
JsonObject = dict[str, JsonValue]
QueryParamValue = str | int | float | bool


def is_json_object(value: object) -> TypeGuard[JsonObject]:
    return isinstance(value, dict)


def as_json_object(value: object) -> JsonObject | None:
    if not is_json_object(value):
        return None
    return value
