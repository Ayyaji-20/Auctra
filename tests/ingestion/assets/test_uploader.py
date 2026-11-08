"""Tests for ingestion asset upload orchestration."""

from __future__ import annotations

import copy

from unittest.mock import MagicMock, patch

import pytest

from ingestion.assets import RecordAssetUploader
from ingestion.v1.hashes import listing_hash
from models.auction import Address, AuctionSubmission, DocumentRef, PropertySubmission
from scrapers.base.exceptions import ScrapeError
from services.auctra_api import AssetCompleteResult
from services.auctra_api.models import AssetLookupFileResult, AssetLookupResult
from tests.ingestion.assets.conftest import pending_mint_result, reused_mint_result
from utils.binary_http import HeadEtagResult
from utils.checksum import sha256_hex
from utils.http_client import HttpError

CRAWL_RUN_ID = "00000000-0000-4000-8000-000000000099"


@pytest.fixture(autouse=True)
def default_head_without_etag():
    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(skipped=False, etag=None, status_code=200),
    ):
        yield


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
    snapshot_checksum = sha256_hex(snapshot_bytes)
    snapshot_filename = f"source-snapshot.{snapshot_checksum}.json"
    snapshot_key = (
        f"ingestion/baanknet/run/snapshots/{snapshot_filename}"
    )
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
            storage_key=snapshot_key,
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
            storage_key=snapshot_key,
            status="COMPLETED",
            byte_size=len(snapshot_bytes),
            checksum_sha256=snapshot_checksum,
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
        f"{CRAWL_RUN_ID}:{record_key}:SOURCE_SNAPSHOT:{snapshot_filename}"
    )

    complete_calls = service.complete_asset_upload.call_args_list
    assert complete_calls[0].kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:complete:00000000-0000-4000-8000-000000000001"
    )
    assert complete_calls[1].kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:complete:00000000-0000-4000-8000-000000000002"
    )


