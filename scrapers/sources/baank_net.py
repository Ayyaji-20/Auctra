from __future__ import annotations

import json
from pathlib import Path
from typing import ClassVar

from config.settings import Settings
from models.auction import Address, AuctionSubmission, PropertySubmission
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from utils.http_client import HttpResponse
from utils.json_types import JsonValue

# BaankNet listing API (same call the website uses on /property-listing).
LISTING_PATH = "/detail/property-filter"
OUTPUT_FILE = "baank_net_properties.json"


class BaankNetScraper(BaseScraper):
    # Child scraper for baanknet.com — one endpoint, configurable limit, one JSON file.

    scraper_name: ClassVar[str] = "baank_net"
    endpoint: ClassVar[str] = "https://baanknet.com/api/v1/property"
    requires_api_key: ClassVar[bool] = False

    def __init__(self, settings: Settings):
        super().__init__(settings)
        self.output_file = OUTPUT_FILE
        self.city_id = settings.baank_net_city_id
        self.city_name = settings.baank_net_city_name
        self.bank_id = settings.baank_net_bank_id
        self.bank_name = settings.baank_net_bank_name
        self.page = settings.baank_net_page
        self.limit = settings.baank_net_limit

    def build_headers(self) -> dict[str, str]:
        # Browser-like headers so the public API accepts the request.
        return {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/120.0.0.0 Safari/537.36"
            ),
            "Accept": "application/json",
            "Origin": "https://baanknet.com",
            "Referer": "https://baanknet.com/property-listing",
        }

    def build_payload(self) -> JsonValue:
        # POST body for the configured launch scope and development limit.
        return {
            "search": self._launch_scope_filters(),
            "range": {},
            "sort": {"type": "mostrecent", "postedSince": ""},
            "page": self.page,
            "limit": self.limit,
        }

    def _launch_scope_filters(self) -> dict[str, JsonValue]:
        return {
            "cityId": self.city_id,
            "bankId": self.bank_id,
        }

    def scrape(self) -> list[AuctionSubmission]:
        # 1) Call listing API  2) Save raw JSON  3) Map to AuctionSubmission
        response = self.fetch(LISTING_PATH, method="POST")
        return self.parse_response(response)

    def parse_response(self, response: HttpResponse) -> list[AuctionSubmission]:
        properties = self._extract_properties(response.body)[: self.limit]
        self.save_raw_json(properties)

        auctions: list[AuctionSubmission] = []
        for item in properties:
            mapped = self._try_map_item(item)
            if mapped is not None:
                auctions.append(mapped)

        if properties and not auctions:
            raise ScrapeError(
                "BaankNet returned properties but none had the required fields"
            )

        return auctions

    def save_raw_json(self, properties: list[dict[str, JsonValue]]) -> str:
        # Writes one file with raw source records and limited-run metadata.
        path = Path(self.output_file)
        payload = {
            "source": self.scraper_name,
            "runMode": "LIMITED",
            "isComplete": False,
            "page": self.page,
            "limit": self.limit,
            "filters": {
                "cityId": self.city_id,
                "cityName": self.city_name,
                "bankId": self.bank_id,
                "bankName": self.bank_name,
            },
            "count": len(properties),
            "properties": properties,
        }
        path.write_text(
            json.dumps(payload, indent=2, ensure_ascii=False, default=str),
            encoding="utf-8",
        )
        self.logger.info(
            "Wrote %d properties to %s (limited run, not complete)",
            len(properties),
            path,
        )
        return str(path)

    def _extract_properties(self, body: JsonValue) -> list[dict[str, JsonValue]]:
        # API shape: { data: { data: [ { _source: {...} }, ... ] } }
        if not isinstance(body, dict):
            raise ScrapeError("BaankNet response must be a JSON object")

        data = body.get("data")
        hits = data.get("data") if isinstance(data, dict) else data
        if not isinstance(hits, list):
            raise ScrapeError("BaankNet response did not include a property list")

        properties: list[dict[str, JsonValue]] = []
        for hit in hits:
            if not isinstance(hit, dict):
                continue
            source = hit.get("_source")
            properties.append(source if isinstance(source, dict) else hit)
        return properties

    def _try_map_item(self, item: dict[str, JsonValue]) -> AuctionSubmission | None:
        # Minimal map so BaseScraper validation passes. Raw details stay in the JSON file.
        external_id = item.get("propertyDetailId")
        if external_id is None:
            self.logger.warning("Skipping BaankNet property missing propertyDetailId")
            return None

        bank_name = _normalize_name(_non_empty_str(item.get("bankName")))
        city = _normalize_name(_non_empty_str(item.get("cityName")))
        state = _normalize_name(_non_empty_str(item.get("stateName")))
        line1 = _normalize_name(_address_line1(item))

        missing = [
            name
            for name, value in (
                ("bankName", bank_name),
                ("cityName", city),
                ("stateName", state),
                ("address line1", line1),
            )
            if value is None
        ]
        if missing:
            self.logger.warning(
                "Skipping BaankNet property %s missing required fields: %s",
                external_id,
                ", ".join(missing),
            )
            return None

        return AuctionSubmission(
            source_name="BAANKNET",
            external_id=str(external_id),
            bank_name=bank_name,
            property=PropertySubmission(
                property_type=_map_property_type(item),
                address=Address(
                    line1=line1,
                    city=city,
                    state=state,
                    postal_code=str(item["pincode"]) if item.get("pincode") else None,
                ),
                title=_non_empty_str(item.get("propertyTitle")),
            ),
            reserve_price=_as_float(item.get("propertyPrice")),
            source_url=f"https://baanknet.com/property-detail/{external_id}",
        )


def _non_empty_str(value: JsonValue) -> str | None:
    if value is None or value == "":
        return None
    return str(value)


def _normalize_name(value: str | None) -> str | None:
    """Light normalization only; do not fabricate missing values."""
    if value is None:
        return None
    # Preserve evidence content; just trim and normalize whitespace.
    return " ".join(value.strip().split())


def _map_property_type(item: dict[str, JsonValue]) -> str:
    """
    Derive a PropertyType enum from available evidence.
    If we cannot map confidently, return OTHER.
    """
    raw_type = str(item.get("propertyType") or "")
    raw_subtype = str(item.get("propertySubType") or "")
    raw = f"{raw_type} {raw_subtype}".strip().lower()

    def has(keyword: str) -> bool:
        return keyword.lower() in raw

    # Apartment/flat/considered similar residential multi-unit evidence.
    if has("apartment") or has("flat"):
        return "RESIDENTIAL_APARTMENT"
    # Standalone residential units.
    if has("house") or has("villa") or has("bungalow"):
        return "RESIDENTIAL_HOUSE"
    # Land/plots.
    if has("plot") or has("land"):
        return "LAND_PLOT"
    # Commercial.
    if has("commercial"):
        return "COMMERCIAL"
    # Industrial.
    if has("industrial"):
        return "INDUSTRIAL"
    # Agricultural.
    if has("agricultural") or has("farm"):
        return "AGRICULTURAL"

    return "OTHER"


def _address_line1(item: dict[str, JsonValue]) -> str | None:
    for key in ("locality", "propertyTitle", "borrowerAddress"):
        line = _non_empty_str(item.get(key))
        if line is not None:
            return line
    return None


def _as_float(value: JsonValue) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
