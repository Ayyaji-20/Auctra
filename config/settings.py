from __future__ import annotations

import os

from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from ingestion.v1.constants import V1_LIMITS


class Settings(BaseSettings):
    scraper_requests_per_second: float = 1.0
    http_timeout: float = 30.0
    http_retries: int = 4

    # BaankNet launch-scope settings.
    baank_net_city_id: int = 3974
    baank_net_city_name: str = "Bengaluru"
    baank_net_bank_id: int = 11
    baank_net_bank_name: str = "Union Bank of India"
    baank_net_page: int = 1  # start page (1-based)
    baank_net_limit: int = 10  # page size per listing API request
    # Max pages to visit. None / unset = crawl until source termination (prod).
    # Set for local/dev limited runs (e.g. 1 or 2).
    baank_net_page_limit: int | None = None
    # On-demand GET /detail/{id} when listing omits optional fields (branch, bank
    # property id, description). Listing values always win. Set false to disable.
    baank_net_fetch_detail: bool = True

    # Ingestion batching (issue #6). Default 10 for local/dev; capped at contract max.
    ingestion_batch_size: int = 10
    ingestion_batch_output_dir: str = "output/batches"

    # Crawl checkpoints (issue #10). Local JSON per clientRunId; optional resume id.
    ingestion_checkpoint_dir: str = "output/checkpoints"
    ingestion_resume_client_run_id: str | None = None

    # Ingestion API client (issue #11). Default sink stays local for offline dev.
    auctra_api_base_url: str | None = None
    ingestion_sink: Literal["local", "http"] = "local"
    ingestion_run_mode: Literal["INVENTORY", "TARGETED", "DEVELOPMENT"] = "TARGETED"
    scraper_version: str = "dev"

    # Batch handoff retries (issue #13). Transport retries remain in HTTP_RETRIES.
    ingestion_handoff_max_attempts: int = 5
    ingestion_handoff_base_delay_seconds: float = 1.0
    ingestion_handoff_max_delay_seconds: float = 30.0

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="allow",  # allows per-scraper keys like BANK_A_API_KEY in .env
    )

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

    @field_validator("baank_net_city_id", "baank_net_bank_id")
    @classmethod
    def baank_net_ids_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("baank_net city and bank ids must be greater than 0")
        return value

    @field_validator("baank_net_page", "baank_net_limit")
    @classmethod
    def baank_net_pagination_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("baank_net_page and baank_net_limit must be greater than 0")
        return value

    @field_validator("baank_net_page_limit", mode="before")
    @classmethod
    def baank_net_page_limit_empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    @field_validator("baank_net_page_limit")
    @classmethod
    def baank_net_page_limit_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("baank_net_page_limit must be greater than 0 when set")
        return value

    @field_validator("ingestion_batch_size")
    @classmethod
    def ingestion_batch_size_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("ingestion_batch_size must be greater than 0")
        return value

    @field_validator("ingestion_handoff_max_attempts")
    @classmethod
    def ingestion_handoff_max_attempts_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("ingestion_handoff_max_attempts must be greater than 0")
        return value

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

    def get_batch_size(self, scraper_name: str) -> int:
        # Per-scraper override via {SCRAPER_NAME}_BATCH_SIZE, else global default.
        # Always capped at the frozen v1 contract max (100 records).
        raw = self._lookup(f"{scraper_name.lower()}_batch_size")
        if raw is None:
            size = self.ingestion_batch_size
        else:
            try:
                size = int(raw)
            except ValueError as exc:
                raise ValueError(
                    f"Invalid batch size for scraper '{scraper_name}': {raw!r}"
                ) from exc
            if size <= 0:
                raise ValueError(
                    f"Batch size for scraper '{scraper_name}' must be > 0, got {size}"
                )
        max_records = V1_LIMITS["maxBatchRecords"]
        return min(size, max_records)

    def get_api_key(self, scraper_name: str) -> str | None:
        # Looks up {scraper_name}_api_key (e.g. bank_a -> BANK_A_API_KEY).
        return self._lookup(f"{scraper_name.lower()}_api_key")

    def get_scraper_credential(self, scraper_name: str) -> str | None:
        # Looks up {scraper_name}_scraper_credential (Bearer ak_<keyId>.<secret>).
        return self._lookup(f"{scraper_name.lower()}_scraper_credential")

    def get_requests_per_second(self, scraper_name: str) -> float:
        # Uses {scraper_name}_requests_per_second if set, else the global default.
        raw = self._lookup(f"{scraper_name.lower()}_requests_per_second")
        if raw is None:
            return self.scraper_requests_per_second
        try:
            value = float(raw)
        except ValueError as exc:
            raise ValueError(
                f"Invalid rate limit for scraper '{scraper_name}': {raw!r}"
            ) from exc
        if value <= 0:
            raise ValueError(
                f"Rate limit for scraper '{scraper_name}' must be > 0, got {value}"
            )
        return value

    def _lookup(self, key: str) -> str | None:
        # Check Settings fields / .env extras, then OS env (for CI secrets).
        value = getattr(self, key, None)
        if value is None and self.model_extra:
            value = self.model_extra.get(key)

        if value is None:
            value = os.environ.get(key.upper()) or os.environ.get(key)

        if value is None or value == "":
            return None
        return str(value)