def test_store_document_bytes_uploads_bytes_the_source_already_has():
    pdf_bytes = b"%PDF-1.5 notice"
    service = MagicMock()
    service.mint_asset_upload_url.return_value = pending_mint_result(
        asset_id="00000000-0000-4000-8000-000000000003",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/c1/run/documents/notice.pdf",
        content_type="application/pdf",
    )
    service.complete_asset_upload.return_value = AssetCompleteResult(
        asset_id="00000000-0000-4000-8000-000000000003",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/c1/run/documents/notice.pdf",
        status="COMPLETED",
        byte_size=len(pdf_bytes),
        checksum_sha256=sha256_hex(pdf_bytes),
        completed_at="2026-10-21T08:31:00Z",
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

    with patch("ingestion.assets.uploader.download_bytes") as download, patch(
        "ingestion.assets.uploader.put_bytes", return_value=200
    ) as put:
        storage = uploader.store_document_bytes(
            pdf_bytes,
            record_key="C1BANKEAUCTION:243272",
            filename="notice.pdf",
            source_url="https://site.example/nit.zip",
        )

    download.assert_not_called()
    assert put.call_args.args[1] == pdf_bytes
    assert storage.storage_key == "ingestion/c1/run/documents/notice.pdf"
    assert storage.original_filename == "notice.pdf"
    mint = service.mint_asset_upload_url.call_args
    assert mint.args[0]["assetKind"] == "DOCUMENT"
    assert mint.args[0]["mimeType"] == "application/pdf"
    assert mint.args[0]["sourceUrl"] == "https://site.example/nit.zip"
    assert mint.kwargs["idempotency_key"] == (
        f"{CRAWL_RUN_ID}:C1BANKEAUCTION:243272:DOCUMENT:notice.pdf"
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
    service.lookup_assets.assert_not_called()


def test_upload_source_snapshot_reuses_mint_without_put(auction_with_document):
    snapshot_bytes = b'{"propertyDetailId":"295517","listing":{"id":1}}'
    checksum = sha256_hex(snapshot_bytes)
    snapshot_filename = f"source-snapshot.{checksum}.json"
    storage_key = (
        f"ingestion/baanknet/BAANKNET__295517/snapshots/{snapshot_filename}"
    )
    service = MagicMock()
    service.mint_asset_upload_url.return_value = reused_mint_result(
        asset_id="00000000-0000-4000-8000-000000000002",
        storage_bucket="auctra-ingestion",
        storage_key=storage_key,
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)
    auction_with_document.documents = []

    with patch("ingestion.assets.uploader.put_bytes", return_value=200) as put:
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:295517",
            snapshot_body=snapshot_bytes,
        )

    assert result.source_snapshot is not None
    assert result.source_snapshot.storage_bucket == "auctra-ingestion"
    assert result.source_snapshot.storage_key == storage_key
    assert result.source_snapshot.checksum_sha256 == checksum
    assert result.source_snapshot.byte_size == len(snapshot_bytes)
    put.assert_not_called()
    service.complete_asset_upload.assert_not_called()
    service.lookup_assets.assert_not_called()
    service.mint_asset_upload_url.assert_called_once()
    mint_body = service.mint_asset_upload_url.call_args.args[0]
    assert mint_body["assetKind"] == "SOURCE_SNAPSHOT"
    assert mint_body["checksumSha256"] == checksum
    assert mint_body["originalFilename"] == snapshot_filename


def test_source_snapshot_filename_is_content_addressed_across_crawls(
    auction_with_document,
):
    # Same recordKey, different JSON → different snapshot keys.
    first_bytes = b'{"propertyDetailId":"295517","owner":"Ramesh"}'
    second_bytes = b'{"propertyDetailId":"295517","owner":"Suresh"}'
    first_checksum = sha256_hex(first_bytes)
    second_checksum = sha256_hex(second_bytes)
    assert first_checksum != second_checksum

    first_filename = f"source-snapshot.{first_checksum}.json"
    second_filename = f"source-snapshot.{second_checksum}.json"
    first_key = (
        f"ingestion/baanknet/BAANKNET__295517/snapshots/{first_filename}"
    )
    second_key = (
        f"ingestion/baanknet/BAANKNET__295517/snapshots/{second_filename}"
    )

    service = MagicMock()
    service.mint_asset_upload_url.side_effect = [
        pending_mint_result(
            asset_id="00000000-0000-4000-8000-000000000011",
            storage_bucket="auctra-ingestion",
            storage_key=first_key,
            content_type="application/json",
        ),
        pending_mint_result(
            asset_id="00000000-0000-4000-8000-000000000012",
            storage_bucket="auctra-ingestion",
            storage_key=second_key,
            content_type="application/json",
        ),
    ]
    service.complete_asset_upload.side_effect = [
        AssetCompleteResult(
            asset_id="00000000-0000-4000-8000-000000000011",
            storage_bucket="auctra-ingestion",
            storage_key=first_key,
            status="COMPLETED",
            byte_size=len(first_bytes),
            checksum_sha256=first_checksum,
            completed_at="2026-08-15T08:31:00Z",
        ),
        AssetCompleteResult(
            asset_id="00000000-0000-4000-8000-000000000012",
            storage_bucket="auctra-ingestion",
            storage_key=second_key,
            status="COMPLETED",
            byte_size=len(second_bytes),
            checksum_sha256=second_checksum,
            completed_at="2026-08-15T09:31:00Z",
        ),
    ]
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)
    auction_with_document.documents = []
    record_key = "BAANKNET:295517"
    put_bodies: list[bytes] = []

    def capture_put(url, body, **_kwargs):
        put_bodies.append(body)
        return 200

    with patch("ingestion.assets.uploader.put_bytes", side_effect=capture_put):
        first_run = uploader.upload_record_assets(
            auction_with_document,
            record_key=record_key,
            snapshot_body=first_bytes,
        )
        assert first_run.source_snapshot is not None
        first_snapshot = first_run.source_snapshot

        second_run = uploader.upload_record_assets(
            auction_with_document,
            record_key=record_key,
            snapshot_body=second_bytes,
        )
        assert second_run.source_snapshot is not None
        second_snapshot = second_run.source_snapshot

    assert first_snapshot.storage_key == first_key
    assert second_snapshot.storage_key == second_key
    assert first_snapshot.storage_key != second_snapshot.storage_key
    assert first_snapshot.checksum_sha256 == first_checksum
    assert second_snapshot.checksum_sha256 == second_checksum

    mint_bodies = [
        call.args[0] for call in service.mint_asset_upload_url.call_args_list
    ]
    assert mint_bodies[0]["originalFilename"] == first_filename
    assert mint_bodies[1]["originalFilename"] == second_filename
    assert mint_bodies[0]["originalFilename"] != mint_bodies[1]["originalFilename"]

    assert put_bodies == [first_bytes, second_bytes]
    assert put_bodies[0] == first_bytes
    assert put_bodies[0] != put_bodies[1]


