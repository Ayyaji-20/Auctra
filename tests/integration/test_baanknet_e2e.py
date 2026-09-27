"""Live BaankNet + API crawl. Set BAANKNET_E2E=1 and credentials; skip in CI."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from config.settings import Settings
from scrapers.sources.baank_net import exit_codes as codes
from scrapers.sources.baank_net.e2e_reconcile import totals_from_discovery_json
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


def _latest_discovery_path(output_root: Path) -> Path:
    discoveries = sorted((output_root / "discoveries").glob("*.json"))
    if not discoveries:
        raise AssertionError(f"no discovery JSON under {output_root / 'discoveries'}")
    return discoveries[-1]


def _checkpoint_for(output_root: Path, client_run_id: str) -> dict:
    path = output_root / "checkpoints" / f"{client_run_id}.json"
    if not path.is_file():
        raise AssertionError(f"missing checkpoint {path}")
    return json.loads(path.read_text(encoding="utf-8"))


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

    discovery_path = _latest_discovery_path(output_dir)
    discovery = json.loads(discovery_path.read_text(encoding="utf-8"))
    client_run_id = discovery.get("clientRunId")
    assert isinstance(client_run_id, str) and client_run_id

    checkpoint = _checkpoint_for(output_dir, client_run_id)
    crawl_run_id = checkpoint.get("crawlRunId")
    assert crawl_run_id, "checkpoint must include crawlRunId for HTTP sink"

    discovered = totals_from_discovery_json(discovery)
    assert discovered >= 0

    api_status = build_ingestion_service().get_run(str(crawl_run_id))
    assert api_status.client_run_id == client_run_id
    assert api_status.received_count >= 0
