from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock

import pytest

from config.settings import Settings
from services.auctra_api.runtime_config import HttpRuntimeConfigClient, ScraperRuntimeConfig
from scrapers.base.schedule import Due, describe_due, is_due, run_schedule_loop
from utils.logger import get_logger

NOW = datetime(2026, 11, 8, 10, 0, tzinfo=timezone.utc)


def _runtime(status="ACTIVE", next_run_at=NOW):
    return ScraperRuntimeConfig(status=status, next_run_at=next_run_at, schedule_interval_seconds=86400)


@pytest.mark.parametrize(
    ("runtime", "expected"),
    [
        (None, Due.NO_CONFIG),
        (_runtime(status="PAUSED"), Due.INACTIVE),
        (_runtime(next_run_at=None), Due.NOT_SCHEDULED),
        (_runtime(next_run_at=NOW + timedelta(seconds=1)), Due.NOT_YET),
        (_runtime(next_run_at=NOW), Due.DUE),
    ],
)
def test_is_due(runtime, expected):
    assert is_due(runtime, NOW) is expected


def test_describe_due_texts():
    assert describe_due(Due.NO_CONFIG, None) == "runtime config unavailable"
    assert describe_due(Due.INACTIVE, _runtime(status="PAUSED")) == "scraper inactive (status='PAUSED')"
    assert describe_due(Due.NOT_SCHEDULED, _runtime(next_run_at=None)) == "no run scheduled (nextRunAt is null)"
    assert describe_due(Due.NOT_YET, _runtime()).startswith("before scheduled run time (2026-11-08")


class _Stop:
    def __init__(self):
        self.requested = False


def test_loop_calls_on_due_then_waits_when_asked_and_stops_on_shutdown():
    stop = _Stop()
    sleeps: list[float] = []
    clock = iter(range(0, 10_000))
    calls: list[str] = []

    def on_due(runtime):
        calls.append("due")
        return True

    def sleep_fn(seconds):
        sleeps.append(seconds)
        stop.requested = True

    run_schedule_loop(
        poll=lambda: _runtime(),
        on_due=on_due,
        interval_seconds=5,
        shutdown=stop,
        logger=get_logger("test"),
        on_tick=lambda: calls.append("tick"),
        now_fn=lambda: NOW,
        sleep_fn=sleep_fn,
        monotonic_fn=lambda: float(next(clock)),
    )
    assert calls == ["tick", "due"]
    assert sleeps


def test_loop_survives_failing_tick_and_waits_when_not_due():
    stop = _Stop()
    on_due = MagicMock()

    def tick():
        raise RuntimeError("boom")

    def sleep_fn(_seconds):
        stop.requested = True

    clock = iter(range(0, 10_000))
    run_schedule_loop(
        poll=lambda: None,
        on_due=on_due,
        interval_seconds=5,
        shutdown=stop,
        logger=get_logger("test"),
        on_tick=tick,
        now_fn=lambda: NOW,
        sleep_fn=sleep_fn,
        monotonic_fn=lambda: float(next(clock)),
    )
    on_due.assert_not_called()


def test_runtime_client_from_credential():
    settings = Settings(auctra_api_base_url="http://localhost:3000", _env_file=None)
    client = HttpRuntimeConfigClient.for_credential(
        settings, "ak_keyid0123456789abcdef.secret0123456789abcdefghijklmnop"
    )
    assert isinstance(client, HttpRuntimeConfigClient)
    with pytest.raises(ValueError):
        HttpRuntimeConfigClient.for_credential(settings, "")
