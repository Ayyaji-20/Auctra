"""Upload a C1 record's files: the PDFs inside each NIT zip, then anything else.

The shared uploader can't fetch NIT zips itself (it would need this auction's Referer, and
one zip holds several PDFs), so the zips are downloaded and unpacked here and each PDF is
stored with RecordAssetUploader.store_document_bytes.
"""

from __future__ import annotations

import logging
from pathlib import PurePosixPath
from typing import Protocol
from urllib.parse import urlparse

from ingestion.assets import RecordAssetUploader
from models.auction import AuctionSubmission, DocumentRef
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.c1_bankeauction.documents import NoticeBundle, NoticeUnavailable
from utils.asset_mime import DEFAULT_DOCUMENT_MIME


class NoticeFetcher(Protocol):
    def fetch_notice(self, zip_url: str, product_id: str) -> NoticeBundle: ...


def is_notice_zip(document: DocumentRef) -> bool:
    return (
        document.document_type.upper() == "NOTICE"
        and PurePosixPath(urlparse(document.source_url).path).suffix.lower() == ".zip"
    )


def upload_assets(
    auction: AuctionSubmission,
    *,
    product_id: str,
    record_key: str,
    uploader: RecordAssetUploader,
    fetcher: NoticeFetcher,
    logger: logging.Logger,
    skip_transient_notice_errors: bool = True,
) -> AuctionSubmission:
    """With skip_transient_notice_errors=False, a NIT that failed for a temporary reason raises
    NoticeUnavailable so the caller can retry the whole auction later."""
    zips = [d for d in auction.documents if is_notice_zip(d)]
    # upload_record_assets replaces auction.documents, so keep the zips away from it
    auction.documents = [d for d in auction.documents if not is_notice_zip(d)]

    notices: list[DocumentRef] = []
    used_names: set[str] = set()
    for zip_doc in zips:
        try:
            bundle = fetcher.fetch_notice(zip_doc.source_url, product_id)
        except ScrapeError as exc:
            if isinstance(exc, NoticeUnavailable) and exc.transient and not skip_transient_notice_errors:
                raise
            logger.warning(
                "NIT skipped recordKey=%s error=%s (auction continues without it)",
                record_key,
                exc,
            )
            continue
        for reason in bundle.skipped:
            logger.info("NIT file skipped recordKey=%s %s", record_key, reason)
        for file in bundle.files:
            # the mint idempotency key is per filename within a record
            if file.filename in used_names:
                logger.info(
                    "NIT file skipped recordKey=%s %s: same name in another zip",
                    record_key,
                    file.filename,
                )
                continue
            used_names.add(file.filename)
            storage = uploader.store_document_bytes(
                file.data,
                record_key=record_key,
                filename=file.filename,
                source_url=zip_doc.source_url,
            )
            notices.append(
                DocumentRef(
                    document_type=zip_doc.document_type,
                    source_url=zip_doc.source_url,
                    source_document_id=f"{zip_doc.source_url}#{file.filename}",
                    original_filename=file.filename,
                    storage_filename=file.filename,
                    mime_type=DEFAULT_DOCUMENT_MIME,
                    storage=storage,
                )
            )

    auction = uploader.upload_record_assets(auction, record_key=record_key)
    auction.documents = notices + auction.documents
    return auction
