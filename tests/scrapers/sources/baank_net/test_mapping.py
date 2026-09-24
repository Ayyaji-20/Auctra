"""Issue #7: detail extraction and normalized field mapping tests."""

from __future__ import annotations

import json
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from scrapers.sources.baank_net.mapping import (
    as_bool,
    map_area_unit,
    map_indian_state,
    map_ownership_type,
    map_possession_status,
)
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
    no_detail_http,
)
from utils.http_client import HttpResponse


def _detail_responses():
    return [
        mock_urlopen_response(
            body=json.dumps(load_fixture("property_detail_normal.json")).encode()
        ),
        mock_urlopen_response(
            body=json.dumps(load_fixture("detail_normal.json")).encode()
        ),
    ]


@pytest.fixture
def baank_settings() -> Settings:
    return make_settings()


@pytest.fixture
def baank_source_config() -> BaankNetConfig:
    return make_source_config(submit_incomplete_records=False)


def test_listing_normal_maps_listing_and_auction_fields(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
    with no_detail_http(scraper):
        auctions = scraper.parse_response(
            HttpResponse(status_code=200, text="", body=load_fixture("listing_normal.json"))
        )

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.external_id == "293156"
    assert auction.external_property_id == "UBINBLRBLS3654"
    from scrapers.sources.baank_net.urls import source_detail_url

    assert auction.source_url == source_detail_url(293156)
    assert auction.bank_branch == "CHAMRAJPET - BANGALORE-569216"
    assert auction.property.address.line1.startswith("All that piece")
    assert auction.property.address.locality == "UTTARAHALLI"
    assert auction.property.address.district == "Bengaluru Urban"
    assert auction.property.sub_type == "Plot"
    assert auction.possession_status == "Symbolic"
    assert auction.property.occupancy_status == "Symbolic"
    assert auction.currency == "INR"
    assert auction.reserve_price == 6_300_000.0
    assert auction.auction_start_at is not None
    assert auction.emd_amount is None
    assert auction.emd_starts_at is not None
    assert auction.inspection_at is None
    assert auction.source_auction_id == "339016"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("sq yard", "SQYARD"),
        ("square yards", "SQYARD"),
        ("sq feet", "SQFT"),
    ],
)
def test_map_area_unit(raw: str, expected: str):
    assert map_area_unit(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("cold free", "Freehold"),
        ("FREE HOLD", "Freehold"),
        ("leasehold", "Leasehold"),
        ("co-operative", "Cooperative"),
        ("poa", "Power of Attorney"),
        ("Sale Deed", "Sale Deed"),
    ],
)
def test_map_ownership_type(raw: str, expected: str):
    assert map_ownership_type(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("physical", "Physical"),
        ("SYMBOLIC", "Symbolic"),
        ("constructive", "Symbolic"),
    ],
)
def test_map_possession_status(raw: str, expected: str):
    assert map_possession_status(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("MH", "Maharashtra"),
        ("ka", "Karnataka"),
        ("Punjab", "Punjab"),
    ],
)
def test_map_indian_state(raw: str, expected: str):
    assert map_indian_state(raw) == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (True, True),
        ("Yes", True),
        ("corner plot", True),
        ("No", False),
        ("maybe", None),
    ],
)
def test_as_bool_synonyms(raw, expected):
    assert as_bool(raw) == expected


