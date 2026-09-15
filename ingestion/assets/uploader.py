from __future__ import annotations

import logging
from pathlib import PurePosixPath
from typing import Literal
from urllib.parse import urlparse

from models.auction import AuctionSubmission, DocumentRef, StoredAssetRef
from ingestion.v1.constants import INGESTION_ASSET_LIMITS
from scrapers.base.exceptions import ScrapeError
from services.auctra_api import AssetUploadUrlResult, IngestionService
from utils.asset_mime import DEFAULT_DOCUMENT_MIME, DEFAULT_PHOTO_MIME, SOURCE_SNAPSHOT_MIME
from utils.binary_http import download_bytes, put_bytes
from utils.checksum import sha256_hex
from utils.logger import redact_url

AssetKind = Literal["DOCUMENT", "PHOTO", "SOURCE_SNAPSHOT"]

_BYTE_LIMIT_BY_KIND: dict[AssetKind, int] = {
    "DOCUMENT": INGESTION_ASSET_LIMITS["documentMaxBytes"],
    "PHOTO": INGESTION_ASSET_LIMITS["photoMaxBytes"],
    "SOURCE_SNAPSHOT": INGESTION_ASSET_LIMITS["sourceSnapshotMaxBytes"],
}

_SKIP_VIDEO_SUFFIXES = frozenset(
    {".mp4", ".mov", ".webm", ".avi", ".mkv", ".m4v", ".mpeg", ".mpg"}
)


def _stored_asset_ref(
    *,
    storage_bucket: str,
    storage_key: str,
    checksum_sha256: str,
    byte_size: int,
    mime_type: str,
    original_filename: str,
) -> StoredAssetRef:
    return StoredAssetRef(
        storage_bucket=storage_bucket,
        storage_key=storage_key,
        checksum_sha256=checksum_sha256,
        byte_size=byte_size,
        mime_type=mime_type,
        original_filename=original_filename,
    )


def _is_skipped_video_asset(document: DocumentRef) -> bool:
    """True for video files we never upload (property still continues)."""
    mime = (document.mime_type or "").strip().lower()
    if mime.startswith("video/"):
        return True
    for candidate in (document.original_filename, document.source_url):
        if not candidate:
            continue
        path = urlparse(candidate).path if "://" in candidate else candidate
        if PurePosixPath(path).suffix.lower() in _SKIP_VIDEO_SUFFIXES:
            return True
    return False


