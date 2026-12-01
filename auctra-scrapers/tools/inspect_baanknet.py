from __future__ import annotations

import argparse
import json

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetScraper


def main() -> None:
    parser = argparse.ArgumentParser(description="Inspect one live BaankNet property")
    parser.add_argument("property_id")
    args = parser.parse_args()
    scraper = BaankNetScraper(Settings())
    print(json.dumps(scraper._fetch_property_detail_record(args.property_id), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
