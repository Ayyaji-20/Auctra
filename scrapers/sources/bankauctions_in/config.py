from __future__ import annotations

from pydantic import BaseModel

from config.settings import Settings


class BankAuctionsConfig(BaseModel):
    """bankauctions.in homepage source. One POST returns the live table."""

    output_dir: str = "output/bankauctions_in"


def load_bankauctions_config(settings: Settings | None = None) -> BankAuctionsConfig:
    """Defaults. Settings is accepted so the CLI matches the other sources."""
    return BankAuctionsConfig()
