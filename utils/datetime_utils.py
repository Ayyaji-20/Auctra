# Shared ISO-8601 parsing helpers. Sources and stores must not re-implement these.

from __future__ import annotations

from datetime import date, datetime, timezone


# Make a trailing `Z` parseable by `datetime.fromisoformat`.
def normalize_iso_text(value: str) -> str:
    text = value.strip()
    if text.endswith("Z"):
        return text[:-1] + "+00:00"
    return text


# Treat naive timestamps as UTC; leave aware timestamps untouched.
def ensure_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


# Lenient parse used for source payloads: unparseable input becomes None.
def parse_iso_datetime(value: object) -> datetime | date | None:
    if value is None or value == "":
        return None
    try:
        return datetime.fromisoformat(normalize_iso_text(str(value)))
    except ValueError:
        return None


# Lenient parse that also normalizes the result to an aware UTC timestamp.
def parse_iso_datetime_utc(value: object) -> datetime | None:
    parsed = parse_iso_datetime(value)
    if not isinstance(parsed, datetime):
        return None
    return ensure_utc(parsed)


# Strict parse for contract fields where a bad value must fail loudly.
def require_iso_to_utc_datetime(value: object, field_name: str) -> datetime:
    parsed = parse_iso_datetime_utc(value)
    if parsed is None:
        raise ValueError(f"Invalid ISO-8601 timestamp for {field_name}: {value!r}")
    return parsed


# Lenient parse to an aware instant converted to UTC (offsets become +00:00).
def parse_iso_instant_utc(value: object) -> datetime | None:
    parsed = parse_iso_datetime_utc(value)
    return parsed.astimezone(timezone.utc) if parsed is not None else None
