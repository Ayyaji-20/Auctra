from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Literal
from urllib.parse import urlparse

from ingestion.v1.constants import INGESTION_ASSET_LIMITS
from models.auction import AuctionSubmission, DocumentRef, StoredAssetRef
from scrapers.base.exceptions import ScrapeError
from services.auctra_api import AssetLookupResult, AssetUploadUrlResult, IngestionService
from services.auctra_api.models import AssetLookupFileResult
from utils.asset_mime import DEFAULT_DOCUMENT_MIME, DEFAULT_PHOTO_MIME, SOURCE_SNAPSHOT_MIME
from utils.http_client import HttpError
from utils.binary_http import (
    HeadEtagResult,
    OversizedAssetError,
    download_bytes,
    head_etag,
    put_bytes,
)
from utils.bounded_read import validate_byte_limit
from utils.checksum import sha256_hex
from utils.logger import redact_url

AssetKind = Literal["DOCUMENT", "PHOTO", "SOURCE_SNAPSHOT"]
LookupKind = Literal["DOCUMENT", "PHOTO"]

_BYTE_LIMIT_BY_KIND: dict[AssetKind, int] = {
    "DOCUMENT": INGESTION_ASSET_LIMITS["documentMaxBytes"],
    "PHOTO": INGESTION_ASSET_LIMITS["photoMaxBytes"],
    "SOURCE_SNAPSHOT": INGESTION_ASSET_LIMITS["sourceSnapshotMaxBytes"],
}
_LOOKUP_MAX_FILES = INGESTION_ASSET_LIMITS["lookupMaxFiles"]

_UNAVAILABLE_STATUS_CODES = frozenset({403, 404, 410})

_SKIP_VIDEO_SUFFIXES = frozenset(
    {".mp4", ".mov", ".webm", ".avi", ".mkv", ".m4v", ".mpeg", ".mpg"}
)


@dataclass(frozen=True)
class _PreparedDocument:
    document: DocumentRef
    asset_kind: LookupKind
    filename: str
    mime_type: str
    etag: str | None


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

# Skip if the asset is a video file based on its MIME type or file extension.
def _is_skipped_video_asset(document: DocumentRef) -> bool:
    mime = (document.mime_type or "").strip().lower()
    if mime.startswith("video/"):
        return True
    for candidate in (
        document.storage_filename,
        document.original_filename,
        document.source_url,
    ):
        if not candidate:
            continue
        path = urlparse(candidate).path if "://" in candidate else candidate
        if PurePosixPath(path).suffix.lower() in _SKIP_VIDEO_SUFFIXES:
            return True
    return False


def _lookup_identity(
    filename: str,
    asset_kind: str,
    etag: str | None = None,
) -> tuple[str, str, str]:
    return (asset_kind, filename, etag or "")


def _reuse_map(
    lookup: AssetLookupResult,
) -> dict[tuple[str, str, str], AssetLookupFileResult]:
    reused: dict[tuple[str, str, str], AssetLookupFileResult] = {}
    for item in lookup.files:
        if item.reused:
            reused[_lookup_identity(item.original_filename, item.asset_kind, item.etag)] = item
    return reused


def _lookup_hit(
    reused: dict[tuple[str, str, str], AssetLookupFileResult],
    *,
    filename: str,
    asset_kind: str,
    etag: str | None,
) -> AssetLookupFileResult | None:
    exact = reused.get(_lookup_identity(filename, asset_kind, etag))
    if exact is not None:
        return exact
    same_name = [
        item
        for (kind, name, _), item in reused.items()
        if kind == asset_kind and name == filename
    ]
    if len(same_name) == 1 and not same_name[0].etag:
        return same_name[0]
    return None


def _file_chunks(
    files: list[dict[str, str]],
    *,
    chunk_size: int,
) -> list[list[dict[str, str]]]:
    return [files[offset : offset + chunk_size] for offset in range(0, len(files), chunk_size)]


