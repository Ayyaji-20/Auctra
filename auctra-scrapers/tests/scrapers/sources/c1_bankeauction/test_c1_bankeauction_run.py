from __future__ import annotations

import json
from pathlib import Path

import pytest

from config.settings import Settings
from scrapers.dispatch import dispatch
from scrapers.sources.c1_bankeauction import cli
from scrapers.sources.c1_bankeauction.run import (
    CONFIG_FAILURE,
    RUNTIME_FAILURE,
    SUCCESS,
    run_once,
)
from tests.scrapers.sources.c1_bankeauction.helpers import (
    DETAIL_HTML,
    FAST,
    FakeSite,
    fake_scraper,
    make_row,
)
from utils.http_client import HttpError, HttpResponse


def _run_dir(client_run_id: str) -> Path:
    [run_dir] = [p for p in Path("output/c1_bankeauction/batches").rglob("*") if p.is_dir() and client_run_id in p.name]
    return run_dir


def _read(run_dir: Path, name: str):
    return json.loads((run_dir / name).read_text(encoding="utf-8"))


def _records(run_dir: Path) -> list[dict]:
    records = []
    for path in sorted(run_dir.glob("batch-*.json")):
        records.extend(json.loads(path.read_text(encoding="utf-8"))["request"]["records"])
    return records


def test_complete_run_writes_batches_summary_and_empty_skip_list(settings):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 26)])

    result = run_once(settings, FAST, scraper=fake_scraper(settings, site))

    assert result.exit_code == SUCCESS
    run_dir = _run_dir(result.client_run_id)
    summary = _read(run_dir, "run-summary.json")
    assert summary["runState"] == "complete"
    assert summary["isComplete"] is True
    assert summary["submittedRecordCount"] == 25
    assert summary["discoveredCount"] == 25
    assert _read(run_dir, "skipped.json") == []

    records = _records(run_dir)
    assert len(records) == 25
    assert {r["recordKey"] for r in records} == {f"C1BANKEAUCTION:{i}" for i in range(1, 26)}
    assert all(r["observedAt"] for r in records)


def test_development_cap_is_reported_as_limited_not_complete(settings):
    site = FakeSite([make_row(i, 100_000 + i) for i in range(1, 40)])

    result = run_once(settings, FAST, limit=10, scraper=fake_scraper(settings, site))

    assert result.exit_code == SUCCESS
    summary = _read(_run_dir(result.client_run_id), "run-summary.json")
    assert summary["runState"] == "limited"
    assert summary["isComplete"] is False
    assert summary["submittedRecordCount"] == 10


def test_unmappable_auction_is_skipped_with_its_reason(settings):
    site = FakeSite([make_row(1, 100_001), make_row(2, 100_002)])
    original_get = site.get

    def get(path, *, headers=None):
        if path.endswith(str(2 + 100000)):
            return HttpResponse(200, DETAIL_HTML)  # detail page for another event
        return original_get(path, headers=headers)

    site.get = get
    result = run_once(settings, FAST, scraper=fake_scraper(settings, site))

    run_dir = _run_dir(result.client_run_id)
    [skip] = _read(run_dir, "skipped.json")
    assert skip["eventId"] == "2"
    assert "detail page is for event" in skip["reason"]
    summary = _read(run_dir, "run-summary.json")
    assert summary["submittedRecordCount"] == 1
    assert summary["locallyRejectedCount"] == 1


def test_discovery_failure_exits_with_runtime_failure(settings):
    site = FakeSite([])
    site.status_error = HttpError("403 Forbidden")

    result = run_once(settings, FAST, scraper=fake_scraper(settings, site))

    assert result.exit_code == RUNTIME_FAILURE
    assert _read(_run_dir(result.client_run_id), "run-summary.json")["runState"] == "failed"


def test_the_http_sink_needs_the_c1_credential(settings):
    http_settings = Settings(ingestion_sink="http", scraper_request_delay_seconds=0.01)
    result = run_once(http_settings, FAST, scraper=fake_scraper(http_settings, FakeSite([])))
    assert result.exit_code == CONFIG_FAILURE


def test_cli_has_daemon_and_listener_roles(monkeypatch):
    from scrapers.sources.c1_bankeauction import daemon, listener

    monkeypatch.setattr(daemon, "main", lambda: 7)
    monkeypatch.setattr(listener, "main", lambda: 8)
    with pytest.raises(SystemExit) as caught:
        cli.main(["daemon"])
    assert caught.value.code == 7
    for role in ("listener", "worker"):
        with pytest.raises(SystemExit) as caught:
            cli.main([role])
        assert caught.value.code == 8


def test_cli_rejects_a_non_positive_limit():
    with pytest.raises(SystemExit, match="--limit must be greater than 0"):
        cli.main(["run", "--limit", "0"])


def test_dispatch_finds_the_source_by_its_folder_name(monkeypatch):
    seen = {}
    monkeypatch.setattr(cli, "main", lambda argv: seen.setdefault("argv", argv))
    dispatch("c1_bankeauction", argv=["run", "--limit", "3"])
    assert seen["argv"] == ["run", "--limit", "3"]