def test_builtup_area_fallback_and_image_ids(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
    with no_detail_http(scraper):
        auctions = scraper.parse_response(
            HttpResponse(
                status_code=200,
                text="",
                body=load_fixture("listing_builtup_area.json"),
            )
        )

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.property.area_value == 1245.0
    assert auction.property.area_unit == "SQFT"
    assert auction.property.built_up_area is not None
    assert auction.property.built_up_area.value == 1245.0
    assert auction.auction_start_at is None
    assert len(auction.property.images) == 1
    assert auction.property.images[0].source_document_id == "291832:621079"


def test_missing_required_records_error_with_source_context(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")

    mapped = scraper._try_map_item(
        {
            "propertyDetailId": 999001,
            "bankName": "",
            "cityName": "Bengaluru",
            "stateName": "Karnataka",
            "locality": "Indiranagar",
            "propertyTitle": "x",
        }
    )

    assert mapped is None
    assert len(scraper.mapping_errors) == 1
    error = scraper.mapping_errors[0]
    assert error["propertyDetailId"] == "999001"
    assert error["reason"] == "missing required fields"
    assert "bankName" in error["fields"]


def test_incomplete_optional_fields_remain_nullable(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
    with no_detail_http(scraper):
        auctions = scraper.parse_response(
            HttpResponse(
                status_code=200,
                text="",
                body=load_fixture("listing_missing_optional.json"),
            )
        )

    auction = auctions[0]
    assert auction.auction_start_at is None
    assert auction.emd_amount is None
    assert auction.contact_name is None
    assert auction.property.area_value is None
    assert auction.bank_branch == "RAJAJINAGAR IIND STAGE-549771"


@patch("utils.http_client.urlopen")
def test_detail_fills_empty_branch_and_property_id(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    mock_urlopen.side_effect = _detail_responses()

    scraper = BaankNetScraper(settings, source_config=make_source_config())
    scraper.output_file = str(tmp_path / "out.json")
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.bank_branch == "INDIRANAGAR - BANGALORE-560038"
    assert auction.external_property_id == "UBINBLRTEST295100"
    assert len(auction.documents) == 3
    assert any(doc.is_primary is True for doc in auction.documents)
    assert mock_urlopen.call_count == 2


@patch("utils.http_client.urlopen")
def test_detail_failure_keeps_listing_record(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    fp = BytesIO(b"gone")
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://baanknet.com/api/v1/property/detail/295100",
        code=404,
        msg="Not Found",
        hdrs={},  # type: ignore[arg-type]
        fp=fp,  # type: ignore[arg-type]
    )

    scraper = BaankNetScraper(settings, source_config=make_source_config())
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].external_id == "295100"
    assert auctions[0].bank_branch is None
    assert auctions[0].external_property_id is None
    assert auctions[0].documents == []


@patch("utils.http_client.urlopen")
def test_detail_malformed_keeps_listing_record(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    mock_urlopen.side_effect = [
        mock_urlopen_response(
            body=json.dumps(load_fixture("property_detail_normal.json")).encode()
        ),
        mock_urlopen_response(
            body=json.dumps(load_fixture("detail_malformed.json")).encode()
        ),
    ]

    scraper = BaankNetScraper(settings, source_config=make_source_config())
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].bank_branch is None
    assert len(auctions[0].documents) == 3


def test_listing_used_when_detail_apis_return_nothing(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    scraper = BaankNetScraper(settings, source_config=make_source_config())
    with (
        patch.object(scraper, "_fetch_detail_record", return_value=None) as mock_detail,
        patch.object(
            scraper, "_fetch_property_detail_record", return_value=None
        ) as mock_property,
    ):
        page = scraper._parse_discovery_page(load_fixture("listing_normal.json"), 1)
        auctions = scraper._map_listing_refs(page.listing_refs)

    assert auctions[0].bank_branch == "CHAMRAJPET - BANGALORE-569216"
    mock_detail.assert_called_once_with("293156")
    mock_property.assert_called_once_with("293156")


def test_property_detail_wins_over_listing_and_detail(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    scraper = BaankNetScraper(settings, source_config=make_source_config())
    with (
        patch.object(
            scraper,
            "_fetch_property_detail_record",
            return_value={
                "bankName": "Union Bank of India",
                "cityName": "Bengaluru",
                "stateName": "Karnataka",
                "propertyAddress": "PD address line",
                "branch": "PD BRANCH",
                "propertyUniqueId": "PD-UNIQUE",
                "area": 5,
                "builtUpArea": 1089,
                "measurementAbb": "sq feet",
            },
        ) as mock_property,
        patch.object(
            scraper,
            "_fetch_detail_record",
            return_value={
                "branch": "DETAIL BRANCH",
                "propertyAddress": "Detail address",
                "bankPropertyId": "DETAIL-ID",
            },
        ) as mock_detail,
    ):
        page = scraper._parse_discovery_page(load_fixture("listing_normal.json"), 1)
        auctions = scraper._map_listing_refs(page.listing_refs)

    auction = auctions[0]
    assert auction.bank_branch == "PD BRANCH"
    assert auction.external_property_id == "PD-UNIQUE"
    assert auction.property.address.line1 == "PD address line"
    assert auction.property.area_value == 1089.0
    assert auction.property.built_up_area is not None
    assert auction.property.built_up_area.value == 1089.0
    assert auction.property.carpet_area is not None
    assert auction.property.carpet_area.value == 5.0
    mock_property.assert_called_once_with("293156")
    mock_detail.assert_called_once_with("293156")


def test_required_missing_does_not_call_detail(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(submit_incomplete_records=False)
    scraper = BaankNetScraper(settings, source_config=source_config)
    with (
        patch.object(scraper, "_fetch_detail_record") as mock_detail,
        patch.object(scraper, "_fetch_property_detail_record") as mock_property,
    ):
        page = scraper._parse_discovery_page(
            load_fixture("listing_missing_required.json"), 1
        )
        auctions = scraper._map_listing_refs(page.listing_refs)

    assert auctions == []
    mock_detail.assert_not_called()
    mock_property.assert_not_called()


def test_incomplete_listing_with_id_still_fetches_details(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = make_source_config(submit_incomplete_records=False)
    scraper = BaankNetScraper(settings, source_config=source_config)
    listing = load_fixture("listing_missing_branch.json")
    listing["data"]["data"][0]["_source"]["bankName"] = ""
    with (
        patch.object(scraper, "_fetch_detail_record", return_value=None) as mock_detail,
        patch.object(
            scraper, "_fetch_property_detail_record", return_value=None
        ) as mock_property,
    ):
        page = scraper._parse_discovery_page(listing, 1)
        with pytest.raises(ScrapeError, match="none had the required fields"):
            scraper._map_listing_refs(page.listing_refs)

    mock_detail.assert_called_once_with("295100")
    mock_property.assert_called_once_with("295100")


@patch("utils.http_client.urlopen")
def test_every_mapped_listing_fetches_both_detail_apis(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    mock_urlopen.side_effect = _detail_responses()

    scraper = BaankNetScraper(settings, source_config=make_source_config())
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].bank_branch == "INDIRANAGAR - BANGALORE-560038"
    assert mock_urlopen.call_count == 2


def test_mixed_page_keeps_valid_and_records_mapping_errors(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    output_path = tmp_path / "out.json"
    scraper.output_file = str(output_path)
    normal = load_fixture("listing_normal.json")["data"]["data"][0]
    invalid = {
        "_id": "bad",
        "_source": {
            "propertyDetailId": 888001,
            "bankName": "",
            "cityName": "Bengaluru",
            "stateName": "Karnataka",
            "locality": "Indiranagar",
            "propertyTitle": "x",
        },
    }
    body = {
        "data": {
            "data": [normal, invalid],
            "total": 2,
            "currentPage": 1,
            "totalPages": 1,
        }
    }
    with no_detail_http(scraper):
        auctions = scraper.parse_response(
            HttpResponse(status_code=200, text="", body=body)
        )

    assert len(auctions) == 1
    assert auctions[0].external_id == "293156"
    assert len(scraper.mapping_errors) == 1
    assert scraper.mapping_errors[0]["propertyDetailId"] == "888001"

    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["mappingErrors"] == scraper.mapping_errors
    assert payload["count"] == 2


def test_image_document_ids_available_for_listing_hash(
    baank_settings, baank_source_config, tmp_path
):
    from ingestion.v1.hashes import listing_hash

    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
    with no_detail_http(scraper):
        auctions = scraper.parse_response(
            HttpResponse(
                status_code=200,
                text="",
                body=load_fixture("listing_builtup_area.json"),
            )
        )
    auction = auctions[0]

    assert auction.image_document_ids() == ["291832:621079"]

    with_ids = listing_hash(auction, image_ids=auction.image_document_ids())
    without_ids = listing_hash(auction, image_ids=[])
    assert with_ids != without_ids


def test_image_document_ids_include_photo_documents_not_notices():
    from models.auction import (
        Address,
        AuctionSubmission,
        DocumentRef,
        ImageRef,
        PropertySubmission,
    )

    auction = AuctionSubmission(
        source_name="BAANKNET",
        external_id="295100",
        bank_name="Union Bank of India",
        property=PropertySubmission(
            property_type="OTHER",
            address=Address(line1="Jayanagar", city="Bengaluru", state="Karnataka"),
            images=[ImageRef(url="https://cdn.example.com/a.jpg", source_document_id="list:1")],
        ),
        source_url="https://baanknet.com/property-detail/295100",
        documents=[
            DocumentRef(
                document_type="NOTICE",
                source_url="https://cdn.example.com/notice.pdf",
                source_document_id="notice",
            ),
            DocumentRef(
                document_type="PHOTO",
                source_url="https://cdn.example.com/b.jpg",
                source_document_id="pd:1",
            ),
        ],
    )

    assert auction.image_document_ids() == ["list:1", "pd:1"]
