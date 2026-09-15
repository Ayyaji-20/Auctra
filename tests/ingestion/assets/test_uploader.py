"""Tests for ingestion asset upload orchestration."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from ingestion.assets import RecordAssetUploader
from models.auction import Address, AuctionSubmission, DocumentRef, PropertySubmission
from scrapers.base.exceptions import ScrapeError
from services.auctra_api import AssetCompleteResult
from tests.ingestion.assets.conftest import pending_mint_result, reused_mint_result
from utils.checksum import sha256_hex

CRAWL_RUN_ID = "00000000-0000-4000-8000-000000000099"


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
        pending_mint_result(
            asset_id="00000000-0000-4000-8000-000000000001",
            storage_bucket="auctra-ingestion",
            storage_key="ingestion/baanknet/run/documents/notice.pdf",
            content_type="application/pdf",
        ),
        pending_mint_result(
            asset_id="00000000-0000-4000-8000-000000000002",
            storage_bucket="auctra-ingestion",
            storage_key="ingestion/baanknet/run/snapshots/source-snapshot.json",
            content_type="application/json",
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
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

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

    record_key = "BAANKNET:295517"
    mint_calls = service.mint_asset_upload_url.call_args_list
    assert mint_calls[0].kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:{record_key}:DOCUMENT:notice.pdf"
    )
    assert mint_calls[1].kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:{record_key}:SOURCE_SNAPSHOT:source-snapshot.json"
    )

    complete_calls = service.complete_asset_upload.call_args_list
    assert complete_calls[0].kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:complete:00000000-0000-4000-8000-000000000001"
    )
    assert complete_calls[1].kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:complete:00000000-0000-4000-8000-000000000002"
    )


def test_upload_record_assets_rejects_oversized_document(auction_with_document):
    service = MagicMock()
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)
    huge = b"x" * (26_214_400 + 1)

    with patch("ingestion.assets.uploader.download_bytes", return_value=huge):
        with pytest.raises(ScrapeError, match="byte limit"):
            uploader.upload_record_assets(
                auction_with_document,
                record_key="BAANKNET:295517",
            )


def test_upload_record_assets_skips_mp4_but_keeps_other_files():
    jpg_bytes = b"jpeg-bytes"
    service = MagicMock()
    service.mint_asset_upload_url.return_value = pending_mint_result(
        asset_id="00000000-0000-4000-8000-000000000011",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/baanknet/run/photos/648523.jpg",
        content_type="image/jpeg",
    )
    service.complete_asset_upload.return_value = AssetCompleteResult(
        asset_id="00000000-0000-4000-8000-000000000011",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/baanknet/run/photos/648523.jpg",
        status="COMPLETED",
        byte_size=len(jpg_bytes),
        checksum_sha256=sha256_hex(jpg_bytes),
        completed_at="2026-08-15T08:31:00Z",
    )
    auction = AuctionSubmission(
        source_name="BAANKNET",
        external_id="297176",
        bank_name="Bank of Maharashtra",
        property=PropertySubmission(
            property_type="OTHER",
            address=Address(line1="Test", city="Bengaluru", state="KA"),
        ),
        source_url="https://baanknet.com/property/297176",
    )
    auction.documents = [
        DocumentRef(
            document_type="PHOTO",
            source_url="https://cdn.example.com/648636.mp4",
            original_filename="648636.mp4",
            mime_type="video/mp4",
        ),
        DocumentRef(
            document_type="PHOTO",
            source_url="https://cdn.example.com/648523.jpg",
            original_filename="648523.jpg",
            mime_type="image/jpeg",
        ),
    ]
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

    with patch(
        "ingestion.assets.uploader.download_bytes",
        return_value=jpg_bytes,
    ) as download, patch("ingestion.assets.uploader.put_bytes", return_value=200):
        result = uploader.upload_record_assets(
            auction,
            record_key="BAANKNET:297176",
        )

    assert len(result.documents) == 1
    assert result.documents[0].original_filename == "648523.jpg"
    assert result.documents[0].storage is not None
    download.assert_called_once()
    assert service.mint_asset_upload_url.call_count == 1


def test_upload_record_assets_reuses_completed_asset_without_put_or_complete(
    auction_with_document,
):
    pdf_bytes = b"pdf!!"
    checksum = sha256_hex(pdf_bytes)
    service = MagicMock()
    service.mint_asset_upload_url.return_value = reused_mint_result(
        asset_id="00000000-0000-4000-8000-000000000001",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/baanknet/BAANKNET__230549/documents/notice.pdf",
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

    with patch(
        "ingestion.assets.uploader.download_bytes",
        return_value=pdf_bytes,
    ), patch("ingestion.assets.uploader.put_bytes", return_value=200) as put:
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:230549",
        )

    storage = result.documents[0].storage
    assert storage is not None
    assert storage.storage_key == (
        "ingestion/baanknet/BAANKNET__230549/documents/notice.pdf"
    )
    assert storage.checksum_sha256 == checksum
    assert storage.byte_size == len(pdf_bytes)
    put.assert_not_called()
    service.complete_asset_upload.assert_not_called()
