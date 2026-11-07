"""Tests for shared scraper runtime-config parsing."""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest

from services.auctra_api.runtime_config import (
    HttpRuntimeConfigClient,
    format_runtime_policy_line,
    parse_runtime_config,
)
from services.auctra_api.errors import ApiTransportError


def test_parse_runtime_config_null_next_run_at_is_not_due():
    parsed = parse_runtime_config(
        {
            "status": "ACTIVE",
            "nextRunAt": None,
            "scheduleIntervalSeconds": 86400,
        }
    )
    assert parsed.is_active is True
    assert parsed.next_run_at is None
    assert parsed.is_run_time(datetime(2026, 9, 3, 18, 0, tzinfo=timezone.utc)) is False


def test_parse_runtime_config_next_run_at():
    parsed = parse_runtime_config(
        {
            "status": "ACTIVE",
            "nextRunAt": "2026-09-03T19:00:00Z",
            "scheduleIntervalSeconds": 3600,
        }
    )
    before = datetime(2026, 9, 3, 18, 15, tzinfo=timezone.utc)
    after = datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)
    assert parsed.is_run_time(before) is False
    assert parsed.is_run_time(after) is True


def test_parse_runtime_config_naive_next_run_at_is_utc():
    parsed = parse_runtime_config(
        {"status": "ACTIVE", "nextRunAt": "2026-09-03T19:00:00"}
    )
    assert parsed.next_run_at == datetime(2026, 9, 3, 19, 0, tzinfo=timezone.utc)


def test_parse_runtime_config_defaults_schedule_interval():
    parsed = parse_runtime_config({"status": "ACTIVE"})
    assert parsed.schedule_interval_seconds == 86400


def test_parse_runtime_config_rejects_bad_interval():
    with pytest.raises(ValueError, match="scheduleIntervalSeconds"):
        parse_runtime_config({"status": "ACTIVE", "scheduleIntervalSeconds": 0})


def test_parse_runtime_config_rejects_bad_next_run_at():
    with pytest.raises(ValueError, match="nextRunAt"):
        parse_runtime_config({"status": "ACTIVE", "nextRunAt": "not-a-timestamp"})


def test_parse_runtime_config_inactive_status():
    parsed = parse_runtime_config({"status": "DISABLED"})
    assert parsed.is_active is False
    assert parsed.is_run_time(datetime(2026, 9, 3, 18, 0, tzinfo=timezone.utc)) is False


def test_parse_runtime_config_m5_payload():
    parsed = parse_runtime_config(
        {
            "status": "ACTIVE",
            "nextRunAt": "2026-09-05T15:30:00.000Z",
            "scheduleIntervalSeconds": 86400,
            "scraperId": "scr-1",
            "sourceId": "src-1",
            "permissions": ["ingestion:read", "ingestion:write"],
        }
    )
    assert parsed.scraper_id == "scr-1"
    assert parsed.source_id == "src-1"
    assert parsed.permissions == ("ingestion:read", "ingestion:write")
    assert parsed.next_run_at == datetime(2026, 9, 5, 15, 30, tzinfo=timezone.utc)
    line = format_runtime_policy_line(parsed)
    assert "scraperId=scr-1" in line
    assert "nextRunAt=" in line


def test_http_runtime_config_client_uses_last_config_on_transient_error():
    class _Service:
        def __init__(self) -> None:
            self.calls = 0

        def whoami(self):
            self.calls += 1
            if self.calls == 1:
                return {
                    "status": "ACTIVE",
                    "nextRunAt": None,
                    "scheduleIntervalSeconds": 86400,
                }
            raise ApiTransportError("timeout", status_code=503)

    client = HttpRuntimeConfigClient(_Service())
    first = client.fetch()
    second = client.fetch()
    assert first.status == "ACTIVE"
    assert second.status == "ACTIVE"
    assert client.last_config is first


@pytest.mark.parametrize("status", [401, 403])
def test_authorization_failure_invalidates_cached_permission(status):
    service = MagicMock()
    service.whoami.side_effect = [{"status": "ACTIVE"}, ApiTransportError("denied", status_code=status), ApiTransportError("timeout")]
    client = HttpRuntimeConfigClient(service)
    client.fetch()
    with pytest.raises(ApiTransportError):
        client.fetch()
    assert client.last_config is None
    with pytest.raises(ApiTransportError):
        client.fetch()


def test_cached_policy_expires_with_monotonic_clock():
    clock = [0.0]
    service = MagicMock()
    service.whoami.side_effect = [{"status": "ACTIVE"}, ApiTransportError("timeout"), ApiTransportError("timeout")]
    client = HttpRuntimeConfigClient(service, stale_ttl_seconds=10, monotonic=lambda: clock[0])
    first = client.fetch()
    clock[0] = 9.0
    assert client.fetch() is first
    clock[0] = 10.0
    with pytest.raises(ApiTransportError):
        client.fetch()
