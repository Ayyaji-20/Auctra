from __future__ import annotations

__all__ = ["header_value"]


def header_value(headers: object, name: str) -> str:
    """Case-tolerant header lookup on any mapping-like object; "" when missing."""
    if headers is None:
        return ""
    getter = getattr(headers, "get", None)
    if not callable(getter):
        return ""
    value = getter(name)
    if not isinstance(value, str) or value == "":
        value = getter(name.lower())
    return value.strip() if isinstance(value, str) else ""