def test_upload_record_assets_reuses_lookup_without_download(auction_with_document):
    service = MagicMock()
    service.lookup_assets.return_value = AssetLookupResult(
        record_key="BAANKNET:230549",
        files=(
            AssetLookupFileResult(
                original_filename="notice.pdf",
                asset_kind="DOCUMENT",
                decision="REUSE",
                storage_bucket="auctra-ingestion",
                storage_key="ingestion/baanknet/BAANKNET__230549/documents/notice.pdf",
                checksum_sha256="a" * 64,
                byte_size=12,
                mime_type="application/pdf",
            ),
        ),
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(
            skipped=False,
            etag="6f5c2762564465347a8e81fb941445d7",
            status_code=200,
        ),
    ), patch("ingestion.assets.uploader.download_bytes") as download, patch(
        "ingestion.assets.uploader.put_bytes"
    ) as put:
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:230549",
        )

    storage = result.documents[0].storage
    assert storage is not None
    assert storage.storage_key.endswith("notice.pdf")
    assert storage.checksum_sha256 == "a" * 64
    download.assert_not_called()
    put.assert_not_called()
    service.mint_asset_upload_url.assert_not_called()
    service.lookup_assets.assert_called_once()


def test_upload_record_assets_downloads_when_lookup_needs_download(auction_with_document):
    pdf_bytes = b"pdf!!"
    service = MagicMock()
    service.lookup_assets.return_value = AssetLookupResult(
        record_key="BAANKNET:295517",
        files=(
            AssetLookupFileResult(
                original_filename="notice.pdf",
                asset_kind="DOCUMENT",
                decision="NEED_DOWNLOAD",
                storage_bucket=None,
                storage_key=None,
                checksum_sha256=None,
                byte_size=None,
                mime_type=None,
            ),
        ),
    )
    service.mint_asset_upload_url.return_value = pending_mint_result(
        asset_id="00000000-0000-4000-8000-000000000021",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/baanknet/BAANKNET__295517/documents/notice.pdf",
        content_type="application/pdf",
    )
    service.complete_asset_upload.return_value = AssetCompleteResult(
        asset_id="00000000-0000-4000-8000-000000000021",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/baanknet/BAANKNET__295517/documents/notice.pdf",
        status="COMPLETED",
        byte_size=len(pdf_bytes),
        checksum_sha256=sha256_hex(pdf_bytes),
        completed_at="2026-08-15T08:31:00Z",
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(
            skipped=False,
            etag="6f5c2762564465347a8e81fb941445d7",
            status_code=200,
        ),
    ), patch(
        "ingestion.assets.uploader.download_bytes",
        return_value=pdf_bytes,
    ) as download, patch("ingestion.assets.uploader.put_bytes", return_value=200):
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:295517",
        )

    assert result.documents[0].storage is not None
    download.assert_called_once()
    service.lookup_assets.assert_called_once()
    mint_body = service.mint_asset_upload_url.call_args.args[0]
    assert mint_body["etag"] == "6f5c2762564465347a8e81fb941445d7"
    service.complete_asset_upload.assert_called_once()


def test_unavailable_head_is_retried_once_then_reference_kept(auction_with_document):
    service = MagicMock()
    sleeps: list[float] = []
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID, sleep=sleeps.append)
    original = auction_with_document.documents[0]

    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(skipped=True, etag=None, status_code=403),
    ) as head, patch("ingestion.assets.uploader.download_bytes") as download:
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:295517",
        )

    assert head.call_count == 2
    assert sleeps == [2.0]
    assert result.documents == [original]
    assert result.documents[0].storage is None
    download.assert_not_called()
    service.mint_asset_upload_url.assert_not_called()


def test_unavailable_head_recovers_on_retry(auction_with_document):
    service = MagicMock()
    service.mint_asset_upload_url.return_value = reused_mint_result(
        asset_id="00000000-0000-4000-8000-000000000003",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/baanknet/BAANKNET__295517/documents/notice.pdf",
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID, sleep=lambda _s: None)

    with patch(
        "ingestion.assets.uploader.head_etag",
        side_effect=[
            HeadEtagResult(skipped=True, etag=None, status_code=403),
            HeadEtagResult(skipped=False, etag=None, status_code=200),
        ],
    ), patch("ingestion.assets.uploader.download_bytes", return_value=b"pdf!!"):
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:295517",
        )

    assert len(result.documents) == 1
    assert result.documents[0].storage is not None