class RecordAssetUploader:
    """Mint, PUT, and complete ingestion assets for one wire record."""

    def __init__(
        self,
        service: IngestionService,
        crawl_run_id: str,
        *,
        download_timeout: float = 60.0,
        upload_timeout: float = 120.0,
        logger: logging.Logger | None = None,
    ) -> None:
        self._service = service
        self._crawl_run_id = crawl_run_id
        self._download_timeout = download_timeout
        self._upload_timeout = upload_timeout
        self._logger = logger or logging.getLogger("ingestion.assets")

    def upload_record_assets(
        self,
        auction: AuctionSubmission,
        *,
        record_key: str,
        snapshot_body: bytes | None = None,
    ) -> AuctionSubmission:
        doc_count = sum(
            1 for d in auction.documents if d.document_type.upper() != "PHOTO"
        )
        photo_count = sum(
            1 for d in auction.documents if d.document_type.upper() == "PHOTO"
        )
        self._logger.info(
            "Ingestion assets start recordKey=%s crawlRunId=%s "
            "documents=%d photos=%d snapshot=%s",
            record_key,
            self._crawl_run_id,
            doc_count,
            photo_count,
            snapshot_body is not None,
        )

        uploaded_documents: list[DocumentRef] = []
        for document in auction.documents:
            if _is_skipped_video_asset(document):
                filename = (
                    document.original_filename
                    or document.source_url.rsplit("/", 1)[-1]
                    or "video"
                )
                self._logger.warning(
                    "Skipping video asset upload recordKey=%s file=%s "
                    "(property continues without this file)",
                    record_key,
                    filename,
                )
                continue
            kind: AssetKind = (
                "PHOTO" if document.document_type.upper() == "PHOTO" else "DOCUMENT"
            )
            uploaded_documents.append(
                self._upload_document(document, record_key=record_key, asset_kind=kind)
            )
        auction.documents = uploaded_documents

        if snapshot_body is not None:
            auction.source_snapshot = self._upload_source_snapshot(
                snapshot_body,
                record_key=record_key,
            )

        total_assets = len(uploaded_documents) + (1 if snapshot_body is not None else 0)
        uploaded_doc_count = sum(
            1 for d in uploaded_documents if d.document_type.upper() != "PHOTO"
        )
        uploaded_photo_count = sum(
            1 for d in uploaded_documents if d.document_type.upper() == "PHOTO"
        )
        self._logger.info(
            "Ingestion assets complete recordKey=%s uploaded=%d "
            "(documents=%d photos=%d snapshot=%s)",
            record_key,
            total_assets,
            uploaded_doc_count,
            uploaded_photo_count,
            snapshot_body is not None,
        )
        return auction

    def _upload_document(
        self,
        document: DocumentRef,
        *,
        record_key: str,
        asset_kind: AssetKind,
    ) -> DocumentRef:
        filename = document.original_filename or document.source_url.rsplit("/", 1)[-1]
        mime_type = document.mime_type or (
            DEFAULT_PHOTO_MIME if asset_kind == "PHOTO" else DEFAULT_DOCUMENT_MIME
        )
        body = self._download_asset_bytes(document.source_url, label=filename)
        storage = self._upload_bytes(
            body,
            asset_kind=asset_kind,
            record_key=record_key,
            original_filename=filename,
            mime_type=mime_type,
            source_url=document.source_url,
        )
        return DocumentRef(
            document_type=document.document_type,
            source_url=document.source_url,
            source_document_id=document.source_document_id,
            original_filename=filename,
            mime_type=mime_type,
            storage=storage,
        )

    def _upload_source_snapshot(
        self,
        body: bytes,
        *,
        record_key: str,
    ) -> StoredAssetRef:
        return self._upload_bytes(
            body,
            asset_kind="SOURCE_SNAPSHOT",
            record_key=record_key,
            original_filename="source-snapshot.json",
            mime_type=SOURCE_SNAPSHOT_MIME,
        )

    def _upload_bytes(
        self,
        body: bytes,
        *,
        asset_kind: AssetKind,
        record_key: str,
        original_filename: str,
        mime_type: str,
        source_url: str | None = None,
    ) -> StoredAssetRef:
        byte_size = len(body)
        limit = _BYTE_LIMIT_BY_KIND[asset_kind]
        if byte_size > limit:
            raise ScrapeError(
                f"Asset {original_filename!r} exceeds {asset_kind} byte limit "
                f"({byte_size} > {limit})"
            )

        checksum = sha256_hex(body)
        mint_request: dict[str, object] = {
            "assetKind": asset_kind,
            "crawlRunId": self._crawl_run_id,
            "recordKey": record_key,
            "originalFilename": original_filename,
            "mimeType": mime_type,
            "byteSize": byte_size,
            "checksumSha256": checksum,
        }
        if source_url is not None:
            mint_request["sourceUrl"] = source_url

        self._logger.info(
            "Asset mint request recordKey=%s kind=%s file=%s bytes=%d checksum=%s",
            record_key,
            asset_kind,
            original_filename,
            byte_size,
            checksum,
        )
        mint_idempotency_key = (
            f"{self._crawl_run_id}:{record_key}:{asset_kind}:{original_filename}"
        )
        mint = self._service.mint_asset_upload_url(
            mint_request,
            idempotency_key=mint_idempotency_key,
        )
        if not mint.upload_required:
            self._logger.info(
                "Asset reused recordKey=%s assetId=%s bucket=%s key=%s "
                "status=%s bytes=%d checksum=%s",
                record_key,
                mint.asset_id,
                mint.storage_bucket,
                mint.storage_key,
                mint.status,
                byte_size,
                checksum,
            )
            return _stored_asset_ref(
                storage_bucket=mint.storage_bucket,
                storage_key=mint.storage_key,
                checksum_sha256=checksum,
                byte_size=byte_size,
                mime_type=mime_type,
                original_filename=original_filename,
            )

        return self._put_and_complete_asset(
            mint,
            body,
            record_key=record_key,
            original_filename=original_filename,
            mime_type=mime_type,
            checksum=checksum,
            byte_size=byte_size,
        )

    def _put_and_complete_asset(
        self,
        mint: AssetUploadUrlResult,
        body: bytes,
        *,
        record_key: str,
        original_filename: str,
        mime_type: str,
        checksum: str,
        byte_size: int,
    ) -> StoredAssetRef:
        if mint.upload_url is None or mint.upload_headers is None:
            raise ScrapeError(
                f"Asset {original_filename!r} requires upload but mint response "
                "is missing uploadUrl or uploadHeaders"
            )

        self._logger.info(
            "Asset minted recordKey=%s assetId=%s bucket=%s key=%s expiresAt=%s",
            record_key,
            mint.asset_id,
            mint.storage_bucket,
            mint.storage_key,
            mint.expires_at,
        )
        put_bytes(
            mint.upload_url,
            body,
            headers=dict(mint.upload_headers),
            timeout=self._upload_timeout,
        )
        self._logger.info(
            "Asset PUT to S3 recordKey=%s assetId=%s key=%s bytes=%d",
            record_key,
            mint.asset_id,
            mint.storage_key,
            byte_size,
        )
        completed = self._service.complete_asset_upload(
            {
                "assetId": mint.asset_id,
                "byteSize": byte_size,
                "checksumSha256": checksum,
            },
            idempotency_key=f"{self._crawl_run_id}:complete:{mint.asset_id}",
        )
        self._logger.info(
            "Asset completed recordKey=%s assetId=%s status=%s bucket=%s key=%s",
            record_key,
            completed.asset_id,
            completed.status,
            completed.storage_bucket,
            completed.storage_key,
        )
        return _stored_asset_ref(
            storage_bucket=completed.storage_bucket,
            storage_key=completed.storage_key,
            checksum_sha256=completed.checksum_sha256,
            byte_size=completed.byte_size,
            mime_type=mime_type,
            original_filename=original_filename,
        )

    def _download_asset_bytes(self, url: str, *, label: str) -> bytes:
        safe_url = redact_url(url)
        self._logger.info("Asset download start file=%s url=%s", label, safe_url)
        try:
            body = download_bytes(url, timeout=self._download_timeout)
        except Exception as exc:
            self._logger.error(
                "Asset download failed file=%s url=%s error=%s",
                label,
                safe_url,
                exc,
            )
            raise ScrapeError(
                f"Failed to download ingestion asset {label!r} from source"
            ) from exc
        self._logger.info(
            "Asset download complete file=%s bytes=%d",
            label,
            len(body),
        )
        return body
