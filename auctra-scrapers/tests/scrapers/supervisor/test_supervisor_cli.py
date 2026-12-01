from __future__ import annotations

import logging
from pathlib import Path

import pytest

from scrapers.dispatch import main as dispatch_main
from scrapers.supervisor.cli import main as supervisor_main
from scrapers.supervisor.jobs import ChildJob
from scrapers.supervisor.paths import RUN_PY


def test_dry_run_prints_planned_processes(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
):
    path = tmp_path / "scrapers.yaml"
    path.write_text("scrapers:\n  baanknet: true\n", encoding="utf-8")
    caplog.set_level(logging.INFO, logger="scrapers.supervisor")
    with pytest.raises(SystemExit) as exited:
        supervisor_main(["--config", str(path), "--dry-run"])
    assert exited.value.code == 0
    assert "Would start baanknet.listener" in caplog.text
    assert "Would start baanknet.daemon" in caplog.text


def test_empty_enabled_set_exits_error(tmp_path: Path):
    path = tmp_path / "scrapers.yaml"
    path.write_text("scrapers:\n  baanknet: false\n", encoding="utf-8")
    with pytest.raises(SystemExit) as exited:
        supervisor_main(["--config", str(path)])
    assert exited.value.code == 2


def test_dispatch_routes_scrapers_to_supervisor(monkeypatch: pytest.MonkeyPatch):
    captured: dict[str, list[str]] = {}
    monkeypatch.setattr(
        "scrapers.dispatch.supervisor_main",
        lambda argv: captured.update(argv=argv),
    )
    dispatch_main(["scrapers", "--dry-run"])
    assert captured["argv"] == ["--dry-run"]


def test_child_job_argv_uses_repo_run_py():
    assert ChildJob("baanknet", "daemon").argv("python") == [
        "python",
        str(RUN_PY),
        "baanknet",
        "daemon",
    ]