def test_unavailable_download_is_retried_once_then_reference_kept(auction_with_document):
    service = MagicMock()
    sleeps: list[float] = []
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID, sleep=sleeps.append)
    original = auction_with_document.documents[0]
    forbidden = HttpError("GET failed with HTTP 403", status_code=403, body="")

    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(skipped=False, etag=None, status_code=200),
    ), patch("ingestion.assets.uploader.download_bytes", side_effect=forbidden) as download:
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:295517",
        )

    assert download.call_count == 2
    assert sleeps == [2.0]
    assert result.documents == [original]
    service.mint_asset_upload_url.assert_not_called()


def test_kept_reference_keeps_listing_hash_stable(auction_with_document):
    def run_once(auction: AuctionSubmission) -> str:
        uploader = RecordAssetUploader(MagicMock(), CRAWL_RUN_ID, sleep=lambda _s: None)
        with patch(
            "ingestion.assets.uploader.head_etag",
            return_value=HeadEtagResult(skipped=True, etag=None, status_code=404),
        ):
            uploaded = uploader.upload_record_assets(auction, record_key="BAANKNET:295517")
        return listing_hash(uploaded)

    first = run_once(copy.deepcopy(auction_with_document))
    second = run_once(copy.deepcopy(auction_with_document))
    dropped = copy.deepcopy(auction_with_document)
    dropped.documents = []

    assert first == second
    assert first != listing_hash(dropped)


def test_upload_record_assets_keeps_display_name_and_uploads_each_revised_name(
    auction_with_document,
):
    photo_bytes = b"photo-bytes"
    etag = "b193a8b89165cea4ccd3ecb8fcafedf5"
    auction_with_document.documents = [
        DocumentRef(
            document_type="PHOTO",
            source_url="https://cdn.example.com/656071.jpg",
            original_filename="TimePhoto_20260901_165240 (1).jpg",
            storage_filename="656071.jpg",
            mime_type="image/jpeg",
        ),
        DocumentRef(
            document_type="PHOTO",
            source_url="https://cdn.example.com/656072.jpg",
            original_filename="TimePhoto_20260901_165240 (1).jpg",
            storage_filename="656072.jpg",
            mime_type="image/jpeg",
        ),
    ]
    service = MagicMock()
    service.lookup_assets.return_value = AssetLookupResult(
        record_key="BAANKNET:298893",
        files=(),
    )
    service.mint_asset_upload_url.return_value = pending_mint_result(
        asset_id="00000000-0000-4000-8000-000000000031",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/banknet/BAANKNET__298893/photos/656071.jpg",
        content_type="image/jpeg",
    )
    service.complete_asset_upload.return_value = AssetCompleteResult(
        asset_id="00000000-0000-4000-8000-000000000031",
        storage_bucket="auctra-ingestion",
        storage_key="ingestion/banknet/BAANKNET__298893/photos/656071.jpg",
        status="COMPLETED",
        byte_size=len(photo_bytes),
        checksum_sha256=sha256_hex(photo_bytes),
        completed_at="2026-09-25T08:34:52Z",
    )
    uploader = RecordAssetUploader(service, CRAWL_RUN_ID)

    with patch(
        "ingestion.assets.uploader.head_etag",
        return_value=HeadEtagResult(skipped=False, etag=etag, status_code=200),
    ), patch(
        "ingestion.assets.uploader.download_bytes",
        return_value=photo_bytes,
    ), patch("ingestion.assets.uploader.put_bytes", return_value=200):
        result = uploader.upload_record_assets(
            auction_with_document,
            record_key="BAANKNET:298893",
        )

    assert len(result.documents) == 2
    assert result.documents[0].original_filename == "TimePhoto_20260901_165240 (1).jpg"
    assert result.documents[1].original_filename == "TimePhoto_20260901_165240 (1).jpg"
    minted_names = [
        call.args[0]["originalFilename"]
        for call in service.mint_asset_upload_url.call_args_list
    ]
    assert minted_names == ["656071.jpg", "656072.jpg"]
    service.mint_asset_upload_url.assert_called()
    assert service.mint_asset_upload_url.call_count == 2
