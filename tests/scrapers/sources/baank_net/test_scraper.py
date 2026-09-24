import json
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError as UrllibHTTPError

import pytest

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetConfig, BaankNetScraper
from tests.scrapers.sources.baank_net.helpers import (
    load_fixture,
    make_scraper,
    make_settings,
    make_source_config,
    make_filtered_source_config,
    mock_urlopen_response,
    no_detail_http,
    urlopen_side_effect_for_scrape,
)
from utils.http_client import HttpResponse


def test_run_output_file_is_unique_per_client_run(tmp_path):
    source_config = make_source_config(output_dir=str(tmp_path / "discoveries"))
    scraper = BaankNetScraper(
        make_settings(),
        source_config=source_config,
    )

    scraper._configure_run_output_file("run-one")

    assert scraper.output_file == str(
        tmp_path / "discoveries" / "discoveries" / "run-one.json"
    )


def test_explicit_output_file_is_preserved(tmp_path):
    source_config = make_source_config(output_dir=str(tmp_path / "discoveries"))
    scraper = BaankNetScraper(
        make_settings(),
        source_config=source_config,
    )
    explicit_path = tmp_path / "custom.json"
    scraper.output_file = str(explicit_path)

    scraper._configure_run_output_file("run-one")

    assert scraper.output_file == str(explicit_path)


def _sample_property(
    *,
    property_detail_id: int = 1001,
    bank_name: str = "Union Bank of India",
    city_name: str = "Bengaluru",
    state_name: str = "Karnataka",
    locality: str | None = "Indiranagar",
    property_title: str | None = "Residential Plot",
    property_price: int = 5_500_000,
) -> dict:
    return {
        "propertyDetailId": property_detail_id,
        "propertyUniqueId": f"UBINTEST{property_detail_id}",
        "bankName": bank_name,
        "departmentName": "TEST BRANCH",
        "cityName": city_name,
        "stateName": state_name,
        "locality": locality,
        "propertyTitle": property_title,
        "propertyPrice": property_price,
        "pincode": "560038",
    }


def _listing_response(
    *properties: dict,
    current_page: int = 1,
    total_pages: int = 1,
    total: int | None = None,
) -> dict:
    return {
        "data": {
            "data": [{"_source": property_item} for property_item in properties],
            "currentPage": current_page,
            "totalPages": total_pages,
            "total": len(properties) if total is None else total,
        }
    }


@pytest.fixture
def baank_settings() -> Settings:
    return make_settings()


@pytest.fixture
def baank_source_config() -> BaankNetConfig:
    return make_filtered_source_config(submit_incomplete_records=False)


def test_extract_properties_parses_source_envelope(baank_settings, baank_source_config):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    body = _listing_response(_sample_property())

    properties = scraper._extract_properties(body)

    assert len(properties) == 1
    assert properties[0]["propertyDetailId"] == 1001


def test_extract_properties_raises_on_invalid_body(baank_settings, baank_source_config):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)

    with pytest.raises(ScrapeError, match="JSON object"):
        scraper._extract_properties([])

    with pytest.raises(ScrapeError, match="property list"):
        scraper._extract_properties({"data": {"data": "not-a-list"}})


def test_try_map_item_maps_required_fields(baank_settings, baank_source_config):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)

    auction = scraper._try_map_item(_sample_property())

    assert auction is not None
    assert auction.external_id == "1001"
    assert auction.bank_name == "Union Bank of India"
    assert auction.property.address.city == "Bengaluru"
    assert auction.property.address.state == "Karnataka"
    assert auction.property.address.line1 == "Residential Plot"
    assert auction.property.address.locality == "Indiranagar"
    assert auction.reserve_price == 5_500_000.0
    from scrapers.sources.baank_net.urls import source_detail_url

    assert auction.source_url == source_detail_url(1001)


def test_try_map_item_skips_missing_required_fields(baank_settings, baank_source_config):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)

    missing_bank = _sample_property(bank_name="")
    missing_address = _sample_property(locality=None, property_title=None)
    missing_address["borrowerAddress"] = None

    assert scraper._try_map_item(missing_bank) is None
    assert scraper._try_map_item(missing_address) is None
    assert scraper._try_map_item({"propertyDetailId": 999}) is None


def test_parse_response_keeps_all_page_hits(baank_settings, baank_source_config, tmp_path):
    # LIMIT is page size for the API request, not a post-parse truncate cap.
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "baank_net_properties.json")
    limit = baank_source_config.page_size
    properties = [
        _sample_property(property_detail_id=1000 + index)
        for index in range(limit + 3)
    ]
    response = HttpResponse(
        status_code=200,
        text="",
        body=_listing_response(*properties),
    )

    with no_detail_http(scraper):
        auctions = scraper.parse_response(response)

    assert len(auctions) == limit + 3


