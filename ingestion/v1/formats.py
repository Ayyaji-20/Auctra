# Primitive value formatting shared by the wire serializer and the change hashes.
# Both must agree, otherwise a record's hash describes different values than the
# payload the API receives.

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


def to_utc_z(value: datetime | date) -> str:
    # Wire format: millisecond precision only when non-zero.
    dt = to_utc_naive(value)
    milliseconds = dt.microsecond // 1000
    if milliseconds:
        return dt.strftime(f"%Y-%m-%dT%H:%M:%S.{milliseconds:03d}Z")
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def to_utc_z_seconds(value: datetime | date) -> str:
    # Hash format: second precision, so sub-second jitter is not a change.
    return to_utc_naive(value).strftime("%Y-%m-%dT%H:%M:%SZ")


def decimal_string(value: float | int | Decimal) -> str:
    # quantize to two places guarantees the trailing ".00" the schema patterns expect.
    return format(Decimal(str(value)).quantize(_TWO_PLACES, rounding=ROUND_HALF_UP), "f")
