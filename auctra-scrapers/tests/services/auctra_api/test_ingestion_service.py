"""Issue #11: authenticated, idempotent ingestion client against mocked HTTP."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from unittest.mock import patch

import pytest

from ingestion.v1.envelope import (
    build_complete_request,
    build_fail_request,
    build_run_start_request,
)
from services.auctra_api import (
    ApiContractError,
    ApiEnvelopeError,
    ApiResponseError,
    ApiTransportError,
    IngestionService,
)
from tests.services.auctra_api.conftest import (
    CREDENTIAL,
    error_body,
    http_error,
    json_response,
    success_envelope,
)

CRAWL_RUN_ID = "00000000-0000-4000-8000-000000000001"
CLIENT_RUN_ID = "client-run-1"
STARTED_AT = datetime(2026, 8, 15, 8, 30, 0, tzinfo=timezone.utc)


def run_start_request() -> dict:
    return build_run_start_request(
        client_run_id=CLIENT_RUN_ID,
        mode="TARGETED",
        scope={"city": "Bengaluru", "bank": "Union Bank", "pageLimit": 10},
        started_at=STARTED_AT,
        scraper_version="test",
    )


def run_start_data() -> dict:
    return {
        "crawlRunId": CRAWL_RUN_ID,
        "clientRunId": CLIENT_RUN_ID,
        "contractVersion": "1.0",
        "status": "STARTED",
        "lastAcceptedSequence": 0,
        "limits": {"maxBatchRecords": 100, "maxBodyBytes": 1048576},
    }


@pytest.fixture
def batch_request(contracts_root) -> dict:
    """Canonical valid batch from the pinned API contract fixtures."""
    payload = json.loads(
        (contracts_root / "fixtures" / "batch.valid-single-record.json").read_text(
            encoding="utf-8"
        )
    )
    return {**payload, "batchId": f"{CLIENT_RUN_ID}:0001", "sequence": 1}


def batch_data(*, invalid: bool = False) -> dict:
    results = (
        [
            {
                "recordKey": "BAANKNET:BN124",
                "status": "INVALID",
                "errors": [
                    {
                        "code": "MISSING_REQUIRED_FIELD",
                        "path": "property.address.line1",
                        "message": "Required field is missing",
                    }
                ],
            }
        ]
        if invalid
        else []
    )
    return {
        "crawlRunId": CRAWL_RUN_ID,
        "batchId": f"{CLIENT_RUN_ID}:0001",
        "sequence": 1,
        "status": "ACCEPTED",
        "recordCount": 1,
        "validCount": 0 if invalid else 1,
        "invalidCount": 1 if invalid else 0,
        "results": results
        or [{"recordKey": "BAANKNET:BN123", "status": "VALID", "errors": []}],
    }


def run_status_data(status: str = "COMPLETED") -> dict:
    return {
        "crawlRunId": CRAWL_RUN_ID,
        "clientRunId": CLIENT_RUN_ID,
        "contractVersion": "1.0",
        "mode": "TARGETED",
        "status": status,
        "isComplete": False,
        "lastAcceptedSequence": 2,
        "receivedCount": 4,
        "validCount": 4,
        "invalidCount": 0,
    }


def service(api_config) -> IngestionService:
    return IngestionService.from_config(api_config)


@patch("utils.http_client.urlopen")
def test_start_run_sends_auth_and_idempotency_headers(mock_urlopen, api_config):
    mock_urlopen.return_value = json_response(201, success_envelope(run_start_data()))

    result = service(api_config).start_run(
        run_start_request(), idempotency_key=CLIENT_RUN_ID
    )

    assert result.crawl_run_id == CRAWL_RUN_ID
    assert result.limits.max_batch_records == 100
    assert result.created is True

    request = mock_urlopen.call_args[0][0]
    assert request.full_url.endswith("/api/v1/ingestion/runs")
    assert request.get_header("Authorization") == f"Bearer {CREDENTIAL}"
    assert request.get_header("Idempotency-key") == CLIENT_RUN_ID


@patch("utils.http_client.urlopen")
def test_start_run_treats_200_as_replay(mock_urlopen, api_config):
    mock_urlopen.return_value = json_response(200, success_envelope(run_start_data()))

    result = service(api_config).start_run(
        run_start_request(), idempotency_key=CLIENT_RUN_ID
    )

    assert result.created is False
    assert result.crawl_run_id == CRAWL_RUN_ID


@patch("utils.http_client.urlopen")
def test_submit_batch_reports_invalid_records(mock_urlopen, api_config, batch_request):
    mock_urlopen.return_value = json_response(
        201, success_envelope(batch_data(invalid=True))
    )

    batch = batch_request
    batch["records"][0]["recordKey"] = "BAANKNET:BN124"
    result = service(api_config).submit_batch(
        CRAWL_RUN_ID, batch, idempotency_key=batch["batchId"]
    )

    assert result.status == "ACCEPTED"
    assert result.invalid_count == 1
    assert result.invalid_record_keys == ["BAANKNET:BN124"]

    request = mock_urlopen.call_args[0][0]
    assert request.full_url.endswith(f"/runs/{CRAWL_RUN_ID}/batches")
    assert request.get_header("Idempotency-key") == batch["batchId"]


@patch("utils.http_client.urlopen")
def test_complete_and_fail_run_return_status(mock_urlopen, api_config):
    mock_urlopen.side_effect = [
        json_response(200, success_envelope(run_status_data("COMPLETED"))),
        json_response(200, success_envelope(run_status_data("FAILED"))),
    ]
    client = service(api_config)

    completed = client.complete_run(
        CRAWL_RUN_ID,
        build_complete_request(
            ended_at=STARTED_AT,
            last_sequence=2,
            discovered_count=4,
            submitted_record_count=4,
            locally_rejected_count=0,
            is_complete=False,
        ),
        idempotency_key=f"{CLIENT_RUN_ID}:complete",
    )
    failed = client.fail_run(
        CRAWL_RUN_ID,
        build_fail_request(
            ended_at=STARTED_AT,
            last_attempted_sequence=3,
            last_acknowledged_sequence=2,
            code="SOURCE_RETRY_EXHAUSTED",
            message="Safe summary",
            retryable=False,
        ),
        idempotency_key=f"{CLIENT_RUN_ID}:fail",
    )

    assert completed.status == "COMPLETED"
    assert completed.last_accepted_sequence == 2
    assert failed.status == "FAILED"


@patch("utils.http_client.urlopen")
def test_get_run_uses_status_endpoint(mock_urlopen, api_config):
    mock_urlopen.return_value = json_response(
        200, success_envelope(run_status_data("RECEIVING"))
    )

    status = service(api_config).get_run(CRAWL_RUN_ID)

    assert status.status == "RECEIVING"
    assert status.received_count == 4
    assert mock_urlopen.call_args[0][0].full_url.endswith(f"/runs/{CRAWL_RUN_ID}")


@patch("utils.http_client.urlopen")
def test_unauthorized_maps_to_envelope_error_without_leaking_secret(
    mock_urlopen, api_config
):
    mock_urlopen.side_effect = http_error(
        401, error_body("UNAUTHORIZED", "Invalid scraper credential")
    )

    with pytest.raises(ApiEnvelopeError) as exc_info:
        service(api_config).start_run(
            run_start_request(), idempotency_key=CLIENT_RUN_ID
        )

    error = exc_info.value
    assert error.code == "UNAUTHORIZED"
    assert error.retryable is False
    assert error.status_code == 401
    assert error.request_id == "req-err"
    assert CREDENTIAL not in str(error)


@patch("utils.http_client.urlopen")
def test_idempotency_conflict_is_not_retryable(mock_urlopen, api_config, batch_request):
    mock_urlopen.side_effect = http_error(
        409, error_body("IDEMPOTENCY_KEY_REUSED", "Key reused with a different body")
    )

    with pytest.raises(ApiEnvelopeError) as exc_info:
        service(api_config).submit_batch(
            CRAWL_RUN_ID, batch_request, idempotency_key=batch_request["batchId"]
        )

    assert exc_info.value.code == "IDEMPOTENCY_KEY_REUSED"
    assert exc_info.value.retryable is False


@patch("utils.http_client.urlopen")
def test_server_error_without_envelope_maps_to_retryable_transport_error(
    mock_urlopen, api_config
):
    mock_urlopen.side_effect = http_error(503, "<html>gateway</html>")

    with pytest.raises(ApiTransportError) as exc_info:
        service(api_config).get_run(CRAWL_RUN_ID)

    assert exc_info.value.retryable is True
    assert exc_info.value.status_code == 503


@patch("utils.http_client.urlopen")
def test_malformed_envelope_raises_response_error(mock_urlopen, api_config):
    mock_urlopen.return_value = json_response(200, b'{"unexpected": true}')

    with pytest.raises(ApiResponseError):
        service(api_config).get_run(CRAWL_RUN_ID)


@patch("utils.http_client.urlopen")
def test_response_failing_pinned_schema_raises_contract_error(mock_urlopen, api_config):
    broken = run_start_data()
    broken["status"] = "NOT_A_CONTRACT_STATUS"
    mock_urlopen.return_value = json_response(201, success_envelope(broken))

    with pytest.raises(ApiContractError):
        service(api_config).start_run(
            run_start_request(), idempotency_key=CLIENT_RUN_ID
        )


@patch("utils.http_client.urlopen")
def test_invalid_request_is_rejected_before_any_http_call(mock_urlopen, api_config):
    with pytest.raises(ValueError, match="batch.request"):
        service(api_config).submit_batch(
            CRAWL_RUN_ID,
            {"contractVersion": "1.0", "sequence": 0},
            idempotency_key="key-1",
        )

    assert mock_urlopen.call_count == 0


def test_empty_idempotency_key_is_rejected(api_config):
    with pytest.raises(ValueError, match="idempotency_key"):
        service(api_config).start_run(run_start_request(), idempotency_key="  ")
