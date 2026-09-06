"""Opt-in smoke test against a live Auctra API.

Skipped unless both are exported before pytest starts:

    AUCTRA_API_BASE_URL=http://localhost:3000
    BAANK_NET_SCRAPER_CREDENTIAL=ak_<keyId>.<secret>

Run with: pytest -m integration
"""

from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest

from ingestion.v1.envelope import build_run_start_request
from ingestion.v1.paths import api_contracts_root
from services.auctra_api import ApiClientConfig, IngestionService

# Read at import time: the env isolation fixture clears these before tests run.
BASE_URL = os.environ.get("AUCTRA_API_BASE_URL")
CREDENTIAL = os.environ.get("BAANK_NET_SCRAPER_CREDENTIAL")

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        not BASE_URL or not CREDENTIAL,
        reason="set AUCTRA_API_BASE_URL and BAANK_NET_SCRAPER_CREDENTIAL to run",
    ),
]


@pytest.fixture(scope="module")
def service() -> IngestionService:
    return IngestionService.from_config(
        ApiClientConfig(base_url=BASE_URL or "", credential=CREDENTIAL or "", retries=1)
    )


@pytest.fixture(scope="module")
def contract_batch() -> dict:
    fixture = api_contracts_root() / "fixtures" / "batch.valid-single-record.json"
    if not fixture.is_file():
        pytest.skip("API contract fixtures not found; set AUCTRA_API_CONTRACTS")
    return json.loads(Path(fixture).read_text(encoding="utf-8"))


def test_credential_is_accepted(service):
    principal = service.whoami()

    assert principal.get("scraperId")
    assert principal.get("sourceId")
    assert principal.get("status") in {"ACTIVE", "DISABLED"}
    assert int(principal.get("scheduleIntervalSeconds", 86400)) > 0
    permissions = principal.get("permissions")
    assert isinstance(permissions, list)
    assert "ingestion:read" in permissions


def test_me_parses_as_runtime_policy(service):
    from scrapers.base.runtime_config import parse_runtime_config

    runtime = parse_runtime_config(service.whoami())
    assert runtime.status
    assert runtime.schedule_interval_seconds > 0


def test_run_start_and_batch_submission_are_idempotent(service, contract_batch):
    client_run_id = f"pytest-{uuid.uuid4()}"
    request = build_run_start_request(
        client_run_id=client_run_id,
        mode="DEVELOPMENT",
        scope={"city": "Bengaluru", "bank": "Union Bank", "pageLimit": 1},
        started_at=datetime.now(timezone.utc).replace(microsecond=0),
        scraper_version="pytest-integration",
    )

    started = service.start_run(request, idempotency_key=client_run_id)
    assert started.created is True

    replayed = service.start_run(request, idempotency_key=client_run_id)
    assert replayed.created is False
    assert replayed.crawl_run_id == started.crawl_run_id

    batch = {**contract_batch, "batchId": f"{client_run_id}:0001", "sequence": 1}
    accepted = service.submit_batch(
        started.crawl_run_id, batch, idempotency_key=batch["batchId"]
    )
    assert accepted.status == "ACCEPTED"
    assert accepted.created is True

    replayed_batch = service.submit_batch(
        started.crawl_run_id, batch, idempotency_key=batch["batchId"]
    )
    assert replayed_batch.created is False
    assert replayed_batch.sequence == accepted.sequence

    status = service.get_run(started.crawl_run_id)
    assert status.crawl_run_id == started.crawl_run_id
    assert status.last_accepted_sequence == 1
    assert status.received_count == 1


def test_get_run_reflects_accepted_sequence(service, contract_batch):
    client_run_id = f"pytest-{uuid.uuid4()}"
    request = build_run_start_request(
        client_run_id=client_run_id,
        mode="DEVELOPMENT",
        scope={"city": "Bengaluru", "bank": "Union Bank", "pageLimit": 1},
        started_at=datetime.now(timezone.utc).replace(microsecond=0),
        scraper_version="pytest-integration",
    )
    started = service.start_run(request, idempotency_key=client_run_id)
    batch = {**contract_batch, "batchId": f"{client_run_id}:0001", "sequence": 1}
    service.submit_batch(started.crawl_run_id, batch, idempotency_key=batch["batchId"])

    status = service.get_run(started.crawl_run_id)
    assert status.last_accepted_sequence == 1
    assert status.received_count == 1
    assert status.valid_count == 1
    assert status.invalid_count == 0
