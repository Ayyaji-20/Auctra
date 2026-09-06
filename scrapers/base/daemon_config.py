from __future__ import annotations

from pydantic import BaseModel, ConfigDict, field_validator

from config.settings import Settings


class DaemonConfig(BaseModel):
    """Shared daemon loop settings for long-running scraper processes."""

    model_config = ConfigDict(extra="ignore")

    polling_interval_seconds: int = 300
    checkpoint_max_age_hours: int = 24

    @field_validator("polling_interval_seconds", "checkpoint_max_age_hours")
    @classmethod
    def must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("daemon config values must be greater than 0")
        return value

    @classmethod
    def from_settings(cls, settings: Settings) -> DaemonConfig:
        return cls(
            polling_interval_seconds=settings.daemon_polling_interval_seconds,
            checkpoint_max_age_hours=settings.daemon_checkpoint_max_age_hours,
        )
