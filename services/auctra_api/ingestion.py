from __future__ import annotations

import logging
from collections.abc import Callable
from functools import partial

from ingestion.v1.paths import api_contracts_root
from ingestion.v1.validation import (
    ContractValidator,
    validate_asset_complete_request,
    validate_asset_complete_response,
    validate_asset_lookup_request,
    validate_asset_lookup_response,
    validate_asset_upload_url_request,
    validate_asset_upload_url_response,
    validate_batch_request,
    validate_batch_response,
    validate_complete_request,
    validate_fail_request,
    validate_run_start_request,
    validate_run_start_response,
)
from services.auctra_api.config import ApiClientConfig
from services.auctra_api.errors import ApiContractError
from services.auctra_api.models import (
    ApiResponse,
    AssetCompleteResult,
    AssetLookupResult,
    AssetUploadUrlResult,
    BatchAcceptResult,
    CrawlRunStatus,
    RunStartResult,
)
from services.auctra_api.transport import ApiTransport
from utils.json_types import JsonObject

INGESTION_PREFIX = "/api/v1/ingestion"

# Ingestion v1 endpoints: run lifecycle plus idempotent batch submission.
class IngestionService:

    def __init__(self, transport: ApiTransport, *, validator: ContractValidator | None = None) -> None:
        self._transport = transport
        configured_validator = transport.contract_validator if isinstance(transport, ApiTransport) else None
        self._validator = validator or configured_validator or ContractValidator(api_contracts_root())
        if not self._validator.enabled:
            raise ValueError("API services require schema validation")

    @classmethod
    def from_config(
        cls,
        config: ApiClientConfig,
        *,
        logger: logging.Logger | None = None,
    ) -> IngestionService:
        return cls(ApiTransport(config, logger=logger), validator=config.validator)

    # Return the scraper principal.
    def whoami(self) -> JsonObject:
        return self._transport.get(
            f"{INGESTION_PREFIX}/me", context="ingestion identity"
        ).data

    def start_run(
        self,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> RunStartResult:
        validate_run_start_request(request, validator=self._validator)
        response = self._transport.post(
            f"{INGESTION_PREFIX}/runs",
            body=request,
            idempotency_key=idempotency_key,
            context="ingestion run start",
        )
        _validate_response(
            partial(validate_run_start_response, validator=self._validator), response, label="run start response"
        )
        return RunStartResult.from_response(response)

    def submit_batch(
        self,
        crawl_run_id: str,
        batch: JsonObject,
        *,
        idempotency_key: str,
    ) -> BatchAcceptResult:
        validate_batch_request(batch, validator=self._validator)
        response = self._transport.post(
            self._run_path(crawl_run_id, "batches"),
            body=batch,
            idempotency_key=idempotency_key,
            context=f"ingestion batch {batch.get('batchId', '?')}",
        )
        _validate_response(
            partial(validate_batch_response, validator=self._validator), response, label="batch response"
        )
        accepted = BatchAcceptResult.from_response(response)
        accepted.validate_for(crawl_run_id, batch)
        return accepted

    def get_run(self, crawl_run_id: str) -> CrawlRunStatus:
        response = self._transport.get(
            self._run_path(crawl_run_id),
            context="ingestion run status",
        )
        return CrawlRunStatus.from_response(response)

    def complete_run(
        self,
        crawl_run_id: str,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> CrawlRunStatus:
        validate_complete_request(request, validator=self._validator)
        response = self._transport.post(
            self._run_path(crawl_run_id, "complete"),
            body=request,
            idempotency_key=idempotency_key,
            context="ingestion run complete",
        )
        return CrawlRunStatus.from_response(response)

    def fail_run(
        self,
        crawl_run_id: str,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> CrawlRunStatus:
        validate_fail_request(request, validator=self._validator)
        response = self._transport.post(
            self._run_path(crawl_run_id, "fail"),
            body=request,
            idempotency_key=idempotency_key,
            context="ingestion run fail",
        )
        return CrawlRunStatus.from_response(response)

    def mint_asset_upload_url(
        self,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> AssetUploadUrlResult:
        validate_asset_upload_url_request(request, validator=self._validator)
        response = self._transport.post(
            f"{INGESTION_PREFIX}/assets/uploadUrl",
            body=request,
            idempotency_key=idempotency_key,
            context="ingestion asset uploadUrl",
        )
        _validate_response(
            partial(validate_asset_upload_url_response, validator=self._validator),
            response,
            label="asset uploadUrl response",
        )
        return AssetUploadUrlResult.from_response(response)

    def complete_asset_upload(
        self,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> AssetCompleteResult:
        validate_asset_complete_request(request, validator=self._validator)
        response = self._transport.post(
            f"{INGESTION_PREFIX}/assets/complete",
            body=request,
            idempotency_key=idempotency_key,
            context="ingestion asset complete",
        )
        _validate_response(
            partial(validate_asset_complete_response, validator=self._validator),
            response,
            label="asset complete response",
        )
        return AssetCompleteResult.from_response(response)

    def lookup_assets(
        self,
        request: JsonObject,
        *,
        idempotency_key: str,
    ) -> AssetLookupResult:
        validate_asset_lookup_request(request, validator=self._validator)
        response = self._transport.post(
            f"{INGESTION_PREFIX}/assets/lookup",
            body=request,
            idempotency_key=idempotency_key,
            context="ingestion asset lookup",
        )
        _validate_response(
            partial(validate_asset_lookup_response, validator=self._validator),
            response,
            label="asset lookup response",
        )
        return AssetLookupResult.from_response(response)

    @staticmethod
    def _run_path(crawl_run_id: str, action: str | None = None) -> str:
        if not crawl_run_id.strip():
            raise ValueError("crawl_run_id must not be empty")
        base = f"{INGESTION_PREFIX}/runs/{crawl_run_id}"
        return f"{base}/{action}" if action else base


def _validate_response(
    validator: Callable[[JsonObject], None],
    response: ApiResponse,
    *,
    label: str,
) -> None:
    try:
        validator(response.data)
    except ValueError as exc:
        raise ApiContractError(f"{label} did not match the pinned schema: {exc}") from exc
