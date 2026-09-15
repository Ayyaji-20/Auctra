"""Tests for IngestionService asset endpoints."""

from __future__ import annotations

from unittest.mock import patch

from services.auctra_api import IngestionService
from tests.services.auctra_api.conftest import json_response, success_envelope


def test_mint_asset_upload_url_validates_and_parses(api_config):
    service = IngestionService.from_config(api_config)
    request = {
        "assetKind": "DOCUMENT",
        "crawlRunId": "00000000-0000-4000-8000-000000000001",
        "recordKey": "BAANKNET:295517",
        "originalFilename": "notice.pdf",
        "mimeType": "application/pdf",
        "byteSize": 128,
        "checksumSha256": "a" * 64,
    }
    response_body = success_envelope(
        {
            "assetId": "00000000-0000-4000-8000-000000000002",
            "storageBucket": "auctra-ingestion",
            "storageKey": "ingestion/baanknet/run/notice.pdf",
            "uploadRequired": True,
            "uploadUrl": "https://s3.example.com/upload",
            "uploadMethod": "PUT",
            "uploadHeaders": {"Content-Type": "application/pdf"},
            "expiresAt": "2026-08-15T08:45:00Z",
            "status": "PENDING",
        }
    )

    with patch(
        "utils.http_client.urlopen",
        return_value=json_response(201, response_body),
    ):
        result = service.mint_asset_upload_url(
            request,
            idempotency_key="00000000-0000-4000-8000-000000000003",
        )

    assert result.asset_id.endswith("0002")
    assert result.upload_required is True
    assert result.status == "PENDING"
    assert result.upload_headers is not None
    assert result.upload_headers["Content-Type"] == "application/pdf"


def test_mint_asset_upload_url_parses_reuse_response(api_config):
    service = IngestionService.from_config(api_config)
    request = {
        "assetKind": "DOCUMENT",
        "crawlRunId": "00000000-0000-4000-8000-000000000001",
        "recordKey": "BAANKNET:230549",
        "originalFilename": "notice.pdf",
        "mimeType": "application/pdf",
        "byteSize": 128,
        "checksumSha256": "a" * 64,
    }
    response_body = success_envelope(
        {
            "assetId": "00000000-0000-4000-8000-000000000002",
            "storageBucket": "auctra-ingestion",
            "storageKey": "ingestion/baanknet/BAANKNET__230549/documents/notice.pdf",
            "uploadRequired": False,
            "uploadUrl": None,
            "uploadMethod": None,
            "uploadHeaders": None,
            "expiresAt": None,
            "status": "COMPLETED",
        }
    )

    with patch(
        "utils.http_client.urlopen",
        return_value=json_response(200, response_body),
    ):
        result = service.mint_asset_upload_url(
            request,
            idempotency_key="00000000-0000-4000-8000-000000000003",
        )

    assert result.upload_required is False
    assert result.status == "COMPLETED"
    assert result.upload_url is None
    assert result.upload_headers is None
    assert result.created is False


def test_complete_asset_upload_validates_and_parses(api_config):
    service = IngestionService.from_config(api_config)
    request = {
        "assetId": "00000000-0000-4000-8000-000000000002",
        "byteSize": 128,
        "checksumSha256": "b" * 64,
    }
    response_body = success_envelope(
        {
            "assetId": "00000000-0000-4000-8000-000000000002",
            "storageBucket": "auctra-ingestion",
            "storageKey": "ingestion/baanknet/run/notice.pdf",
            "status": "COMPLETED",
            "byteSize": 128,
            "checksumSha256": "b" * 64,
            "completedAt": "2026-08-15T08:31:00Z",
        }
    )

    with patch(
        "utils.http_client.urlopen",
        return_value=json_response(200, response_body),
    ):
        result = service.complete_asset_upload(
            request,
            idempotency_key="00000000-0000-4000-8000-000000000004",
        )

    assert result.status == "COMPLETED"