def test_parse_response_skips_malformed_and_keeps_valid(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "baank_net_properties.json")
    valid = _sample_property(property_detail_id=2001)
    invalid = _sample_property(
        property_detail_id=2002,
        bank_name="",
    )
    response = HttpResponse(
        status_code=200,
        text="",
        body=_listing_response(valid, invalid),
    )

    with no_detail_http(scraper):
        auctions = scraper.parse_response(response)

    assert len(auctions) == 1
    assert auctions[0].external_id == "2001"


def test_parse_response_skips_duplicate_listing_id(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "baank_net_properties.json")
    duplicate = _sample_property(property_detail_id=3001)
    response = HttpResponse(
        status_code=200,
        text="",
        body=_listing_response(duplicate, duplicate),
    )

    with no_detail_http(scraper):
        auctions = scraper.parse_response(response)

    assert len(auctions) == 1
    assert auctions[0].external_id == "3001"


def test_build_payload_includes_launch_scope_filters(
    baank_settings, baank_source_config
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)

    payload = scraper.build_payload()

    assert payload["search"] == {
        "cityId": baank_source_config.city_id,
        "bankId": baank_source_config.bank_id,
    }
    assert payload["page"] == baank_source_config.start_page
    assert payload["limit"] == baank_source_config.page_size


def test_build_payload_uses_source_config_overrides():
    source_config = make_source_config(
        city_id=9999,
        bank_id=22,
        city_name="Test City",
        bank_name="Test Bank",
        start_page=2,
        page_size=5,
    )
    scraper = make_scraper(source_config=source_config)

    payload = scraper.build_payload()

    assert payload["search"] == {"cityId": 9999, "bankId": 22}
    assert payload["page"] == 2
    assert payload["limit"] == 5


def test_build_payload_omits_launch_filters_when_unconfigured():
    scraper = make_scraper(source_config=make_source_config())

    payload = scraper.build_payload()

    assert payload["search"] == {}


def test_build_payload_omits_launch_filters_when_only_city_is_set():
    scraper = make_scraper(
        source_config=make_source_config(city_id=3974, city_name="Bengaluru"),
    )

    payload = scraper.build_payload()

    assert payload["search"] == {}


def test_save_raw_json_includes_limited_run_metadata(
    baank_settings, baank_source_config, tmp_path
):
    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    output_path = tmp_path / "baank_net_properties.json"
    scraper.output_file = str(output_path)

    scraper.save_raw_json([_sample_property()])

    payload = json.loads(output_path.read_text(encoding="utf-8"))
    assert payload["source"] == "baank_net"
    assert payload["runMode"] == "LIMITED"
    assert payload["runState"] == "limited"
    assert payload["isComplete"] is False
    assert payload["pageSize"] == baank_source_config.page_size
    assert payload["filters"]["cityName"] == baank_source_config.city_name
    assert payload["filters"]["bankName"] == baank_source_config.bank_name
    assert payload["count"] == 1
    assert payload["durationSeconds"] >= 0
    assert len(payload["listingRefs"]) == 1
    assert len(payload["properties"]) == 1


@patch("utils.http_client.urlopen")
def test_run_writes_raw_json_and_returns_auctions(
    mock_urlopen, baank_settings, baank_source_config, tmp_path
):
    body = json.dumps(_listing_response(_sample_property())).encode()
    side_effect = urlopen_side_effect_for_scrape(body)
    mock_urlopen.side_effect = side_effect

    scraper = BaankNetScraper(baank_settings, source_config=baank_source_config)
    scraper.output_file = str(tmp_path / "baank_net_properties.json")

    auctions = scraper.run()

    assert mock_urlopen.call_count == len(side_effect)
    assert len(auctions) == 1
    assert (tmp_path / "baank_net_properties.json").exists()


@patch("utils.http_client.urlopen")
def test_run_raises_scrape_error_on_http_failure(
    mock_urlopen, tmp_path
):
    settings = make_settings(http_retries=0)
    fp = BytesIO(b"internal error")
    mock_urlopen.side_effect = UrllibHTTPError(
        url="https://baanknet.com/api/v1/property/detail/property-filter",
        code=500,
        msg="Internal Server Error",
        hdrs={},  # type: ignore[arg-type]
        fp=fp,  # type: ignore[arg-type]
    )

    scraper = make_scraper(
        app_settings=settings,
    )
    scraper.output_file = str(tmp_path / "baank_net_properties.json")

    with pytest.raises(ScrapeError, match="HTTP request failed"):
        scraper.run()

    payload = json.loads(
        (tmp_path / "baank_net_properties.json").read_text(encoding="utf-8")
    )
    assert payload["runState"] == "failed"
    assert payload["stopReason"] == "transport_error"
    assert payload["durationSeconds"] >= 0
