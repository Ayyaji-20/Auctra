# Shared ISO-8601 parsing helpers. Sources and stores must not re-implement these.

from __future__ import annotations

from datetime import date, datetime, timezone


def normalize_iso_text(value: str) -> str:
    """Make a trailing `Z` parseable by `datetime.fromisoformat`."""
    text = value.strip()
    if text.endswith("Z"):
        return text[:-1] + "+00:00"
    return text


def ensure_utc(value: datetime) -> datetime:
    """Treat naive timestamps as UTC; leave aware timestamps untouched."""
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def parse_iso_datetime(value: object) -> datetime | date | None:
    """Lenient parse used for source payloads: unparseable input becomes None."""
    if value is None or value == "":
        return None
    try:
        return datetime.fromisoformat(normalize_iso_text(str(value)))
    except ValueError:
        return None


def parse_iso_datetime_utc(value: object) -> datetime | None:
    """Lenient parse that also normalizes the result to an aware UTC timestamp."""
    parsed = parse_iso_datetime(value)
    if not isinstance(parsed, datetime):
        return None
    return ensure_utc(parsed)


def require_iso_datetime_utc(value: object, field_name: str) -> datetime:
    """Strict parse for contract fields where a bad value must fail loudly."""
    parsed = parse_iso_datetime_utc(value)
    if parsed is None:
        raise ValueError(f"Invalid ISO-8601 timestamp for {field_name}: {value!r}")
    return parsed
