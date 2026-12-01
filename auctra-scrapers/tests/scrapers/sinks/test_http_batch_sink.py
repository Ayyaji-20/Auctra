"""Issue #11: HttpBatchSink submits contract-valid batches under a server crawl run."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from config.settings import Settings
from ingestion.v1.batching import BatchMeta, BatchRunSummary
from ingestion.v1.envelope import build_complete_request
from ingestion.v1.serializer import serialize_record
from scrapers.sinks.factory import RunStartSpec, create_batch_sink
from scrapers.sinks.http_batch import HttpBatchSink
from scrapers.sinks.local_json import LocalJsonBatchSink
from scrapers.sources.baank_net import BaankNetScraper
from services.auctra_api import ApiClientConfig, ApiEnvelopeError, ApiResponseError
from tests.services.auctra_api.conftest import (
    BASE_URL,
    CREDENTIAL,
    error_body,
    http_error,
    json_response,
    success_envelope,
)

CRAWL_RUN_ID = "00000000-0000-4000-8000-000000000001"
CLIENT_RUN_ID = "run-http"
OBSERVED_AT = datetime(2026, 8, 15, 8, 31, 0, tzinfo=timezone.utc)
STARTED_AT = datetime(2026, 8, 15, 8, 30, 0, tzinfo=timezone.utc)


def _run_start_data(
    last_accepted_sequence: int = 0,
    max_records: int = 100,
    client_run_id: str = CLIENT_RUN_ID,
) -> dict:
    return {
        "crawlRunId": CRAWL_RUN_ID,
        "clientRunId": client_run_id,
        "contractVersion": "1.0",
        "status": "STARTED",
        "lastAcceptedSequence": last_accepted_sequence,
        "limits": {"maxBatchRecords": max_records, "maxBodyBytes": 1048576},
    }


def _batch_accept_data(sequence: int = 1) -> dict:
    return {
        "crawlRunId": CRAWL_RUN_ID,
        "batchId": f"{CLIENT_RUN_ID}:{sequence:04d}",
        "sequence": sequence,
        "status": "ACCEPTED",
        "recordCount": 1,
        "validCount": 1,
        "invalidCount": 0,
        "results": [
            {"recordKey": "BAANKNET:293156", "status": "VALID", "errors": []}
        ],
    }


def _wire_record() -> dict:
    fixtures = Path(__file__).resolve().parents[2] / "fixtures" / "baanknet"
    body = json.loads((fixtures / "listing_normal.json").read_text(encoding="utf-8"))
    scraper = BaankNetScraper(Settings(scraper_request_delay_seconds=0.01, _env_file=None))
    hits = scraper._extract_properties(body)
    auction = scraper._try_map_item(hits[0])
    assert auction is not None
    return serialize_record(auction, observed_at=OBSERVED_AT)


def _batch(sequence: int = 1) -> dict:
    return {
        "contractVersion": "1.0",
        "batchId": f"{CLIENT_RUN_ID}:{sequence:04d}",
        "sequence": sequence,
        "records": [_wire_record()],
    }


def _meta(sequence: int = 1, *, client_run_id: str = CLIENT_RUN_ID) -> BatchMeta:
    batch_id = f"{CLIENT_RUN_ID}:{sequence:04d}"
    return BatchMeta(
        client_run_id=client_run_id,
        source_name="BAANKNET",
        scope={"city": "Bengaluru", "bank": "Union Bank"},
        sequence=sequence,
        record_count=1,
        idempotency_key=batch_id,
        batch_id=batch_id,
    )


def _api_config() -> ApiClientConfig:
    return ApiClientConfig(base_url=BASE_URL, credential=CREDENTIAL, retries=0)


def _run_start_request() -> dict:
    return {
        "contractVersion": "1.0",
        "clientRunId": CLIENT_RUN_ID,
        "mode": "TARGETED",
        "scope": {"city": "Bengaluru", "bank": "Union Bank"},
        "startedAt": "2026-08-15T08:30:00Z",
        "scraperVersion": "test",
    }


def _run_status_data(last_accepted_sequence: int = 0, status: str = "RECEIVING") -> dict:
    return {
        "crawlRunId": CRAWL_RUN_ID,
        "clientRunId": CLIENT_RUN_ID,
        "contractVersion": "1.0",
        "mode": "TARGETED",
        "status": status,
        "isComplete": False,
        "lastAcceptedSequence": last_accepted_sequence,
        "receivedCount": last_accepted_sequence,
        "validCount": last_accepted_sequence,
        "invalidCount": 0,
    }


@patch("utils.http_client.urlopen")
def test_start_run_replay_refreshes_last_accepted_sequence(mock_urlopen):
    mock_urlopen.side_effect = [
        json_response(200, success_envelope(_run_start_data(last_accepted_sequence=0))),
        json_response(200, success_envelope(_run_status_data(last_accepted_sequence=4))),
    ]

    sink = HttpBatchSink.start_run(
        _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
    )

    assert sink.server_last_accepted_sequence == 4
    assert sink.server_run_status == "RECEIVING"
    assert mock_urlopen.call_count == 2
    status_request = mock_urlopen.call_args_list[1][0][0]
    assert status_request.full_url.endswith(f"/runs/{CRAWL_RUN_ID}")


@patch("utils.http_client.urlopen")
def test_start_run_then_submit_batch(mock_urlopen):
    mock_urlopen.side_effect = [
        json_response(201, success_envelope(_run_start_data())),
        json_response(201, success_envelope(_batch_accept_data())),
    ]

    sink = HttpBatchSink.start_run(
        _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
    )
    result = sink.accept_batch(_batch(), meta=_meta())

    assert result.crawl_run_id == CRAWL_RUN_ID
    assert result.sequence == 1
    assert result.created is True
    assert result.is_replay is False
    assert result.valid_count == 1
    assert result.invalid_count == 0
    assert len(result.results) == 1
    assert result.results[0].record_key == "BAANKNET:293156"
    assert result.results[0].status == "VALID"
    assert sink.crawl_run_id == CRAWL_RUN_ID
    assert sink.max_batch_records == 100
    assert sink.server_last_accepted_sequence == 0
    assert len(sink.accepted_batches) == 1
    assert sink.accepted_batches[0].valid_count == 1


@patch("utils.http_client.urlopen")
def test_run_summary_is_logged_without_leaking_credentials(mock_urlopen, caplog):
    mock_urlopen.return_value = json_response(
        200, success_envelope(_run_start_data(last_accepted_sequence=4))
    )
    sink = HttpBatchSink.start_run(
        _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
    )

    with caplog.at_level("INFO"):
        sink.write_run_summary(
            BatchRunSummary(
                client_run_id=CLIENT_RUN_ID,
                source_name="BAANKNET",
                scope={"city": "Bengaluru"},
                batch_count=2,
                submitted_record_count=4,
                last_sequence=2,
                run_state="failed",
                error=f"Bearer {CREDENTIAL} rejected",
            )
        )

    logged = caplog.text
    assert CRAWL_RUN_ID in logged
    assert CREDENTIAL not in logged
    assert sink.server_last_accepted_sequence == 4


@patch("utils.http_client.urlopen")
def test_complete_run_posts_to_server(mock_urlopen):
    mock_urlopen.side_effect = [
        json_response(201, success_envelope(_run_start_data())),
        json_response(
            200,
            success_envelope(
                {
                    "crawlRunId": CRAWL_RUN_ID,
                    "clientRunId": CLIENT_RUN_ID,
                    "contractVersion": "1.0",
                    "mode": "TARGETED",
                    "status": "COMPLETED",
                    "isComplete": False,
                    "lastAcceptedSequence": 2,
                    "receivedCount": 2,
                    "validCount": 2,
                    "invalidCount": 0,
                }
            ),
        ),
    ]
    sink = HttpBatchSink.start_run(
        _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
    )

    sink.complete_run(
        build_complete_request(
            ended_at=STARTED_AT,
            last_sequence=2,
            discovered_count=2,
            submitted_record_count=2,
            locally_rejected_count=0,
            is_complete=False,
        ),
        idempotency_key=f"{CLIENT_RUN_ID}:complete",
    )

    request = mock_urlopen.call_args_list[-1][0][0]
    assert request.full_url.endswith(f"/runs/{CRAWL_RUN_ID}/complete")
    assert request.get_header("Idempotency-key") == f"{CLIENT_RUN_ID}:complete"


@patch("utils.http_client.urlopen")
def test_batch_from_a_different_run_is_rejected_before_submitting(mock_urlopen):
    mock_urlopen.return_value = json_response(
        201, success_envelope(_run_start_data())
    )
    sink = HttpBatchSink.start_run(
        _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
    )
    mock_urlopen.reset_mock()

    with pytest.raises(ValueError, match="clientRunId"):
        sink.accept_batch(_batch(), meta=_meta(client_run_id="other-run"))

    assert mock_urlopen.call_count == 0


@patch("utils.http_client.urlopen")
def test_start_run_surfaces_api_rejection(mock_urlopen):
    mock_urlopen.side_effect = http_error(
        403, error_body("SOURCE_NOT_ALLOWED", "Source not allowed")
    )

    with pytest.raises(ApiEnvelopeError, match="Source not allowed"):
        HttpBatchSink.start_run(
            _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
        )


@patch("utils.http_client.urlopen")
def test_start_run_rejects_response_for_a_different_client_run(mock_urlopen):
    mock_urlopen.return_value = json_response(
        201, success_envelope(_run_start_data(client_run_id="someone-elses-run"))
    )

    with pytest.raises(ApiResponseError, match="echoed clientRunId"):
        HttpBatchSink.start_run(
            _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
        )


def _settings(tmp_path, **overrides) -> Settings:
    return Settings(
        scraper_request_delay_seconds=0.01,
        ingestion_batch_output_dir=str(tmp_path / "batches"),
        _env_file=None,
        **overrides,
    )


def _run_start_spec() -> RunStartSpec:
    return RunStartSpec(
        mode="TARGETED",
        scope={"city": "Bengaluru", "bank": "Union Bank"},
        started_at=STARTED_AT,
        scraper_version="test",
    )


def test_factory_defaults_to_local_sink(tmp_path):
    sink = create_batch_sink(
        _settings(tmp_path),
        client_run_id=CLIENT_RUN_ID,
        scraper_name="baank_net",
        scraper_credential=None,
        run_start=_run_start_spec(),
    )

    assert isinstance(sink, LocalJsonBatchSink)


@patch("utils.http_client.urlopen")
def test_factory_builds_http_sink_and_starts_run(mock_urlopen, tmp_path):
    mock_urlopen.return_value = json_response(
        201, success_envelope(_run_start_data())
    )

    sink = create_batch_sink(
        _settings(
            tmp_path,
            ingestion_sink="http",
            auctra_api_base_url=BASE_URL,
        ),
        client_run_id=CLIENT_RUN_ID,
        scraper_name="baank_net",
        scraper_credential=CREDENTIAL,
        run_start=_run_start_spec(),
    )

    assert isinstance(sink, HttpBatchSink)
    assert sink.crawl_run_id == CRAWL_RUN_ID
    # Run start is keyed by the client run id so resumes replay the same request.
    assert mock_urlopen.call_args[0][0].get_header("Idempotency-key") == CLIENT_RUN_ID


@pytest.mark.parametrize(
    ("overrides", "match"),
    [
        ({}, "AUCTRA_API_BASE_URL"),
        ({"auctra_api_base_url": BASE_URL}, "BAANK_NET_SCRAPER_CREDENTIAL"),
    ],
)
def test_factory_reports_missing_http_configuration(tmp_path, overrides, match):
    settings = _settings(tmp_path, ingestion_sink="http", **overrides)

    with pytest.raises(ValueError, match=match):
        create_batch_sink(
            settings,
            client_run_id=CLIENT_RUN_ID,
            scraper_name="baank_net",
            scraper_credential=None,
            run_start=_run_start_spec(),
        )


@patch("utils.http_client.urlopen")
def test_start_run_replay_reports_the_live_run_status(mock_urlopen):
    mock_urlopen.side_effect = [
        json_response(200, success_envelope(_run_start_data(last_accepted_sequence=0))),
        json_response(200, success_envelope(_run_status_data(status="COMPLETED"))),
    ]

    sink = HttpBatchSink.start_run(
        _api_config(), _run_start_request(), idempotency_key=CLIENT_RUN_ID
    )

    assert sink.server_run_status == "COMPLETED"
