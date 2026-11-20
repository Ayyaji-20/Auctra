from pathlib import Path
#for listing
from urllib.parse import urlsplit

from config.settings import Settings
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.bankauctions_in.config import load_bankauctions_config
#for listing
from scrapers.sources.bankauctions_in.listing import save_views
from scrapers.sources.bankauctions_in.constants import (
    LISTINGS_PATH,
    SITE_ORIGIN,
    SOURCE_NAME,
)
from utils.atomic_json import atomic_write_json


class BankAuctionsScraper(BaseScraper):
    scraper_name = SOURCE_NAME
    endpoint = SITE_ORIGIN

    def __init__(self, settings: Settings) -> None:
        self.source_config = load_bankauctions_config(settings)
        super().__init__(settings)

    def fetch_listings(self) -> dict:
        response = self.fetch(LISTINGS_PATH, method="POST", body={})
        body = response.body
        if not isinstance(body, dict) or not isinstance(body.get("data"), list):
            raise ScrapeError("homepage listings response has no data array")
        return body

    def save_homepage(self) -> Path:
        payload = self.fetch_listings()
        directory = Path(self.source_config.output_dir)
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "homepage.json"
        atomic_write_json(path, payload)
        #for listing
        save_views(payload["data"], lambda url: self.fetch(urlsplit(url).path).text, directory / "details.json")
        return path


def main() -> None:
    path = BankAuctionsScraper(Settings()).save_homepage()
    print(path)


if __name__ == "__main__":
    main()
