"""Pure detail and property-detail API enrichment (no HTTP)."""

from __future__ import annotations

from models.auction import AuctionSubmission, DocumentRef
from scrapers.sources.baank_net.mapping import (
    apply_detail_enrichment,
    as_float,
    non_empty_str,
)
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net.parsing import require_detail_data
from utils.json_types import JsonValue


def detail_record(body: JsonValue) -> dict[str, JsonValue] | None:
    if not isinstance(body, dict):
        return None
    try:
        return require_detail_data(body)
    except ScrapeError:
        return None


def property_detail_record(body: JsonValue) -> dict[str, JsonValue] | None:
    return detail_record(body)


def enrich_from_detail_api(
    auction: AuctionSubmission,
    detail: dict[str, JsonValue],
) -> AuctionSubmission:
    return apply_detail_enrichment(auction, detail)


def enrich_from_property_detail_api(
    auction: AuctionSubmission,
    property_detail: dict[str, JsonValue],
    *,
    property_detail_id: str,
) -> AuctionSubmission:
    if auction.external_property_id is None:
        auction.external_property_id = non_empty_str(
            property_detail.get("propertyUniqueId")
        ) or non_empty_str(property_detail.get("bankPropertyId"))
    if auction.indicative_market_value is None:
        auction.indicative_market_value = as_float(property_detail.get("npaAmount"))
    auction.documents = map_property_documents(
        property_detail.get("propertyDocuments"),
        property_detail_id=property_detail_id,
    )
    return auction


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
        documents.append(
            DocumentRef(
                document_type=document_type,
                source_url=url,
                source_document_id=stable_id,
                original_filename=non_empty_str(item.get("fileName"))
                or non_empty_str(item.get("originalFilename")),
                mime_type=non_empty_str(item.get("mimeType")),
            )
        )
    documents.sort(key=lambda doc: doc.source_document_id or doc.source_url)
    return documents
