"""Load BaankNet source config with optional Settings/env overrides."""

from __future__ import annotations

from config.settings import Settings
from scrapers.sources.baank_net.config import BaankNetConfig

_BAANK_NET_SQS_QUEUE_ENV = "BAANK_NET_SQS_QUEUE_NAME"


def load_baank_net_config(settings: Settings | None = None) -> BaankNetConfig:
    """Build BaankNetConfig; apply ``BAANK_NET_SQS_QUEUE_NAME`` when set."""
    config = BaankNetConfig()
    override = _sqs_queue_override(settings)
    if override is not None:
        return BaankNetConfig.model_validate({**config.model_dump(), "sqs_queue_name": override})
    return config


def _sqs_queue_override(settings: Settings | None) -> str | None:
    if settings is not None:
        value = settings._lookup(_BAANK_NET_SQS_QUEUE_ENV)
        if value is not None:
            return value.strip()
    return None
