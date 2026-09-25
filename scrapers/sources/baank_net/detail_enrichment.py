"""Parse BaankNet detail envelopes and map property documents/photos."""

from __future__ import annotations

from models.auction import DocumentRef
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.mapping import as_bool, non_empty_str
from scrapers.sources.baank_net.parsing import require_detail_data
from utils.asset_mime import filename_from_url, infer_document_mime, infer_photo_mime
from utils.json_types import JsonValue


def detail_record(body: JsonValue) -> dict[str, JsonValue] | None:
    if not isinstance(body, dict):
        return None
    try:
        return require_detail_data(body)
    except ScrapeError:
        return None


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
            or f"{property_detail_id}:doc:{index + 1}"
        )
        storage_filename = (
            non_empty_str(item.get("revisedFileName"))
            or filename_from_url(url, fallback=f"document-{index + 1}.pdf")
        )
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
            )
        )
    documents.sort(key=lambda doc: doc.source_document_id or doc.source_url)
    return documents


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
            or f"{property_detail_id}:photo:{index + 1}"
        )
        storage_filename = (
            non_empty_str(item.get("revisedFileName"))
            or filename_from_url(url, fallback=f"photo-{index + 1}.jpg")
        )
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
            )
        )
    return photos


def _photo_is_primary(item: dict[str, JsonValue]) -> bool | None:
    primary = as_bool(item.get("isMainImage"))
    if primary is not None:
        return primary
    return as_bool(item.get("isPrimary"))
