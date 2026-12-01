"""Pure tests for property-detail document mapping."""

from __future__ import annotations

from scrapers.sources.baank_net.detail_enrichment import (
    map_property_documents,
    map_property_photos,
)
from scrapers.sources.baank_net.mapping.record import map_baanknet_item
from tests.scrapers.sources.baank_net.helpers import load_fixture


def test_map_property_documents_extracts_urls_and_types():
    raw = load_fixture("property_detail_normal.json")["data"]["propertyDocuments"]

    documents = map_property_documents(raw, property_detail_id="295100")

    assert len(documents) == 2
    assert documents[0].document_type == "NOTICE"
    assert documents[0].source_url.endswith("auction-notice.pdf")
    assert documents[0].source_document_id == "295100:notice"
    assert documents[1].document_type == "PHOTO"


def test_map_baanknet_item_sets_documents_not_npa():
    listing = load_fixture("listing_missing_branch.json")["data"]["data"][0]["_source"]
    property_detail = load_fixture("property_detail_normal.json")["data"]

    outcome = map_baanknet_item(
        listing,
        property_detail=property_detail,
        allow_incomplete=True,
    )
    auction = outcome.auction
    assert auction is not None
    assert auction.external_property_id == "UBINBLRTEST295100"
    assert auction.indicative_market_value == 9000000.0
    assert len(auction.documents) == 3
    assert any(doc.is_primary is True for doc in auction.documents)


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


def test_map_property_documents_prefers_actual_file_name_for_display():
    raw = [
        {
            "documentType": "NOTICE",
            "url": "https://cdn.example.com/files/265447.pdf",
            "actualFileName": "sale notice long human label.pdf",
            "revisedFileName": "265447.pdf",
            "documentId": "230549:notice",
        }
    ]

    documents = map_property_documents(raw, property_detail_id="230549")

    assert documents[0].original_filename == "sale notice long human label.pdf"
    assert documents[0].storage_filename == "265447.pdf"


def test_map_property_documents_falls_back_to_revised_file_name():
    raw = [
        {
            "documentType": "NOTICE",
            "url": "https://cdn.example.com/files/265447.pdf",
            "revisedFileName": "265447.pdf",
            "documentId": "230549:notice",
        }
    ]

    documents = map_property_documents(raw, property_detail_id="230549")

    assert documents[0].original_filename == "265447.pdf"
    assert documents[0].storage_filename == "265447.pdf"


def test_map_property_photos_prefers_actual_file_name_for_display():
    raw = [
        {
            "fileUrl": "https://cdn.example.com/655303.jpeg",
            "actualFileName": "WhatsApp Image 2026-09-23 at 4.51.25 PM.jpeg",
            "revisedFileName": "655303.jpeg",
            "fileId": "655303",
        }
    ]

    photos = map_property_photos(raw, property_detail_id="298799")

    assert photos[0].original_filename == "WhatsApp Image 2026-09-23 at 4.51.25 PM.jpeg"
    assert photos[0].storage_filename == "655303.jpeg"


def test_map_property_photos_maps_main_image_to_is_primary():
    raw = [
        {
            "fileUrl": "https://cdn.example.com/photo.jpg",
            "revisedFileName": "front.jpg",
            "fileId": "635804",
            "isMainImage": True,
        }
    ]

    photos = map_property_photos(raw, property_detail_id="295517")

    assert photos[0].is_primary is True
