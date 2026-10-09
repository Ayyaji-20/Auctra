import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__))))

from scrapers.sources.baank_net.scraper import BaankNetScraper
from config.settings import Settings
from scrapers.sources.baank_net import load_baank_net_config
from scrapers.sources.baank_net.mapping.listing_pipeline import map_one_listing

settings = Settings()
source_config = load_baank_net_config(settings)
scraper = BaankNetScraper(settings=settings, source_config=source_config)

listing = {"propertyDetailId": 299493, "bankName": "Test", "cityName": "Test", "stateName": "Test", "address": "Line 1"}

try:
    mapped = map_one_listing(scraper, listing, "299493")
    if mapped:
        print(f"water_availability: {mapped.property.water_availability}")
        print(f"electricity_status: {mapped.property.electricity_status}")
        print(f"highlights: {mapped.property.highlights}")
    else:
        print("Failed to map")
except Exception as e:
    import traceback
    traceback.print_exc()
