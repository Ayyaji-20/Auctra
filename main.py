from __future__ import annotations

import sys

from config.settings import Settings
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.baank_net import BaankNetScraper
from utils.logger import get_logger


def main() -> None:
    logger = get_logger("main")
    scraper = BaankNetScraper(Settings())

    try:
        auctions = scraper.run()
        logger.info(
            "Done: %d properties saved to %s",
            len(auctions),
            scraper.output_file,
        )
    except ScrapeError:
        logger.exception("BaankNet scrape failed")
        sys.exit(1)


if __name__ == "__main__":
    main()
