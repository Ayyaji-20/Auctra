from __future__ import annotations

API_BASE_URL = "https://baanknet.com/api/v1/property"
LISTING_PATH = "/detail/property-filter"
DETAIL_PATH = "/detail/{property_detail_id}"
PROPERTY_DETAIL_PATH = "/detail/property/{property_detail_id}"

SITE_ORIGIN = "https://baanknet.com"
LISTING_PAGE_URL = f"{SITE_ORIGIN}/property-listing"
SOURCE_DETAIL_URL = f"{SITE_ORIGIN}/property-detail/{{property_detail_id}}"

SOURCE_LISTING_PREFIX = "BAANKNET"

# Legacy single-file path kept for backwards compatibility with direct scraper
# usage and old output files. Normal crawl runs use source-configured per-run
# paths under output/baank_net/discoveries.
OUTPUT_FILE = "baank_net_properties.json"
