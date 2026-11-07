"""Tests for BAANKNET CLI mode resolution."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.sources.baank_net.cli import _resolve_mode, main


class _Args:
    def __init__(self, *, command=None, once=False, resume=None):
        self.command = command
        self.once = once
        self.resume = resume


def test_resolve_mode_run_subcommand():
    settings = Settings(ingestion_sink="http", _env_file=None)
    assert _resolve_mode(_Args(command="run"), settings) == "run"


def test_resolve_mode_daemon_subcommand():
    settings = Settings(ingestion_sink="local", _env_file=None)
    assert _resolve_mode(_Args(command="daemon"), settings) == "daemon"


def test_resolve_mode_worker_subcommand():
    settings = Settings(ingestion_sink="local", _env_file=None)
    assert _resolve_mode(_Args(command="listener"), settings) == "listener"
    assert _resolve_mode(_Args(command="worker"), settings) == "listener"


def test_resolve_mode_http_default_is_daemon():
    settings = Settings(ingestion_sink="http", _env_file=None)
    assert _resolve_mode(_Args(), settings) == "daemon"


def test_resolve_mode_local_default_is_run():
    settings = Settings(ingestion_sink="local", _env_file=None)
    assert _resolve_mode(_Args(), settings) == "run"


def test_resolve_mode_once_flag_is_run():
    settings = Settings(ingestion_sink="http", _env_file=None)
    assert _resolve_mode(_Args(once=True), settings) == "run"


@patch("scrapers.sources.baank_net.cli.run_to_completion", return_value=0)
def test_main_run_subcommand(mock_run):
    with pytest.raises(SystemExit) as exc:
        main(["run"])
    assert exc.value.code == 0
    mock_run.assert_called_once()


@pytest.mark.parametrize("role", ["listener", "worker"])
@patch("scrapers.sources.baank_net.cli.run_worker")
def test_main_listener_subcommand_and_worker_alias(mock_worker, role):
    with pytest.raises(SystemExit) as exc:
        main([role])
    assert exc.value.code == 0
    mock_worker.assert_called_once()


@patch("scrapers.sources.baank_net.cli.run_daemon")
def test_main_daemon_subcommand(mock_daemon):
    with pytest.raises(SystemExit) as exc:
        main(["daemon"])
    assert exc.value.code == 0
    mock_daemon.assert_called_once()
