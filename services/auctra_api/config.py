from __future__ import annotations

from dataclasses import dataclass

from services.auctra_api.auth import format_bearer_authorization


@dataclass(frozen=True)
class ApiClientConfig:
    """Connection settings for one Auctra API caller identity."""

    base_url: str
    credential: str
    timeout: float = 30.0
    retries: int = 4

    def __post_init__(self) -> None:
        if not self.base_url.strip():
            raise ValueError("base_url must not be empty")
        if self.timeout <= 0:
            raise ValueError("timeout must be greater than 0")
        if self.retries < 0:
            raise ValueError("retries must be >= 0")
        # Fail at construction rather than on the first request.
        format_bearer_authorization(self.credential)

    @property
    def normalized_base_url(self) -> str:
        return self.base_url.strip().rstrip("/")

    @property
    def authorization_header(self) -> str:
        return format_bearer_authorization(self.credential)
