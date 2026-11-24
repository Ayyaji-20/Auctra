from __future__ import annotations

from scrapers.sources.bankauctions_in.scraper import main as run_scraper


def main(argv: list[str] | None = None) -> None:
    run_scraper()
