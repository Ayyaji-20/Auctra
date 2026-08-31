"""Issue #7: detail extraction and normalized field mapping tests."""

from __future__ import annotations

import json
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    mock_urlopen_response,
)
from utils.http_client import HttpResponse


@pytest.fixture
def baank_settings() -> Settings:
    return make_settings()


@pytest.fixture
def baank_source_config() -> BaankNetConfig:
    return make_source_config(fetch_detail=False)


def _make_scraper(
    settings: Settings,
    *,
    source_config: BaankNetConfig | None = None,
) -> BaankNetScraper:
    return BaankNetScraper(
        settings,
        source_config=source_config or make_source_config(fetch_detail=False),
    )


def test_listing_normal_maps_listing_and_auction_fields(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
    auctions = scraper.parse_response(
        HttpResponse(status_code=200, text="", body=load_fixture("listing_normal.json"))
    )

    assert len(auctions) == 1
    auction = auctions[0]
    # Listing / property identity and attributes
    assert auction.external_id == "293156"
    assert auction.external_property_id == "UBINBLRBLS3654"
    assert auction.source_url == "https://baanknet.com/property-detail/293156"
    assert auction.bank_branch == "CHAMRAJPET - BANGALORE-569216"
    assert auction.possession_status == "Symbolic"
    assert auction.property.occupancy_status == "Symbolic"
    assert auction.currency == "INR"
    # Auction-event fields
    assert auction.reserve_price == 6_300_000.0
    assert auction.auction_start_at is not None
    assert auction.emd_amount is None
    assert auction.inspection_at is None


def test_builtup_area_fallback_and_image_ids(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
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
    source_config = BaankNetConfig(_env_file=None, fetch_detail=True)
    detail_body = json.dumps(load_fixture("detail_normal.json")).encode()
    mock_urlopen.return_value = mock_urlopen_response(body=detail_body)

    scraper = BaankNetScraper(settings, source_config=source_config)
    scraper.output_file = str(tmp_path / "out.json")
    listing = load_fixture("listing_missing_branch.json")
    # Bypass parse_response listing HTTP; map refs directly after page parse.
    page = scraper._parse_discovery_page(listing, 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.bank_branch == "INDIRANAGAR - BANGALORE-560038"
    assert auction.external_property_id == "UBINBLRTEST295100"
    mock_urlopen.assert_called_once()


@patch("utils.http_client.urlopen")
def test_detail_failure_keeps_listing_record(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    source_config = BaankNetConfig(_env_file=None, fetch_detail=True)
    fp = BytesIO(b"gone")
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://baanknet.com/api/v1/property/detail/295100",
        code=404,
        msg="Not Found",
        hdrs={},  # type: ignore[arg-type]
        fp=fp,  # type: ignore[arg-type]
    )

    scraper = BaankNetScraper(settings, source_config=source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].external_id == "295100"
    assert auctions[0].bank_branch is None
    assert auctions[0].external_property_id is None


@patch("utils.http_client.urlopen")
def test_detail_malformed_keeps_listing_record(mock_urlopen, tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    source_config = BaankNetConfig(_env_file=None, fetch_detail=True)
    mock_urlopen.return_value = mock_urlopen_response(
        body=json.dumps(load_fixture("detail_malformed.json")).encode()
    )

    scraper = BaankNetScraper(settings, source_config=source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].bank_branch is None


def test_listing_wins_over_detail_branch(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = BaankNetConfig(_env_file=None, fetch_detail=True)
    scraper = BaankNetScraper(settings, source_config=source_config)
    # Listing already has branch; enrichment should not be requested.
    with patch.object(scraper, "_fetch_detail") as mock_fetch:
        page = scraper._parse_discovery_page(load_fixture("listing_normal.json"), 1)
        auctions = scraper._map_listing_refs(page.listing_refs)

    assert auctions[0].bank_branch == "CHAMRAJPET - BANGALORE-569216"
    mock_fetch.assert_not_called()


def test_required_missing_does_not_call_detail(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = BaankNetConfig(_env_file=None, fetch_detail=True)
    scraper = BaankNetScraper(settings, source_config=source_config)
    with patch.object(scraper, "_fetch_detail") as mock_fetch:
        page = scraper._parse_discovery_page(
            load_fixture("listing_missing_required.json"), 1
        )
        auctions = scraper._map_listing_refs(page.listing_refs)

    assert auctions == []
    mock_fetch.assert_not_called()


@patch("utils.http_client.urlopen")
def test_detail_enrichment_on_by_default_fetches_when_needed(mock_urlopen, tmp_path):
    """Default source config fetches detail only when listing omits optional fields."""
    settings = Settings(scraper_request_delay_seconds=0.01, http_retries=0, _env_file=None)
    source_config = BaankNetConfig(_env_file=None)
    assert source_config.fetch_detail is True
    mock_urlopen.return_value = mock_urlopen_response(
        body=json.dumps(load_fixture("detail_normal.json")).encode()
    )

    scraper = BaankNetScraper(settings, source_config=source_config)
    page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
    auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].bank_branch == "INDIRANAGAR - BANGALORE-560038"
    mock_urlopen.assert_called_once()


def test_detail_enrichment_disabled_skips_fetch(tmp_path):
    settings = Settings(scraper_request_delay_seconds=0.01, _env_file=None)
    source_config = BaankNetConfig(_env_file=None, fetch_detail=False)
    scraper = BaankNetScraper(settings, source_config=source_config)
    with patch.object(scraper, "_fetch_detail") as mock_fetch:
        page = scraper._parse_discovery_page(load_fixture("listing_missing_branch.json"), 1)
        auctions = scraper._map_listing_refs(page.listing_refs)

    assert len(auctions) == 1
    assert auctions[0].bank_branch is None
    mock_fetch.assert_not_called()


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
