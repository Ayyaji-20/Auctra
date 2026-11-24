from pathlib import Path
from urllib.parse import urlsplit

from config.settings import Settings
from scrapers.base.base_scraper import BaseScraper
from scrapers.base.exceptions import ScrapeError
from scrapers.sources.bankauctions_in.checkpoint import (
    CheckpointError,
    CheckpointStore,
    DetailCheckpoint,
)
from scrapers.sources.bankauctions_in.config import load_bankauctions_config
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

    def save_homepage(self) -> Path:
        # Save the homepage JSON, then save each View page that the checkpoint has not finished.
        payload = self.fetch_listings()
        directory = Path(self.source_config.output_dir)
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "homepage.json"
        atomic_write_json(path, payload)
        self.logger.info("Saved the results in %s", path)
        checkpoint, store = self._open_checkpoint(directory)
        self.logger.info("Checkpoint has %s finished detail pages", len(checkpoint.completed_ids))
        try:
            save_views(
                payload["data"],
                lambda url: self.fetch(urlsplit(url).path).text,
                directory / "details.json",
                done=checkpoint.completed_ids,
                on_saved=lambda listing_id: self._mark_detail(store, checkpoint, listing_id),
            )
        except Exception as exc:
            self.logger.error("Saving view pages failed: %s", exc)
        return path

    def _open_checkpoint(self, directory: Path):
        # Load the saved crawl, or start one when the checkpoint cannot be read.
        store = CheckpointStore(directory / "checkpoints")
        try:
            return store.load(), store
        except CheckpointError as exc:
            self.logger.error("Checkpoint could not be read, starting again: %s", exc)
            fresh = DetailCheckpoint()
            store.save(fresh)
            return fresh, store

    def _mark_detail(self, store, checkpoint, listing_id: str) -> None:
        # Write the checkpoint after the View page is already in details.json.
        checkpoint.mark_detail(listing_id)
        store.save(checkpoint)


def main() -> None:
    path = BankAuctionsScraper(Settings()).save_homepage()
    print(path)


if __name__ == "__main__":
    main()