class RecordAssetUploader:
    """Mint, PUT, and complete ingestion assets for one wire record."""

    def __init__(
        self,
        service: IngestionService,
        crawl_run_id: str,
        *,
        download_timeout: float = 60.0,
        upload_timeout: float = 120.0,
        download_max_bytes: int = 25 * 1024 * 1024,
        diagnostic_max_bytes: int = 16 * 1024,
        source_headers: dict[str, str] | None = None,
        logger: logging.Logger | None = None,
        unavailable_retry_delay_seconds: float = 2.0,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._service = service
        self._crawl_run_id = crawl_run_id
        validate_byte_limit(download_max_bytes)
        validate_byte_limit(diagnostic_max_bytes)
        self._download_max_bytes = download_max_bytes
        self._diagnostic_max_bytes = diagnostic_max_bytes
        self._download_timeout = download_timeout
        self._upload_timeout = upload_timeout
        self._source_headers = source_headers
        self._logger = logger or logging.getLogger("ingestion.assets")
        self._unavailable_retry_delay = unavailable_retry_delay_seconds
        self._sleep = sleep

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

        prepared, unavailable = self._prepare_documents(
            auction.documents, record_key=record_key
        )
        reused = self._lookup_reused_assets(prepared, record_key=record_key)
        uploaded_documents = []
        content_cache: dict[str, StoredAssetRef] = {}
        for item in prepared:
            doc = self._finish_prepared_document(
                item,
                record_key=record_key,
                lookup_hit=_lookup_hit(
                    reused,
                    filename=item.filename,
                    asset_kind=item.asset_kind,
                    etag=item.etag,
                ),
                content_cache=content_cache,
            )
            if doc is not None:
                uploaded_documents.append(doc)
        unique_documents: dict[str, DocumentRef] = {}
        kept_without_storage: list[DocumentRef] = []
        for document in uploaded_documents:
            if document.storage is None:
                kept_without_storage.append(document)
                continue
            key = document.source_url if document.document_type == "PHOTO" else document.storage.checksum_sha256
            existing = unique_documents.get(key)
            if existing is None:
                unique_documents[key] = document
            else:
                existing.source_references = list(dict.fromkeys(
                    existing.source_references + document.source_references
                ))
                if document.is_primary is True:
                    existing.is_primary = True
        auction.documents = list(unique_documents.values()) + kept_without_storage + unavailable

        if snapshot_body is not None:
            auction.source_snapshot = self._upload_source_snapshot(
                snapshot_body,
                record_key=record_key,
            )

        lookup_reused = sum(
            1
            for item in prepared
            if _lookup_hit(
                reused,
                filename=item.filename,
                asset_kind=item.asset_kind,
                etag=item.etag,
            )
            is not None
        )
        self._logger.info(
            "Ingestion assets complete recordKey=%s files=%d "
            "lookupReused=%d downloaded=%d snapshot=%s",
            record_key,
            len(uploaded_documents),
            lookup_reused,
            len(uploaded_documents) - lookup_reused,
            snapshot_body is not None,
        )
        return auction

    def _prepare_documents(
        self,
        documents: list[DocumentRef],
        *,
        record_key: str,
    ) -> tuple[list[_PreparedDocument], list[DocumentRef]]:
        prepared: list[_PreparedDocument] = []
        unavailable: list[DocumentRef] = []
        for document in documents:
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

            asset_kind: LookupKind = (
                "PHOTO" if document.document_type.upper() == "PHOTO" else "DOCUMENT"
            )
            filename = (
                document.storage_filename
                or document.original_filename
                or document.source_url.rsplit("/", 1)[-1]
            )
            mime_type = document.mime_type or (
                DEFAULT_PHOTO_MIME if asset_kind == "PHOTO" else DEFAULT_DOCUMENT_MIME
            )
            head = self._head_document(document.source_url, filename=filename)
            if head.skipped:
                self._sleep(self._unavailable_retry_delay)
                head = self._head_document(document.source_url, filename=filename)
            if head.skipped:
                self._logger.warning(
                    "CDN asset unavailable recordKey=%s file=%s status=%s "
                    "(keeping the source reference without a stored copy)",
                    record_key,
                    filename,
                    head.status_code,
                )
                unavailable.append(document)
                continue
            prepared.append(
                _PreparedDocument(
                    document=document,
                    asset_kind=asset_kind,
                    filename=filename,
                    mime_type=mime_type,
                    etag=head.etag,
                )
            )
        return prepared, unavailable

    def _lookup_reused_assets(
        self,
        prepared: list[_PreparedDocument],
        *,
        record_key: str,
    ) -> dict[tuple[str, str, str], AssetLookupFileResult]:
        seen: set[tuple[str, str, str]] = set()
        files = []
        for item in prepared:
            if not item.etag:
                continue
            identity = _lookup_identity(item.filename, item.asset_kind, item.etag)
            if identity in seen:
                continue
            seen.add(identity)
            files.append(
                {
                    "originalFilename": item.filename,
                    "assetKind": item.asset_kind,
                    "mimeType": item.mime_type,
                    "etag": item.etag,
                }
            )
        if not files:
            self._logger.info(
                "Asset lookup skipped recordKey=%s reason=no-etag prepared=%d",
                record_key,
                len(prepared),
            )
            return {}

        reused: dict[tuple[str, str, str], AssetLookupFileResult] = {}
        for offset, chunk in enumerate(_file_chunks(files, chunk_size=_LOOKUP_MAX_FILES)):
            lookup = self._service.lookup_assets(
                {
                    "crawlRunId": self._crawl_run_id,
                    "recordKey": record_key,
                    "files": chunk,
                },
                idempotency_key=f"{self._crawl_run_id}:lookup:{record_key}:{offset}",
            )
            reused.update(_reuse_map(lookup))
        self._logger.info(
            "Asset lookup recordKey=%s files=%d reused=%d",
            record_key,
            len(files),
            len(reused),
        )
        return reused

    def _finish_prepared_document(
        self,
        item: _PreparedDocument,
        *,
        record_key: str,
        lookup_hit: AssetLookupFileResult | None,
        content_cache: dict[str, StoredAssetRef] | None = None,
    ) -> DocumentRef | None:
        try:
            if lookup_hit is not None:
                storage = self._storage_from_lookup(item, lookup_hit, record_key=record_key)
            else:
                storage = self._download_unless_unavailable(
                    item,
                    record_key=record_key,
                    content_cache=content_cache,
                )
                if storage is None:
                    return item.document
        except OversizedAssetError as exc:
            self._logger.warning(
                "Skipping oversized asset recordKey=%s file=%s url=%s error=%s",
                record_key,
                item.filename,
                redact_url(item.document.source_url),
                exc,
            )
            return None

        if content_cache is not None and item.asset_kind == "DOCUMENT":
            content_cache[storage.checksum_sha256] = storage
        return DocumentRef(
            document_type=item.document.document_type,
            source_url=item.document.source_url,
            source_document_id=item.document.source_document_id,
            original_filename=item.document.original_filename or item.filename,
            storage_filename=item.filename,
            mime_type=item.mime_type,
            is_primary=item.document.is_primary,
            storage=storage,
            source_references=list(item.document.source_references),
        )

    def _storage_from_lookup(
        self,
        item: _PreparedDocument,
        lookup_hit: AssetLookupFileResult,
        *,
        record_key: str,
    ) -> StoredAssetRef:
        if (
            lookup_hit.storage_bucket is None
            or lookup_hit.storage_key is None
            or lookup_hit.checksum_sha256 is None
            or lookup_hit.byte_size is None
            or lookup_hit.mime_type is None
        ):
            raise ScrapeError(
                f"Asset {item.filename!r} lookup reused without storage metadata"
            )
        self._logger.info(
            "Asset reused from lookup recordKey=%s file=%s bucket=%s key=%s "
            "(skipped CDN GET and S3 PUT)",
            record_key,
            item.filename,
            lookup_hit.storage_bucket,
            lookup_hit.storage_key,
        )
        return _stored_asset_ref(
            storage_bucket=lookup_hit.storage_bucket,
            storage_key=lookup_hit.storage_key,
            checksum_sha256=lookup_hit.checksum_sha256,
            byte_size=lookup_hit.byte_size,
            mime_type=lookup_hit.mime_type,
            original_filename=item.filename,
        )

    def _download_unless_unavailable(
        self,
        item: _PreparedDocument,
        *,
        record_key: str,
        content_cache: dict[str, StoredAssetRef] | None = None,
    ) -> StoredAssetRef | None:
        for attempt in range(2):
            try:
                return self._download_and_mint(
                    item, record_key=record_key, content_cache=content_cache
                )
            except ScrapeError as exc:
                status = _unavailable_status(exc)
                if status is None:
                    raise
                if attempt == 0:
                    self._sleep(self._unavailable_retry_delay)
                    continue
                self._logger.warning(
                    "CDN asset unavailable recordKey=%s file=%s status=%s "
                    "(keeping the source reference without a stored copy)",
                    record_key,
                    item.filename,
                    status,
                )
        return None

    def _download_and_mint(
        self,
        item: _PreparedDocument,
        *,
        record_key: str,
        content_cache: dict[str, StoredAssetRef] | None = None,
    ) -> StoredAssetRef:
        self._logger.info(
            "Asset not reused; downloading recordKey=%s file=%s etag=%s",
            record_key,
            item.filename,
            item.etag,
        )
        limit = _BYTE_LIMIT_BY_KIND[item.asset_kind]
        body = self._download_asset_bytes(
            item.document.source_url,
            label=item.filename,
            max_bytes=limit,
        )
        checksum = sha256_hex(body)
        if item.asset_kind == "DOCUMENT" and content_cache is not None and checksum in content_cache:
            return content_cache[checksum]
        filename = item.filename
        if item.asset_kind == "DOCUMENT" and item.document.source_references and not item.etag:
            stem, separator, extension = filename.rpartition(".")
            filename = f"{stem[:180]}.{checksum}.{extension[:8]}" if separator else f"{filename[:180]}.{checksum}"
        return self._upload_bytes(
            body,
            asset_kind=item.asset_kind,
            record_key=record_key,
            original_filename=filename,
            mime_type=item.mime_type,
            source_url=item.document.source_url,
            etag=item.etag,
        )

    def _head_document(self, url: str, *, filename: str) -> HeadEtagResult:
        try:
            return head_etag(
                url,
                headers=self._source_headers,
                timeout=self._download_timeout,
                diagnostic_max_bytes=self._diagnostic_max_bytes,
            )
        except Exception as exc:
            self._logger.warning(
                "Asset HEAD failed file=%s url=%s error=%s; downloading",
                filename,
                redact_url(url),
                exc,
            )
            return HeadEtagResult(skipped=False, etag=None)

    def store_document_bytes(
        self,
        data: bytes,
        *,
        record_key: str,
        filename: str,
        mime_type: str = DEFAULT_DOCUMENT_MIME,
        source_url: str | None = None,
    ) -> StoredAssetRef:
        """Store a document the source already downloaded (e.g. a PDF taken out of a zip)."""
        return self._upload_bytes(
            data,
            asset_kind="DOCUMENT",
            record_key=record_key,
            original_filename=filename,
            mime_type=mime_type,
            source_url=source_url,
        )

    def _upload_source_snapshot(
        self,
        body: bytes,
        *,
        record_key: str,
    ) -> StoredAssetRef:
        checksum = sha256_hex(body)
        return self._upload_bytes(
            body,
            asset_kind="SOURCE_SNAPSHOT",
            record_key=record_key,
            original_filename=f"source-snapshot.{checksum}.json",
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
        etag: str | None = None,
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
        if etag:
            mint_request["etag"] = etag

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
        if etag:
            mint_idempotency_key = f"{mint_idempotency_key}:{etag}"
        mint = self._service.mint_asset_upload_url(
            mint_request,
            idempotency_key=mint_idempotency_key,
        )
        if not mint.upload_required:
            self._logger.info(
                "Asset reused by checksum recordKey=%s assetId=%s bucket=%s "
                "key=%s status=%s bytes=%d checksum=%s (skipped S3 PUT)",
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
            diagnostic_max_bytes=self._diagnostic_max_bytes,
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

    def _download_asset_bytes(self, url: str, *, label: str, max_bytes: int | None = None) -> bytes:
        safe_url = redact_url(url)
        self._logger.info("Asset download start file=%s url=%s", label, safe_url)
        try:
            body = download_bytes(
                url,
                headers=self._source_headers,
                timeout=self._download_timeout,
                diagnostic_max_bytes=self._diagnostic_max_bytes,
                max_bytes=min(max_bytes, self._download_max_bytes) if max_bytes is not None else self._download_max_bytes,
            )
        except OversizedAssetError:
            raise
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


def _unavailable_status(exc: BaseException) -> int | None:
    cause = exc.__cause__
    if isinstance(cause, HttpError) and cause.status_code in _UNAVAILABLE_STATUS_CODES:
        return cause.status_code
    return None
