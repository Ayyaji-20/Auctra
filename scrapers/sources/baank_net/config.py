from __future__ import annotations

from pydantic import BaseModel, ConfigDict, field_validator, model_validator


class BaankNetConfig(BaseModel):
    model_config = ConfigDict(extra="ignore")

    city_id: int | None = 3974
    city_name: str | None = "Bengaluru"
    bank_id: int | None = 11
    bank_name: str | None = "Union Bank of India"

    page: int = 1
    limit: int = 10
    page_limit: int | None = None

    fetch_detail: bool = True
    request_delay_seconds: float = 6.0
    jitter_min_seconds: float = 0.3
    jitter_max_seconds: float = 1.2

    batch_size: int | None = None
    output_dir: str = "output/baank_net"
    scraper_credential: str | None = None

    @field_validator("city_id", "bank_id", mode="before")
    @classmethod
    def empty_id_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    @field_validator("city_id", "bank_id")
    @classmethod
    def ids_must_be_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("city_id and bank_id must be greater than 0 when set")
        return value

    @field_validator("page", "limit")
    @classmethod
    def pagination_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("page and limit must be greater than 0")
        return value

    @field_validator(
        "page_limit",
        "batch_size",
        "scraper_credential",
        "city_name",
        "bank_name",
        mode="before",
    )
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

    @field_validator("request_delay_seconds")
    @classmethod
    def request_delay_seconds_must_be_positive(cls, value: float) -> float:
        if value <= 0:
            raise ValueError("request_delay_seconds must be greater than 0")
        return value

    @field_validator("jitter_min_seconds", "jitter_max_seconds")
    @classmethod
    def jitter_must_be_non_negative(cls, value: float) -> float:
        if value < 0:
            raise ValueError("jitter seconds must be >= 0")
        return value

    @model_validator(mode="after")
    def jitter_bounds_are_valid(self) -> BaankNetConfig:
        if self.jitter_max_seconds < self.jitter_min_seconds:
            raise ValueError(
                "jitter_max_seconds must be >= jitter_min_seconds"
            )
        return self
