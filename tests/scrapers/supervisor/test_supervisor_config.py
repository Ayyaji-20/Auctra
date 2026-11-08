from __future__ import annotations

from pathlib import Path

import pytest

from scrapers.supervisor.config import (
    SupervisorConfig,
    SupervisorConfigError,
    load_supervisor_config,
)
from scrapers.supervisor.jobs import SupervisorPlanError, jobs_from_config


def _write_config(tmp_path: Path, body: str) -> Path:
    path = tmp_path / "scrapers.yaml"
    path.write_text(body, encoding="utf-8")
    return path


def test_default_config_enables_baanknet_and_c1():
    config = load_supervisor_config()
    assert config.enabled_names() == ("baanknet", "c1bankeauction")


def test_disabled_source_is_not_enabled(tmp_path: Path):
    path = _write_config(tmp_path, "scrapers:\n  baanknet: false\n")
    assert load_supervisor_config(path).enabled_names() == ()


def test_unknown_source_is_rejected(tmp_path: Path):
    path = _write_config(tmp_path, "scrapers:\n  not_a_scraper: true\n")
    with pytest.raises(SupervisorConfigError, match="Unknown scraper"):
        load_supervisor_config(path)


def test_missing_file_is_rejected(tmp_path: Path):
    with pytest.raises(SupervisorConfigError, match="not found"):
        load_supervisor_config(tmp_path / "missing.yaml")


def test_non_mapping_yaml_is_rejected(tmp_path: Path):
    path = _write_config(tmp_path, "- baanknet\n")
    with pytest.raises(SupervisorConfigError, match="YAML mapping"):
        load_supervisor_config(path)


def test_jobs_expand_worker_and_daemon():
    config = SupervisorConfig.model_validate({"scrapers": {"baanknet": True}})
    jobs = jobs_from_config(config)
    assert [(job.source, job.role) for job in jobs] == [
        ("baanknet", "listener"),
        ("baanknet", "daemon"),
    ]


def test_jobs_require_at_least_one_enabled_source():
    config = SupervisorConfig.model_validate({"scrapers": {"baanknet": False}})
    with pytest.raises(SupervisorPlanError, match="No scrapers are enabled"):
        jobs_from_config(config)
