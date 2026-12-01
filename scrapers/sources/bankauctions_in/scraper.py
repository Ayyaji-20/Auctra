from config.settings import Settings
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.bankauctions_in.config import load_bankauctions_config
from scrapers.sources.bankauctions_in.constants import (
    LISTINGS_PATH,
    SITE_ORIGIN,
    SOURCE_NAME,
)


class BankAuctionsScraper(BaseScraper):
    scraper_name = SOURCE_NAME
    endpoint = SITE_ORIGIN

    def __init__(self, settings: Settings) -> None:
        self.source_config = load_bankauctions_config(settings)
        super().__init__(settings)

    def fetch_listings(self) -> dict:
        # POST the live homepage table and return its JSON.
        self.logger.info("Fetching the listing page")
        response = self.fetch(LISTINGS_PATH, method="POST", body={})
        body = response.body
        if not isinstance(body, dict) or not isinstance(body.get("data"), list):
            data_type = type(body.get("data")).__name__ if isinstance(body, dict) else None
            self.logger.error(
                "homepage listings response has no data array: type=%s keys=%s data_type=%s",
                type(body).__name__,
                list(body) if isinstance(body, dict) else None,
                data_type,
            )
            raise ScrapeError("homepage listings response has no data array")
        return body
