"""Tests for shared ISO-8601 parsing helpers."""

from __future__ import annotations

from datetime import date, datetime, timezone

import pytest

from utils.datetime_utils import (
    ensure_utc,
    normalize_iso_text,
    parse_iso_datetime,
    parse_iso_datetime_utc,
    require_iso_to_utc_datetime,
)


def test_normalize_iso_text_converts_zulu_suffix():
    assert normalize_iso_text("2026-09-03T19:00:00Z") == "2026-09-03T19:00:00+00:00"


def test_normalize_iso_text_leaves_offset_untouched():
    assert normalize_iso_text(" 2026-09-03T19:00:00+05:30 ") == (
        "2026-09-03T19:00:00+05:30"
    )


def test_ensure_utc_treats_naive_as_utc():
    naive = datetime(2026, 9, 3, 19, 0)
    assert ensure_utc(naive) == datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)


def test_ensure_utc_preserves_existing_offset():
    aware = datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)
    assert ensure_utc(aware) is aware


@pytest.mark.parametrize("value", [None, "", "not-a-timestamp"])
def test_parse_iso_datetime_is_lenient(value):
    assert parse_iso_datetime(value) is None


def test_parse_iso_datetime_accepts_date_only():
    assert parse_iso_datetime("2026-09-03") == datetime(2026, 9, 3)


def test_parse_iso_datetime_utc_normalizes():
    assert parse_iso_datetime_utc("2026-09-03T19:00:00") == datetime(
        2026, 9, 3, 19, 0, tzinfo=timezone.utc
    )


def test_require_iso_to_utc_datetime_raises_with_field_name():
    with pytest.raises(ValueError, match="nextRunAt"):
        require_iso_to_utc_datetime("nope", "nextRunAt")


def test_parse_iso_datetime_returns_datetime_not_date_for_full_timestamp():
    parsed = parse_iso_datetime("2026-09-03T19:00:00Z")
    assert isinstance(parsed, datetime)
    assert not isinstance(parsed, date) or isinstance(parsed, datetime)
