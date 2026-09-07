"""Tests for ingestion asset upload orchestration."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from ingestion.assets import RecordAssetUploader
from models.auction import Address, AuctionSubmission, DocumentRef, PropertySubmission
from scrapers.base.exceptions import ScrapeError
from services.auctra_api import AssetCompleteResult, AssetUploadUrlResult
from utils.checksum import sha256_hex


@pytest.fixture
def auction_with_document() -> AuctionSubmission:
    auction = AuctionSubmission(
        source_name="BAANKNET",
        external_id="295517",
        bank_name="Union Bank of India",
        property=PropertySubmission(
            property_type="OTHER",
            address=Address(line1="Test", city="Bengaluru", state="KA"),
        ),
        source_url="https://baanknet.com/property/295517",
    )
    auction.documents = [
        DocumentRef(
            document_type="NOTICE",
            source_url="https://cdn.example.com/notice.pdf",
            original_filename="notice.pdf",
            mime_type="application/pdf",
        )
    ]
    return auction


def test_upload_record_assets_mints_puts_and_completes(auction_with_document):
    pdf_bytes = b"pdf!!"
    snapshot_bytes = b'{"propertyDetailId":"295517","listing":{"id":1}}'
    service = MagicMock()
    service.mint_asset_upload_url.side_effect = [
        AssetUploadUrlResult(
            asset_id="00000000-0000-4000-8000-000000000001",
            storage_bucket="auctra-ingestion",
            storage_key="ingestion/baanknet/run/documents/notice.pdf",
            upload_url="https://s3.example.com/upload",
            upload_method="PUT",
            upload_headers={"Content-Type": "application/pdf"},
            expires_at="2026-08-15T08:45:00Z",
            created=True,
        ),
        AssetUploadUrlResult(
            asset_id="00000000-0000-4000-8000-000000000002",
            storage_bucket="auctra-ingestion",
            storage_key="ingestion/baanknet/run/snapshots/source-snapshot.json",
            upload_url="https://s3.example.com/upload",
            upload_method="PUT",
            upload_headers={"Content-Type": "application/json"},
            expires_at="2026-08-15T08:45:00Z",
            created=True,
        ),
    ]
    service.complete_asset_upload.side_effect = [
        AssetCompleteResult(
            asset_id="00000000-0000-4000-8000-000000000001",
            storage_bucket="auctra-ingestion",
            storage_key="ingestion/baanknet/run/documents/notice.pdf",
            status="COMPLETED",
            byte_size=len(pdf_bytes),
            checksum_sha256=sha256_hex(pdf_bytes),
            completed_at="2026-08-15T08:31:00Z",
        ),
        AssetCompleteResult(
            asset_id="00000000-0000-4000-8000-000000000002",
            storage_bucket="auctra-ingestion",
            storage_key="ingestion/baanknet/run/snapshots/source-snapshot.json",
            status="COMPLETED",
            byte_size=len(snapshot_bytes),
            checksum_sha256=sha256_hex(snapshot_bytes),
            completed_at="2026-08-15T08:31:01Z",
        ),
    ]
    uploader = RecordAssetUploader(
        service,
        "00000000-0000-4000-8000-000000000099",
    )

    with patch(
        "ingestion.assets.uploader.download_bytes",
        return_value=pdf_bytes,
    ), patch("ingestion.assets.uploader.put_bytes", return_value=200):
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:295517",
            snapshot_body=snapshot_bytes,
        )

    assert result.documents[0].storage is not None
    assert result.documents[0].storage.storage_bucket == "auctra-ingestion"
    assert result.source_snapshot is not None
    assert service.mint_asset_upload_url.call_count == 2
    assert service.complete_asset_upload.call_count == 2

    crawl_run_id = "00000000-0000-4000-8000-000000000099"
    record_key = "BAANKNET:295517"
    mint_calls = service.mint_asset_upload_url.call_args_list
    assert mint_calls[0].kwargs["idempotency_key"] == (
        f"{crawl_run_id}:{record_key}:DOCUMENT:notice.pdf"
    )
    assert mint_calls[1].kwargs["idempotency_key"] == (
        f"{crawl_run_id}:{record_key}:SOURCE_SNAPSHOT:source-snapshot.json"
    )

    complete_calls = service.complete_asset_upload.call_args_list
    assert complete_calls[0].kwargs["idempotency_key"] == (
        f"{crawl_run_id}:complete:00000000-0000-4000-8000-000000000001"
    )
    assert complete_calls[1].kwargs["idempotency_key"] == (
        f"{crawl_run_id}:complete:00000000-0000-4000-8000-000000000002"
    )


def test_upload_record_assets_rejects_oversized_document(auction_with_document):
    service = MagicMock()
    uploader = RecordAssetUploader(
        service,
        "00000000-0000-4000-8000-000000000099",
    )
    huge = b"x" * (26_214_400 + 1)

    with patch("ingestion.assets.uploader.download_bytes", return_value=huge):
        with pytest.raises(ScrapeError, match="byte limit"):
            uploader.upload_record_assets(
                auction_with_document,
                record_key="BAANKNET:295517",
            )
