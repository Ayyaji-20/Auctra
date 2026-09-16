"""Client for the Auctra API (ingestion v1 and future service areas)."""

from services.auctra_api.auth import format_bearer_authorization
from services.auctra_api.config import ApiClientConfig
from services.auctra_api.errors import (
    ApiContractError,
    ApiEnvelopeError,
    ApiErrorDetail,
    ApiResponseError,
    ApiTransportError,
    AuctraApiError,
)
from services.auctra_api.ingestion import INGESTION_PREFIX, IngestionService
from services.auctra_api.models import (
    ApiLimits,
    ApiResponse,
    AssetCompleteResult,
    AssetLookupFileResult,
    AssetLookupResult,
    AssetUploadUrlResult,
    BatchAcceptResult,
    CrawlRunStatus,
    RecordResult,
    RunStartResult,
)
from services.auctra_api.transport import ApiTransport

__all__ = [
    "INGESTION_PREFIX",
    "ApiClientConfig",
    "ApiContractError",
    "ApiEnvelopeError",
    "ApiErrorDetail",
    "ApiLimits",
    "ApiResponse",
    "ApiResponseError",
    "ApiTransport",
    "ApiTransportError",
    "AuctraApiError",
    "AssetCompleteResult",
    "AssetLookupFileResult",
    "AssetLookupResult",
    "AssetUploadUrlResult",
    "BatchAcceptResult",
    "CrawlRunStatus",
    "IngestionService",
    "RecordResult",
    "RunStartResult",
    "format_bearer_authorization",
]
