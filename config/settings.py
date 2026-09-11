from __future__ import annotations

import logging
import os

from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from ingestion.v1.constants import V1_LIMITS

logger = logging.getLogger(__name__)

# extra="allow" keeps per-scraper secrets in model_extra.
_DEPRECATED_KEYS = {
    "sqs_queue_name": "set the source-owned BAANK_NET_SQS_QUEUE_NAME instead",
}


class Settings(BaseSettings):
    scraper_request_delay_seconds: float = 1.0
    http_timeout: float = 30.0
    http_retries: int = 4

    # Default batch size for local/dev. Prefer 10–20 in production with a max wait.
    ingestion_batch_size: int = 10
    # Flush a partial batch after this many seconds (0 disables time-based flush).
    ingestion_batch_max_wait_seconds: float = 10.0
    ingestion_batch_output_dir: str = "output/batches"

    # Local checkpoint settings.
    ingestion_checkpoint_dir: str = "output/checkpoints"
    ingestion_resume_client_run_id: str | None = None

    # Ingestion sink settings.
    auctra_api_base_url: str | None = None
    ingestion_sink: Literal["local", "http"] = "local"
    ingestion_run_mode: Literal["INVENTORY", "TARGETED", "DEVELOPMENT"] = "TARGETED"
    scraper_version: str = "dev"

    # Handoff retry settings.
    ingestion_handoff_max_attempts: int = 5
    ingestion_handoff_base_delay_seconds: float = 1.0
    ingestion_handoff_max_delay_seconds: float = 30.0

    # Daemon loop settings (shared across HTTP scrapers).
    daemon_polling_interval_seconds: int = 300
    daemon_checkpoint_max_age_hours: int = 24

    # SQS queue name lives on each source config; region/credentials stay here.
    sqs_visibility_timeout_seconds: int = 120
    sqs_heartbeat_interval_seconds: int = 30
    sqs_wait_time_seconds: int = 10
    sqs_max_messages_per_receive: int = 10
    sqs_base_backoff_seconds: int = 30
    sqs_max_backoff_seconds: int = 300
    sqs_final_drain_timeout_seconds: int = 7200
    sqs_circuit_breaker_threshold: int = 5
    sqs_mapping_failure_threshold: int = 5
    sqs_empty_receive_streak: int = 3
    sqs_enqueue_max_attempts: int = 5
    ingestion_run_complete_max_attempts: int = 3
    aws_region: str = Field(min_length=1)
    aws_endpoint_url: str | None = None
    aws_access_key_id: str | None = None
    aws_secret_access_key: str | None = None

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="allow",
        populate_by_name=True,
        env_ignore_empty=True,
    )

    @model_validator(mode="after")
    def warn_on_deprecated_keys(self) -> "Settings":
        for key, guidance in _DEPRECATED_KEYS.items():
            if key in (self.model_extra or {}):
                logger.warning("Ignoring deprecated %s; %s.", key.upper(), guidance)
        return self

    @field_validator("scraper_request_delay_seconds")
    @classmethod
    def scraper_request_delay_seconds_must_be_positive(cls, value: float) -> float:
        if value <= 0:
            raise ValueError("scraper_request_delay_seconds must be greater than 0")
        return value

    @field_validator("http_timeout")
    @classmethod
    def http_timeout_must_be_positive(cls, value: float) -> float:
        if value <= 0:
            raise ValueError("http_timeout must be greater than 0")
        return value

    @field_validator("http_retries")
    @classmethod
    def http_retries_must_be_non_negative(cls, value: int) -> int:
        if value < 0:
            raise ValueError("http_retries must be >= 0")
        return value

    @field_validator("ingestion_batch_size")
    @classmethod
    def ingestion_batch_size_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("ingestion_batch_size must be greater than 0")
        return value

    @field_validator("ingestion_batch_max_wait_seconds")
    @classmethod
    def ingestion_batch_max_wait_seconds_must_be_non_negative(
        cls,
        value: float,
    ) -> float:
        if value < 0:
            raise ValueError("ingestion_batch_max_wait_seconds must be >= 0")
        return value

    @field_validator("ingestion_handoff_max_attempts")
    @classmethod
    def ingestion_handoff_max_attempts_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("ingestion_handoff_max_attempts must be greater than 0")
        return value

    @field_validator(
        "daemon_polling_interval_seconds",
        "daemon_checkpoint_max_age_hours",
        "sqs_visibility_timeout_seconds",
        "sqs_heartbeat_interval_seconds",
        "sqs_wait_time_seconds",
        "sqs_max_messages_per_receive",
        "sqs_base_backoff_seconds",
        "sqs_max_backoff_seconds",
        "sqs_final_drain_timeout_seconds",
        "sqs_circuit_breaker_threshold",
        "sqs_mapping_failure_threshold",
        "sqs_empty_receive_streak",
        "sqs_enqueue_max_attempts",
        "ingestion_run_complete_max_attempts",
    )
    @classmethod
    def positive_int_settings(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("setting must be greater than 0")
        return value

    @field_validator("sqs_max_messages_per_receive")
    @classmethod
    def sqs_max_messages_per_receive_cap(cls, value: int) -> int:
        if value > 10:
            raise ValueError("sqs_max_messages_per_receive must be <= 10")
        return value

    @field_validator("sqs_heartbeat_interval_seconds")
    @classmethod
    def heartbeat_must_be_less_than_visibility(
        cls,
        value: int,
        info,
    ) -> int:
        visibility = info.data.get("sqs_visibility_timeout_seconds")
        if isinstance(visibility, int) and value >= visibility:
            raise ValueError(
                "sqs_heartbeat_interval_seconds must be strictly less than "
                "sqs_visibility_timeout_seconds"
            )
        return value

    @field_validator("aws_endpoint_url", mode="before")
    @classmethod
    def aws_endpoint_url_empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    @field_validator(
        "aws_access_key_id",
        "aws_secret_access_key",
        mode="before",
    )
    @classmethod
    def aws_optional_secret_empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    def aws_sqs_client_kwargs(self) -> dict[str, object]:
        """boto3 SQS kwargs from .env (endpoint + keys for LocalStack; region-only for AWS)."""
        kwargs: dict[str, object] = {"region_name": self.aws_region}
        if self.aws_endpoint_url:
            kwargs["endpoint_url"] = self.aws_endpoint_url
        if self.aws_access_key_id:
            kwargs["aws_access_key_id"] = self.aws_access_key_id
        if self.aws_secret_access_key:
            kwargs["aws_secret_access_key"] = self.aws_secret_access_key
        return kwargs

    @field_validator(
        "ingestion_handoff_base_delay_seconds",
        "ingestion_handoff_max_delay_seconds",
    )
    @classmethod
    def ingestion_handoff_delay_must_be_positive(cls, value: float) -> float:
        if value <= 0:
            raise ValueError("ingestion handoff delay must be greater than 0")
        return value

    @field_validator("ingestion_resume_client_run_id", mode="before")
    @classmethod
    def ingestion_resume_client_run_id_empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    @field_validator("auctra_api_base_url", mode="before")
    @classmethod
    def auctra_api_base_url_empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    def resolve_batch_size(self, source_batch_size: int | None = None) -> int:
        # Contract limit always wins.
        size = (
            self.ingestion_batch_size
            if source_batch_size is None
            else source_batch_size
        )
        if size <= 0:
            raise ValueError(f"Batch size must be greater than 0, got {size}")
        return min(size, V1_LIMITS["maxBatchRecords"])

    def get_api_key(self, scraper_name: str) -> str | None:
        return self._lookup(f"{scraper_name.lower()}_api_key")

    def get_scraper_credential(self, scraper_name: str) -> str | None:
        return self._lookup(f"{scraper_name.lower()}_scraper_credential")

    def get_request_delay_seconds(self, scraper_name: str) -> float:
        raw = self._lookup(f"{scraper_name.lower()}_request_delay_seconds")
        if raw is None:
            return self.scraper_request_delay_seconds
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError(
                f"Invalid request delay for scraper '{scraper_name}': {raw!r}"
            ) from exc
        if value <= 0:
            raise ValueError(
                f"Request delay for scraper '{scraper_name}' must be > 0, got {value}"
            )
        return value

    def _lookup(self, key: str) -> str | None:
        value = getattr(self, key, None)
        if value is None and self.model_extra:
            value = self.model_extra.get(key)

        if value is None:
            value = os.environ.get(key.upper()) or os.environ.get(key)

        if value is None or value == "":
            return None
        return str(value)
