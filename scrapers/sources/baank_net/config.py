from __future__ import annotations

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class BaankNetConfig(BaseSettings):
    city_id: int = 3974
    city_name: str = "Bengaluru"
    bank_id: int = 11
    bank_name: str = "Union Bank of India"

    page: int = 1
    limit: int = 10
    page_limit: int | None = None

    fetch_detail: bool = True
    requests_per_second: float = 0.5

    batch_size: int | None = None

    scraper_credential: str | None = None

    model_config = SettingsConfigDict(
        env_prefix="BAANK_NET_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @field_validator("city_id", "bank_id")
    @classmethod
    def ids_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("city_id and bank_id must be greater than 0")
        return value

    @field_validator("page", "limit")
    @classmethod
    def pagination_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("page and limit must be greater than 0")
        return value

    @field_validator("page_limit", "batch_size", "scraper_credential", mode="before")
    @classmethod
    def empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    @field_validator("page_limit")
    @classmethod
    def page_limit_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("page_limit must be greater than 0 when set")
        return value

    @field_validator("batch_size")
    @classmethod
    def batch_size_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("batch_size must be greater than 0 when set")
        return value

    @field_validator("requests_per_second")
    @classmethod
    def requests_per_second_must_be_positive(cls, value: float) -> float:
        if value <= 0:
            raise ValueError("requests_per_second must be greater than 0")
        return value
