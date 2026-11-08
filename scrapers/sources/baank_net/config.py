from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class BaankNetConfig(BaseModel):
    """BAANKNET source config; set end_page or max_pages (not both) to cap pagination."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    city_id: int | None = None
    city_name: str | None = None
    bank_id: int | None = None
    bank_name: str | None = None
    only_active_auctions: bool = True

    start_page: int = 1
    page_size: int = 25
    end_page: int | None = None
    max_pages: int | None = None

    submit_incomplete_records: bool = True
    listing_request_delay_seconds: float = 60.0
    detail_request_delay_seconds: float = 12.0
    jitter_min_seconds: float = 0.3
    jitter_max_seconds: float = 1.2
    anomaly_retry_delay_seconds: float = Field(default=2.0, ge=0)
    repetition_threshold: int = Field(default=2, gt=0)

    batch_size: int | None = None
    output_dir: str = "output/baank_net"
    sqs_queue_name: str = "auctra-baanknet-properties"
    retain_inline_submissions: bool = True
    max_inline_submissions: int | None = None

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

    @field_validator("start_page", "page_size")
    @classmethod
    def pagination_must_be_positive(cls, value: int) -> int:
        if value <= 0:
            raise ValueError("start_page and page_size must be greater than 0")
        return value

    @field_validator(
        "end_page",
        "max_pages",
        "batch_size",
        "city_name",
        "bank_name",
        "max_inline_submissions",
        mode="before",
    )
    @classmethod
    def empty_is_none(cls, value: object) -> object:
        if value is None or value == "":
            return None
        return value

    @field_validator("max_inline_submissions")
    @classmethod
    def max_inline_submissions_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("max_inline_submissions must be greater than 0 when set")
        return value

    @field_validator("sqs_queue_name")
    @classmethod
    def sqs_queue_name_must_be_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("sqs_queue_name must be non-empty")
        return cleaned

    @field_validator("end_page", "max_pages")
    @classmethod
    def bounded_pagination_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("end_page and max_pages must be greater than 0 when set")
        return value

    @field_validator("batch_size")
    @classmethod
    def batch_size_positive_when_set(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("batch_size must be greater than 0 when set")
        return value

    @field_validator("listing_request_delay_seconds", "detail_request_delay_seconds")
    @classmethod
    def request_delay_seconds_must_be_positive(cls, value: float) -> float:
        if value <= 0:
            raise ValueError("request delay seconds must be greater than 0")
        return value

    @field_validator("jitter_min_seconds", "jitter_max_seconds")
    @classmethod
    def jitter_must_be_non_negative(cls, value: float) -> float:
        if value < 0:
            raise ValueError("jitter seconds must be >= 0")
        return value

    @model_validator(mode="after")
    def pagination_and_jitter_are_valid(self) -> BaankNetConfig:
        if self.jitter_max_seconds < self.jitter_min_seconds:
            raise ValueError(
                "jitter_max_seconds must be >= jitter_min_seconds"
            )
        if self.end_page is not None and self.end_page < self.start_page:
            raise ValueError(
                f"end_page ({self.end_page}) must be >= start_page ({self.start_page})"
            )
        if self.end_page is not None and self.max_pages is not None:
            raise ValueError("Set end_page or max_pages, not both")
        return self

    def effective_end_page(self) -> int | None:
        """Inclusive last page to scrape, or None for an unbounded crawl."""
        if self.end_page is not None:
            return self.end_page
        if self.max_pages is not None:
            return self.start_page + self.max_pages - 1
        return None

    def is_page_bounded(self) -> bool:
        return self.start_page > 1 or self.effective_end_page() is not None
