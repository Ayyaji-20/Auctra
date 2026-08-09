# Types for JSON request/response bodies and query params.

from __future__ import annotations

JsonPrimitive = str | int | float | bool | None
JsonValue = JsonPrimitive | list["JsonValue"] | dict[str, "JsonValue"]
QueryParamValue = str | int | float | bool
