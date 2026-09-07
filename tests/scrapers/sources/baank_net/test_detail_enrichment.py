"""Pure tests for property-detail document mapping."""

from __future__ import annotations

from scrapers.sources.baank_net.detail_enrichment import (
    enrich_from_property_detail_api,
    map_property_documents,
    map_property_photos,
)
from tests.scrapers.sources.baank_net.helpers import load_fixture


def test_map_property_documents_extracts_urls_and_types():
    raw = load_fixture("property_detail_normal.json")["data"]["propertyDocuments"]

    documents = map_property_documents(raw, property_detail_id="295100")

    assert len(documents) == 2
    assert documents[0].document_type == "NOTICE"
    assert documents[0].source_url.endswith("auction-notice.pdf")
    assert documents[0].source_document_id == "295100:notice"
    assert documents[1].document_type == "PHOTO"


def test_enrich_from_property_detail_api_sets_documents_and_npa():
    from scrapers.sources.baank_net.record_mapper import map_listing_item

    listing = load_fixture("listing_missing_branch.json")["data"]["data"][0]["_source"]
    outcome = map_listing_item(listing, allow_incomplete=True)
    assert outcome.auction is not None
    auction = outcome.auction
    assert auction.documents == []

    property_detail = load_fixture("property_detail_normal.json")["data"]
    enriched = enrich_from_property_detail_api(
        auction,
        property_detail,
        property_detail_id="295100",
    )

    assert enriched.external_property_id == "UBINBLRTEST295100"
    assert enriched.indicative_market_value == 6_300_000.0
    assert len(enriched.documents) == 2


def test_map_property_photos_extracts_file_urls():
    raw = [
        {
            "fileUrl": "https://cdn.example.com/photo.jpg",
            "revisedFileName": "front.jpg",
            "fileId": "635804",
        }
    ]

    photos = map_property_photos(raw, property_detail_id="295517")

    assert len(photos) == 1
    assert photos[0].document_type == "PHOTO"
    assert photos[0].mime_type == "image/jpeg"
    assert photos[0].source_document_id == "635804"
