from __future__ import annotations

from dataclasses import dataclass
from typing import Any

# Transport-level statuses worth another attempt once HttpClient retries are exhausted.
RETRYABLE_STATUS_CODES = frozenset({408, 425, 429, 500, 502, 503, 504})


class AuctraApiError(Exception):
    """Base class for every Auctra API client failure."""

    retryable: bool = False


@dataclass(frozen=True)
class ApiErrorDetail:
    path: str | None = None
    message: str | None = None


class ApiEnvelopeError(AuctraApiError):
    """API replied with a structured `success: false` envelope."""

    def __init__(
        self,
        message: str,
        *,
        code: str,
        retryable: bool,
        status_code: int | None = None,
        request_id: str | None = None,
        details: list[ApiErrorDetail] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.status_code = status_code
        self.request_id = request_id
        self.details: list[ApiErrorDetail] = details or []

    def __str__(self) -> str:
        parts = [super().__str__(), f"code={self.code}"]
        if self.status_code is not None:
            parts.append(f"status={self.status_code}")
        if self.request_id:
            parts.append(f"requestId={self.request_id}")
        return " | ".join(parts)


class ApiTransportError(AuctraApiError):
    """Network failure, timeout, or an error response without a usable envelope."""

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retryable = (
            status_code in RETRYABLE_STATUS_CODES if status_code is not None else True
        )


class ApiResponseError(AuctraApiError):
    """Response body or envelope did not match the documented shape."""


class ApiContractError(AuctraApiError):
    """Response passed envelope parsing but failed the pinned contract schema."""


def parse_error_details(raw: Any) -> list[ApiErrorDetail]:
    if not isinstance(raw, list):
        return []
    details: list[ApiErrorDetail] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        path = item.get("path")
        message = item.get("message")
        details.append(
            ApiErrorDetail(
                path=path if isinstance(path, str) else None,
                message=message if isinstance(message, str) else None,
            )
        )
    return details
