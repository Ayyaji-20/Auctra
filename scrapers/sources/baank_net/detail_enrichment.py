from __future__ import annotations

import hashlib
from urllib.parse import urlsplit

from models.auction import DocumentRef, DocumentSourceReference
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.mapping.fields import as_bool, non_empty_str
from scrapers.sources.baank_net.mapping.json_guards import require_detail_data
from utils.asset_mime import filename_from_url, infer_document_mime, infer_photo_mime
from utils.json_types import JsonValue


# Parse BaankNet detail envelopes and map property documents/photos.
def detail_record(body: JsonValue) -> dict[str, JsonValue]:
    if not isinstance(body, dict):
        raise ScrapeError("Response body is not a JSON object")
    return require_detail_data(body)


def merge_property_assets(
    documents: list[DocumentRef],
    photos: list[DocumentRef],
) -> list[DocumentRef]:
    merged = documents + photos
    merged.sort(key=lambda doc: doc.source_document_id or doc.source_url)
    return merged

def documents_from_property_detail(
    property_detail: dict[str, JsonValue] | None,
    *,
    property_detail_id: str,
) -> list[DocumentRef]:
    if property_detail is None:
        return []
    return merge_property_assets(
        map_property_documents(
            property_detail.get("propertyDocuments"),
            property_detail_id=property_detail_id,
        ),
        map_property_photos(
            property_detail.get("propertyPhotos"),
            property_detail_id=property_detail_id,
        ),
    )

# Normalizing Documents
def map_property_documents(
    raw_documents: JsonValue,
    *,
    property_detail_id: str,
) -> list[DocumentRef]:
    if not isinstance(raw_documents, list):
        return []

    documents: list[DocumentRef] = []
    for index, item in enumerate(raw_documents):
        if not isinstance(item, dict):
            continue
        url = non_empty_str(item.get("url")) or non_empty_str(item.get("documentUrl"))
        if url is None:
            continue
        document_type = (
            non_empty_str(item.get("documentType"))
            or non_empty_str(item.get("type"))
            or "DOCUMENT"
        )
        stable_id = (
            non_empty_str(item.get("documentId"))
            or non_empty_str(item.get("id"))
            or _attachment_id(property_detail_id, url)
        )
        storage_filename = non_empty_str(
            item.get("revisedFileName")
        ) or filename_from_url(url, fallback=f"document-{index + 1}.pdf")
        original_filename = (
            non_empty_str(item.get("actualFileName"))
            or non_empty_str(item.get("fileName"))
            or non_empty_str(item.get("originalFilename"))
            or storage_filename
        )
        mime_type = non_empty_str(item.get("mimeType")) or infer_document_mime(
            original_filename
        )
        documents.append(
            DocumentRef(
                document_type=document_type,
                source_url=url,
                source_document_id=stable_id,
                original_filename=original_filename,
                storage_filename=storage_filename,
                mime_type=mime_type,
                is_primary=as_bool(item.get("isPrimary")),
                source_references=[DocumentSourceReference("PROPERTY", stable_id, url)],
            )
        )
    documents.sort(key=lambda doc: doc.source_document_id or doc.source_url)
    return documents

# Normalizing Photos
def map_property_photos(
    raw_photos: JsonValue,
    *,
    property_detail_id: str,
) -> list[DocumentRef]:
    if not isinstance(raw_photos, list):
        return []

    photos: list[DocumentRef] = []
    for index, item in enumerate(raw_photos):
        if not isinstance(item, dict):
            continue
        url = non_empty_str(item.get("fileUrl")) or non_empty_str(item.get("url"))
        if url is None:
            continue
        stable_id = (
            non_empty_str(item.get("fileId"))
            or non_empty_str(item.get("id"))
            or _attachment_id(property_detail_id, url)
        )
        storage_filename = non_empty_str(
            item.get("revisedFileName")
        ) or filename_from_url(url, fallback=f"photo-{index + 1}.jpg")
        original_filename = (
            non_empty_str(item.get("actualFileName"))
            or non_empty_str(item.get("fileName"))
            or storage_filename
        )
        mime_type = non_empty_str(item.get("mimeType")) or infer_photo_mime(
            original_filename
        )
        photos.append(
            DocumentRef(
                document_type="PHOTO",
                source_url=url,
                source_document_id=stable_id,
                original_filename=original_filename,
                storage_filename=storage_filename,
                mime_type=mime_type,
                is_primary=_photo_is_primary(item),
                source_references=[DocumentSourceReference("PROPERTY", stable_id, url)],
            )
        )
    return photos


def _photo_is_primary(item: dict[str, JsonValue]) -> bool | None:
    primary = as_bool(item.get("isMainImage"))
    if primary is not None:
        return primary
    return as_bool(item.get("isPrimary"))


def _attachment_id(owner_id: str, url: str) -> str:
    parts = urlsplit(url)
    path = f"{parts.netloc.lower()}{parts.path}"
    return f"{owner_id}:{hashlib.sha256(path.encode()).hexdigest()}"


def _scoped_filename(owner_id: str, url: str, filename: str) -> str:
    return f"{_attachment_id(owner_id, url).replace(':', '-')[:48]}-{filename}"

# Extracting the Auction Sale Notice
def documents_from_auction_detail(
    detail: dict[str, JsonValue], *, auction_id: str
) -> list[DocumentRef]:
    raw = detail.get("auctionDocuments")
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise ScrapeError("BaankNet auctionDocuments must be a list")
    documents: dict[str, DocumentRef] = {}
    for item in raw:
        if not isinstance(item, dict):
            raise ScrapeError("BaankNet auction document must be an object")
        url = non_empty_str(item.get("url"))
        if not url or urlsplit(url).scheme not in {"https", "http"} or not urlsplit(url).netloc:
            raise ScrapeError("BaankNet auction document requires a valid URL")
        stable_id = _attachment_id(auction_id, url)
        filename = non_empty_str(item.get("filename")) or filename_from_url(url, fallback="document.pdf")
        description = non_empty_str(item.get("description")) or ""
        document_type = "NOTICE" if "sale notice" in description.lower() else "DOCUMENT"
        documents[stable_id] = DocumentRef(
            document_type=document_type,
            source_url=url,
            source_document_id=stable_id,
            original_filename=filename,
            storage_filename=_scoped_filename(auction_id, url, filename_from_url(url, fallback=filename)),
            mime_type=infer_document_mime(filename),
            source_references=[DocumentSourceReference("AUCTION", stable_id, url, auction_id)],
        )
    return [documents[key] for key in sorted(documents)]
