# Connection settings for one Auctra API caller identity.

from __future__ import annotations

from dataclasses import dataclass

import math

from ingestion.v1.validation import ContractValidator
from services.auctra_api.auth import format_bearer_authorization
from utils.bounded_read import validate_byte_limit


@dataclass(frozen=True)
class ApiClientConfig:

    base_url: str
    credential: str
    timeout: float = 30.0
    retries: int = 4
    validator: ContractValidator | None = None
    max_response_bytes: int = 2 * 1024 * 1024  #2MB
    diagnostic_max_bytes: int = 16 * 1024 #16KB

    def __post_init__(self) -> None:
        if not self.base_url.strip():
            raise ValueError("base_url must not be empty")
        if not math.isfinite(self.timeout) or self.timeout <= 0:
            raise ValueError("timeout must be greater than 0")
        if not math.isfinite(self.retries) or self.retries < 0:
            raise ValueError("retries must be >= 0")
        validate_byte_limit(self.max_response_bytes)
        validate_byte_limit(self.diagnostic_max_bytes)
        # Fail at construction rather than on the first request.
        format_bearer_authorization(self.credential)

    @property
    def normalized_base_url(self) -> str:
        return self.base_url.strip().rstrip("/")

    @property
    def authorization_header(self) -> str:
        return format_bearer_authorization(self.credential)
