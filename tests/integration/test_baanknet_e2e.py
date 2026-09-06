"""Opt-in end-to-end BAANKNET crawl against live source + staging API.

Requires all of:

    AUCTRA_API_BASE_URL=http://localhost:3000
    BAANK_NET_SCRAPER_CREDENTIAL=ak_<keyId>.<secret>
    BAANKNET_E2E=1

Run with:

    pytest tests/integration/test_baanknet_e2e.py -m integration -q

Never run in default CI — live baanknet.com traffic.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from config.settings import Settings
from scrapers.sources.baank_net import exit_codes as codes
from scrapers.sources.baank_net.e2e_reconcile import (
    format_reconcile_report,
    reconcile_with_api,
    totals_from_run_summary_json,
)
from scrapers.sources.baank_net.run_command import run_to_completion
from tests.integration.helpers import build_ingestion_service, integration_env_ready
from tests.scrapers.sources.baank_net.helpers import FAST_PACING, make_source_config

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        not integration_env_ready(require_e2e=True),
        reason=(
            "set AUCTRA_API_BASE_URL, BAANK_NET_SCRAPER_CREDENTIAL, and BAANKNET_E2E=1"
        ),
    ),
]


def _settings_for_e2e() -> Settings:
    return Settings(
        ingestion_sink="http",
        auctra_api_base_url=os.environ["AUCTRA_API_BASE_URL"],
        baank_net_scraper_credential=os.environ["BAANK_NET_SCRAPER_CREDENTIAL"],
        ingestion_run_mode="DEVELOPMENT",
        scraper_request_delay_seconds=0.01,
        _env_file=None,
    )


def _latest_run_summary_path(output_root: Path) -> Path:
    runs_dir = output_root / "runs"
    candidates = sorted(runs_dir.glob("*/crawl-run-summary.json"))
    if not candidates:
        raise AssertionError(f"no crawl-run-summary.json under {runs_dir}")
    return candidates[-1]


def test_target_scope_crawl_reaches_backend_acceptance(tmp_path):
    output_dir = tmp_path / "baank_net"
    source_config = make_source_config(
        **FAST_PACING,
        max_pages=1,
        output_dir=str(output_dir),
    )
    exit_code = run_to_completion(
        settings=_settings_for_e2e(),
        source_config=source_config,
    )
    assert exit_code in {codes.SUCCESS, codes.PARTIAL, codes.SKIPPED}, (
        f"unexpected exit code {exit_code}"
    )
    if exit_code == codes.SKIPPED:
        pytest.skip("scraper skipped by runtime policy (/me); set ACTIVE + due nextRunAt")

    summary_path = _latest_run_summary_path(output_dir)
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    assert summary.get("phase") == "finished"
    crawl_run_id = summary.get("crawlRunId")
    assert crawl_run_id, "finished summary must include crawlRunId for HTTP sink"

    scraper_totals = totals_from_run_summary_json(summary)
    service = build_ingestion_service()
    api_status = service.get_run(crawl_run_id)
    result = reconcile_with_api(scraper_totals, api_status)
    assert result.ok, format_reconcile_report(result)
