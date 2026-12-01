from __future__ import annotations

from pydantic import BaseModel

from config.settings import Settings


_SQS_QUEUE_ENV = "BANKAUCTIONS_IN_SQS_QUEUE_NAME"


class BankAuctionsConfig(BaseModel):
    """bankauctions.in homepage source. One POST returns the live table."""

    output_dir: str = "output/bankauctions_in"
    sqs_queue_name: str = "auctra-bankauctions-properties"


def load_bankauctions_config(settings: Settings | None = None) -> BankAuctionsConfig:
    """Defaults. Settings is accepted so the CLI matches the other sources."""
    config = BankAuctionsConfig()
    override = settings._lookup(_SQS_QUEUE_ENV) if settings is not None else None
    if override:
        return config.model_copy(update={"sqs_queue_name": override.strip()})
    return config
