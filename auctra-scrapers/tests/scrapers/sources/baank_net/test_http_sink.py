"""Issue #11: crawl wiring for INGESTION_SINK=http (run start, limits, checkpoint)."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.checkpoint_store import LocalFileCheckpointStore
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    LocalOnlySink,
    load_fixture,
    make_settings,
    make_source_config,
)
from tests.services.auctra_api.conftest import (
    BASE_URL,
    CREDENTIAL,
    error_body,
    http_error,
    json_response,
    success_envelope,
)

CRAWL_RUN_ID = "00000000-0000-4000-8000-0000000000ff"


@pytest.fixture(autouse=True)
def _baank_net_scraper_credential(monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest):
    if request.node.name == "test_missing_credential_reports_env_var":
        monkeypatch.delenv("BAANK_NET_SCRAPER_CREDENTIAL", raising=False)
        return
    monkeypatch.setenv("BAANK_NET_SCRAPER_CREDENTIAL", CREDENTIAL)


def _http_settings(tmp_path, **overrides) -> Settings:
    defaults = {
        "ingestion_batch_size": 1,
        "ingestion_sink": "http",
        "auctra_api_base_url": BASE_URL,
        "scraper_version": "test-sha",
        "ingestion_batch_output_dir": str(tmp_path / "batches"),
        "ingestion_checkpoint_dir": str(tmp_path / "checkpoints"),
    }
    return make_settings(**{**defaults, **overrides})


def _http_source_config(**overrides) -> BaankNetConfig:
    defaults = {
        "page_size": 2,
        "max_pages": 1,
    }
    return make_source_config(**{**defaults, **overrides})


def _make_http_scraper(tmp_path, *, app_overrides=None, source_overrides=None) -> BaankNetScraper:
    source_options = {
        "output_dir": str(tmp_path / "baank_net"),
        **(source_overrides or {}),
    }
    return BaankNetScraper(
        _http_settings(tmp_path, **(app_overrides or {})),
        source_config=_http_source_config(**source_options),
    )


def _run_start_envelope(
    request,
    *,
    max_records: int = 100,
    last_accepted: int = 0,
) -> bytes:
    # Mirror the API: the run start response echoes the client run id it was sent.
    sent = json.loads(request.data.decode("utf-8"))
    return success_envelope(
        {
            "crawlRunId": CRAWL_RUN_ID,
            "clientRunId": sent["clientRunId"],
            "contractVersion": "1.0",
            "status": "STARTED",
            "lastAcceptedSequence": last_accepted,
            "limits": {"maxBatchRecords": max_records, "maxBodyBytes": 1048576},
        }
    )


def _batch_envelope(batch: dict) -> bytes:
    sequence = batch["sequence"]
    return success_envelope(
        {
            "crawlRunId": CRAWL_RUN_ID,
            "batchId": batch["batchId"],
            "sequence": sequence,
            "status": "ACCEPTED",
            "recordCount": 1,
            "validCount": 1,
            "invalidCount": 0,
            "results": [{
                "recordKey": batch["records"][0]["recordKey"],
                "status": "VALID",
                "errors": [],
            }],
        }
    )


def _complete_envelope(*, is_complete: bool = False) -> bytes:
    return success_envelope(
        {
            "crawlRunId": CRAWL_RUN_ID,
            "clientRunId": "ignored-by-test",
            "contractVersion": "1.0",
            "mode": "TARGETED",
            "status": "COMPLETED",
            "isComplete": is_complete,
            "lastAcceptedSequence": 2,
            "receivedCount": 2,
            "validCount": 2,
            "invalidCount": 0,
        }
    )


def _asset_upload_url_envelope() -> bytes:
    return success_envelope(
        {
            "assetId": "00000000-0000-4000-8000-000000000011",
            "storageBucket": "auctra-ingestion",
            "storageKey": "ingestion/baanknet/test/asset.bin",
            "uploadRequired": True,
            "uploadUrl": "http://localhost:9000/auctra-ingestion/test/asset.bin",
            "uploadMethod": "PUT",
            "uploadHeaders": {"Content-Type": "application/octet-stream"},
            "expiresAt": "2026-08-15T08:45:00Z",
            "status": "PENDING",
        }
    )


def _asset_complete_envelope() -> bytes:
    return success_envelope(
        {
            "assetId": "00000000-0000-4000-8000-000000000011",
            "storageBucket": "auctra-ingestion",
            "storageKey": "ingestion/baanknet/test/asset.bin",
            "status": "COMPLETED",
            "byteSize": 4,
            "checksumSha256": "b" * 64,
            "completedAt": "2026-08-15T08:31:00Z",
        }
    )


@pytest.mark.parametrize("confirmed", [True, False])
def test_http_sink_run_submits_batches_and_records_crawl_run_id(tmp_path, confirmed):
    scraper = _make_http_scraper(tmp_path)
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()
    calls: list[str] = []

    def urlopen_side_effect(request, *_args, **_kwargs):
        url = request.full_url
        calls.append(f"{request.method} {url}")
        # Listing goes to baanknet.com; ingestion calls go to the API base url.
        if "baanknet.com" in url or "cdn." in url:
            if request.method == "PUT":
                return json_response(200, b"")
            return json_response(200, page1)
        if url.endswith("/runs"):
            return json_response(201, _run_start_envelope(request))
        if url.endswith("/assets/uploadUrl"):
            return json_response(201, _asset_upload_url_envelope())
        if url.endswith("/assets/complete"):
            return json_response(200, _asset_complete_envelope())
        if url.endswith("/batches"):
            return json_response(201, _batch_envelope(json.loads(request.data)))
        if url.endswith("/complete"):
            if not confirmed:
                raise http_error(400, error_body("INVALID_REQUEST_BODY", "completion rejected"))
            return json_response(200, _complete_envelope(is_complete=False))
        if url.startswith("http://localhost:9000/"):
            return json_response(200, b"")
        raise AssertionError(f"unexpected request url: {url}")

    with patch("utils.http_client.urlopen", side_effect=urlopen_side_effect), patch(
        "utils.binary_http.urlopen",
        side_effect=urlopen_side_effect,
    ):
        scraper.scrape()

    ingestion_calls = [call for call in calls if BASE_URL in call]
    assert ingestion_calls[0] == f"POST {BASE_URL}/api/v1/ingestion/runs"
    assert (
        ingestion_calls.count(
            f"POST {BASE_URL}/api/v1/ingestion/assets/uploadUrl"
        )
        == 2
    )
    assert (
        ingestion_calls.count(
            f"POST {BASE_URL}/api/v1/ingestion/assets/complete"
        )
        == 2
    )
    assert ingestion_calls.count(
        f"POST {BASE_URL}/api/v1/ingestion/runs/{CRAWL_RUN_ID}/batches"
    ) == 2
    assert ingestion_calls[-1] == (
        f"POST {BASE_URL}/api/v1/ingestion/runs/{CRAWL_RUN_ID}/complete"
    )
    assert scraper.last_crawl_run_id == CRAWL_RUN_ID
    assert scraper.last_batch_run is not None
    checkpoint = store.load(scraper.last_batch_run.client_run_id)
    assert checkpoint is not None
    assert checkpoint.status == ("completed" if confirmed else "active")
    assert (scraper.checkpoint_dir / f"{checkpoint.client_run_id}.complete_req.json").is_file()
    if not confirmed:
        assert scraper.last_batch_run.error == "Run completion is unconfirmed; retry from checkpoint"


class _FakeServerBoundSink:
    """Minimal ServerBoundSink used to exercise batch size negotiation."""

    def __init__(self, max_batch_records: int) -> None:
        self._max_batch_records = max_batch_records

    @property
    def crawl_run_id(self) -> str:
        return CRAWL_RUN_ID

    @property
    def max_batch_records(self) -> int:
        return self._max_batch_records

    @property
    def server_last_accepted_sequence(self) -> int:
        return 0

    @property
    def max_body_bytes(self) -> int:
        return 1_048_576


@pytest.mark.parametrize(
    ("configured", "server_limit", "expected"),
    [(50, 20, 20), (10, 100, 10), (100, 100, 100)],
)
def test_effective_batch_size_takes_the_stricter_limit(
    tmp_path, configured, server_limit, expected
):
    scraper = _make_http_scraper(tmp_path, app_overrides={"ingestion_batch_size": configured})

    assert (
        scraper._effective_batch_size(_FakeServerBoundSink(server_limit)) == expected
    )


def test_effective_batch_size_ignores_local_sink(tmp_path):
    scraper = _make_http_scraper(tmp_path, app_overrides={"ingestion_batch_size": 7})

    assert scraper._effective_batch_size(LocalOnlySink()) == 7


def test_run_start_failure_keeps_checkpoint_and_raises_scrape_error(tmp_path):
    scraper = _make_http_scraper(tmp_path)
    store = LocalFileCheckpointStore(scraper.checkpoint_dir)

    with patch(
        "utils.http_client.urlopen",
        side_effect=http_error(401, error_body("UNAUTHORIZED", "Invalid credential")),
    ):
        with pytest.raises(ScrapeError, match="Cannot open ingestion batch sink"):
            scraper.scrape()

    assert scraper.last_checkpoint is not None
    checkpoint = store.load(scraper.last_checkpoint.client_run_id)
    assert checkpoint is not None
    assert checkpoint.status == "active"


def test_missing_credential_reports_env_var(tmp_path):
    scraper = _make_http_scraper(tmp_path)

    with pytest.raises(ScrapeError, match="BAANK_NET_SCRAPER_CREDENTIAL"):
        scraper.scrape()


def test_batch_handoff_failure_does_not_complete_run(tmp_path):
    scraper = _make_http_scraper(
        tmp_path,
        app_overrides={
            "ingestion_handoff_max_attempts": 1,
            "ingestion_handoff_base_delay_seconds": 0.001,
            "ingestion_handoff_max_delay_seconds": 0.001,
        },
    )
    page1 = json.dumps(load_fixture("listing_page1_envelope.json")).encode()

    def urlopen_side_effect(request, *_args, **_kwargs):
        url = request.full_url
        if "baanknet.com" in url or "cdn." in url:
            if request.method == "PUT":
                return json_response(200, b"")
            return json_response(200, page1)
        if url.endswith("/runs"):
            return json_response(201, _run_start_envelope(request))
        if url.endswith("/assets/uploadUrl"):
            return json_response(201, _asset_upload_url_envelope())
        if url.endswith("/assets/complete"):
            return json_response(200, _asset_complete_envelope())
        if url.endswith("/batches"):
            raise http_error(503, error_body("DEPENDENCY_UNAVAILABLE", "down", retryable=True))
        if url.endswith("/complete"):
            raise AssertionError("complete_run must not be called after handoff failure")
        if url.startswith("http://localhost:9000/"):
            return json_response(200, b"")
        raise AssertionError(f"unexpected request url: {url}")

    with patch("utils.http_client.urlopen", side_effect=urlopen_side_effect), patch(
        "utils.binary_http.urlopen",
        side_effect=urlopen_side_effect,
    ):
        with pytest.raises(ScrapeError):
            scraper.scrape()
