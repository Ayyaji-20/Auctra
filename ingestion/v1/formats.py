# Wire and hash formatting must stay in sync.

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import ROUND_HALF_UP, Decimal

_TWO_PLACES = Decimal("0.01")


def to_utc_naive(value: datetime | date) -> datetime:
    if not isinstance(value, datetime):
        return datetime(value.year, value.month, value.day)
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)

# Format expected by Backend
def to_utc_z(value: datetime | date) -> str:
    dt = to_utc_naive(value)
    milliseconds = dt.microsecond // 1000
    if milliseconds:
        return dt.strftime(f"%Y-%m-%dT%H:%M:%S.{milliseconds:03d}Z")
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")

#Hash Format
def to_utc_z_seconds(value: datetime | date) -> str:
    return to_utc_naive(value).strftime("%Y-%m-%dT%H:%M:%SZ")


def decimal_string(value: float | int | Decimal) -> str:
    return format(Decimal(str(value)).quantize(_TWO_PLACES, rounding=ROUND_HALF_UP), "f")
