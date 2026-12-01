from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, model_validator

from config.settings import Settings

_SQS_QUEUE_ENV = "C1_BANKEAUCTION_SQS_QUEUE_NAME"


class C1Config(BaseModel):
    """C1 Bankeauctions source config. Pacing defaults follow the crawl plan."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    listing_request_delay_seconds: float = Field(default=60.0, gt=0)
    detail_request_delay_seconds: float = Field(default=10.0, gt=0)
    jitter_min_seconds: float = Field(default=0.3, ge=0)
    jitter_max_seconds: float = Field(default=1.2, ge=0)

    # Development cap: stop after this many listings and report the run as incomplete.
    max_listings: int | None = Field(default=None, gt=0)

    batch_size: int | None = Field(default=None, gt=0)
    output_dir: str = "output/c1_bankeauction"
    sqs_queue_name: str = "auctra-c1-bankeauction-properties"

    @model_validator(mode="after")
    def jitter_range_is_ordered(self) -> C1Config:
        if self.jitter_max_seconds < self.jitter_min_seconds:
            raise ValueError("jitter_max_seconds must be >= jitter_min_seconds")
        return self


def load_c1_config(settings: Settings | None = None) -> C1Config:
    """Defaults, with ``C1_BANKEAUCTION_SQS_QUEUE_NAME`` applied when set."""
    config = C1Config()
    override = settings._lookup(_SQS_QUEUE_ENV) if settings is not None else None
    if override:
        return config.model_copy(update={"sqs_queue_name": override.strip()})
    return config
