from datetime import datetime
from pathlib import Path

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_settings,
    make_source_config,
    no_detail_http,
)
from utils.http_client import HttpResponse


@pytest.fixture
def baank_settings() -> Settings:
    return make_settings()


@pytest.fixture
def baank_source_config() -> BaankNetConfig:
    return make_source_config()


def _parse_fixture(scraper: BaankNetScraper, name: str, tmp_path: Path):
    scraper.output_file = str(tmp_path / "out.json")
    body = load_fixture(name)
    response = HttpResponse(status_code=200, text="", body=body)
    with no_detail_http(scraper):
        return scraper.parse_response(response)


def test_listing_normal_maps_ids_url_price_dates_area_location(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    auctions = _parse_fixture(scraper, "listing_normal.json", tmp_path)

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.source_name == "BAANKNET"
    assert auction.external_id == "293156"
    assert auction.external_property_id == "UBINBLRBLS3654"
    from scrapers.sources.baank_net.urls import source_detail_url

    assert auction.source_url == source_detail_url(293156)
    assert auction.bank_name == "Union Bank of India"
    assert auction.property.property_type == "LAND_PLOT"
    assert auction.property.address.line1.startswith("All that piece")
    assert auction.property.address.locality == "UTTARAHALLI"
    assert auction.property.address.district == "Bengaluru Urban"
    assert auction.property.address.city == "Bengaluru"
    assert auction.property.address.state == "Karnataka"
    assert auction.property.address.postal_code == "560098"
    assert auction.reserve_price == 6_300_000.0
    assert auction.property.area_value == 1000.0
    assert auction.property.area_unit == "SQFT"
    assert auction.auction_start_at == datetime.fromisoformat(
        "2026-09-10T06:30:00+00:00"
    )
    assert auction.auction_end_at == datetime.fromisoformat(
        "2026-09-10T11:30:00+00:00"
    )
    assert auction.emd_deadline_at == datetime.fromisoformat(
        "2026-09-10T06:30:00+00:00"
    )
    assert auction.bank_branch == "CHAMRAJPET - BANGALORE-569216"
    assert auction.possession_status == "Symbolic"
    assert auction.currency == "INR"
    assert auction.property.title == (
        "1000 sq feet Plot for sale in UTTARAHALLI Bengaluru"
    )
    assert auction.property.description.startswith(
        "All that piece and parcel of the residential property"
    )


def test_listing_missing_optional_fields_still_maps(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    auctions = _parse_fixture(scraper, "listing_missing_optional.json", tmp_path)

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.external_id == "289007"
    assert auction.external_property_id == "UBINBLRBLN4900"
    assert auction.property.property_type == "RESIDENTIAL_HOUSE"
    assert auction.property.address.line1.startswith("All that piece")
    assert auction.reserve_price == 4_109_750.0
    assert auction.property.area_value is None
    assert auction.property.area_unit is None
    assert auction.auction_start_at is None
    assert auction.auction_end_at is None
    assert auction.emd_deadline_at is None
    assert auction.emd_amount is None


def test_listing_type_token_locality_uses_property_title(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    auctions = _parse_fixture(scraper, "listing_line1_type_token.json", tmp_path)

    assert len(auctions) == 1
    auction = auctions[0]
    assert auction.external_id == "293890"
    assert auction.property.address.line1.startswith(
        "All that piece and parcel of the immovable property"
    )
    assert auction.property.address.line1 != "RESIDENTIAL"
    assert auction.property.area_value is None
    assert auction.auction_start_at is None


def test_listing_missing_required_field_fails_run(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "out.json")
    body = load_fixture("listing_missing_required.json")
    response = HttpResponse(status_code=200, text="", body=body)

    with pytest.raises(ScrapeError, match="none had the required fields"):
        with no_detail_http(scraper):
            scraper.parse_response(response)


def test_malformed_envelope_raises_scrape_error(baank_settings, baank_source_config):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    body = load_fixture("listing_malformed_envelope.json")

    with pytest.raises(ScrapeError, match="property list"):
        scraper._extract_properties(body)
