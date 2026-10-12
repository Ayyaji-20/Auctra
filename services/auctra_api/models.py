from __future__ import annotations

from dataclasses import dataclass, field

from services.auctra_api.errors import ApiResponseError
from utils.json_types import JsonObject


@dataclass(frozen=True)
class ApiResponse:
    """Parsed success envelope: HTTP status plus the `data` object."""

    status_code: int
    data: JsonObject

    @property
    def created(self) -> bool:
        # 201 = first accept, 200 = idempotent replay of an earlier accept.
        return self.status_code == 201


@dataclass(frozen=True)
class ApiLimits:
    max_batch_records: int
    max_body_bytes: int


@dataclass(frozen=True)
class RunStartResult:
    crawl_run_id: str
    client_run_id: str
    contract_version: str
    status: str
    last_accepted_sequence: int
    limits: ApiLimits
    created: bool

    @classmethod
    def from_response(cls, response: ApiResponse) -> RunStartResult:
        data = response.data
        limits = _require_dict(data, "limits", context="run start response")
        return cls(
            crawl_run_id=_require_str(data, "crawlRunId", context="run start response"),
            client_run_id=_require_str(data, "clientRunId", context="run start response"),
            contract_version=_require_str(
                data, "contractVersion", context="run start response"
            ),
            status=_require_str(data, "status", context="run start response"),
            last_accepted_sequence=_require_int(
                data, "lastAcceptedSequence", context="run start response"
            ),
            limits=ApiLimits(
                max_batch_records=_require_int(
                    limits, "maxBatchRecords", context="run start limits"
                ),
                max_body_bytes=_require_int(
                    limits, "maxBodyBytes", context="run start limits"
                ),
            ),
            created=response.created,
        )


@dataclass(frozen=True)
class RecordResult:
    record_key: str
    status: str
    errors: list[JsonObject] = field(default_factory=list)

    @property
    def invalid(self) -> bool:
        return self.status == "INVALID"


@dataclass(frozen=True)
class BatchAcceptResult:
    crawl_run_id: str
    batch_id: str
    sequence: int
    status: str
    record_count: int
    valid_count: int
    invalid_count: int
    results: list[RecordResult]
    created: bool

    def validate_for(self, crawl_run_id: str, batch: JsonObject) -> None:
        expected = [record["recordKey"] for record in batch["records"]]
        actual = [record.record_key for record in self.results]
        invalid = sum(record.invalid for record in self.results)
        if (self.crawl_run_id != crawl_run_id or self.batch_id != batch["batchId"]
                or self.sequence != batch["sequence"] or self.status != "ACCEPTED"
                or len(expected) != len(set(expected)) or len(actual) != len(set(actual))
                or set(actual) != set(expected) or self.record_count != len(expected)
                or self.invalid_count != invalid or self.valid_count != len(actual) - invalid
                or any(record.status not in ("VALID", "INVALID") for record in self.results)):
            raise ApiResponseError("Batch acknowledgement does not match submitted identities/counts")

    @property
    def is_replay(self) -> bool:
        return not self.created

    @property
    def invalid_record_keys(self) -> list[str]:
        return [item.record_key for item in self.results if item.invalid]

    @classmethod
    def from_records(
        cls,
        *,
        crawl_run_id: str,
        batch_id: str,
        sequence: int,
        results: list[RecordResult],
        created: bool = True,
        status: str = "ACCEPTED",
    ) -> BatchAcceptResult:
        valid_count = sum(1 for item in results if not item.invalid)
        invalid_count = sum(1 for item in results if item.invalid)
        return cls(
            crawl_run_id=crawl_run_id,
            batch_id=batch_id,
            sequence=sequence,
            status=status,
            record_count=len(results),
            valid_count=valid_count,
            invalid_count=invalid_count,
            results=results,
            created=created,
        )

    @classmethod
    def from_response(cls, response: ApiResponse) -> BatchAcceptResult:
        data = response.data
        context = "batch response"
        raw_results = data.get("results")
        if not isinstance(raw_results, list):
            raise ApiResponseError(f"{context} is missing the results array")

        return cls(
            crawl_run_id=_require_str(data, "crawlRunId", context=context),
            batch_id=_require_str(data, "batchId", context=context),
            sequence=_require_int(data, "sequence", context=context),
            status=_require_str(data, "status", context=context),
            record_count=_require_int(data, "recordCount", context=context),
            valid_count=_require_int(data, "validCount", context=context),
            invalid_count=_require_int(data, "invalidCount", context=context),
            results=[
                RecordResult(
                    record_key=str(item.get("recordKey", "")),
                    status=str(item.get("status", "")),
                    errors=[
                        error
                        for error in item.get("errors") or []
                        if isinstance(error, dict)
                    ],
                )
                for item in raw_results
                if isinstance(item, dict)
            ],
            created=response.created,
        )


@dataclass(frozen=True)
class AssetUploadUrlResult:
    asset_id: str
    storage_bucket: str
    storage_key: str
    upload_required: bool
    status: str
    upload_url: str | None
    upload_method: str | None
    upload_headers: dict[str, str] | None
    expires_at: str | None
    created: bool

    @classmethod
    def from_response(cls, response: ApiResponse) -> AssetUploadUrlResult:
        data = response.data
        context = "asset uploadUrl response"
        upload_required = _require_bool(data, "uploadRequired", context=context)
        status = _require_str(data, "status", context=context)
        upload_url = _nullable_str(data, "uploadUrl", context=context)
        upload_method = _nullable_str(data, "uploadMethod", context=context)
        expires_at = _nullable_str(data, "expiresAt", context=context)
        upload_headers = _parse_upload_headers(data.get("uploadHeaders"), context=context)

        if upload_required:
            if not upload_url:
                raise ApiResponseError(f"{context} is missing uploadUrl")
            if upload_method != "PUT":
                raise ApiResponseError(f"{context} has invalid uploadMethod")
            if upload_headers is None:
                raise ApiResponseError(f"{context} is missing uploadHeaders.Content-Type")

        return cls(
            asset_id=_require_str(data, "assetId", context=context),
            storage_bucket=_require_str(data, "storageBucket", context=context),
            storage_key=_require_str(data, "storageKey", context=context),
            upload_required=upload_required,
            status=status,
            upload_url=upload_url,
            upload_method=upload_method,
            upload_headers=upload_headers,
            expires_at=expires_at,
            created=response.created,
        )


@dataclass(frozen=True)
class AssetCompleteResult:
    asset_id: str
    storage_bucket: str
    storage_key: str
    status: str
    byte_size: int
    checksum_sha256: str
    completed_at: str

    @classmethod
    def from_response(cls, response: ApiResponse) -> AssetCompleteResult:
        data = response.data
        context = "asset complete response"
        return cls(
            asset_id=_require_str(data, "assetId", context=context),
            storage_bucket=_require_str(data, "storageBucket", context=context),
            storage_key=_require_str(data, "storageKey", context=context),
            status=_require_str(data, "status", context=context),
            byte_size=_require_int(data, "byteSize", context=context),
            checksum_sha256=_require_str(data, "checksumSha256", context=context),
            completed_at=_require_str(data, "completedAt", context=context),
        )


@dataclass(frozen=True)
class AssetLookupFileResult:
    original_filename: str
    asset_kind: str
    decision: str
    storage_bucket: str | None
    storage_key: str | None
    checksum_sha256: str | None
    byte_size: int | None
    mime_type: str | None
    etag: str | None = None

    @property
    def reused(self) -> bool:
        return self.decision == "REUSE"


@dataclass(frozen=True)
class AssetLookupResult:
    record_key: str
    files: tuple[AssetLookupFileResult, ...]

    @classmethod
    def from_response(cls, response: ApiResponse) -> AssetLookupResult:
        data = response.data
        context = "asset lookup response"
        raw_files = data.get("files")
        if not isinstance(raw_files, list):
            raise ApiResponseError(f"{context} is missing the files array")
        return cls(
            record_key=_require_str(data, "recordKey", context=context),
            files=tuple(
                _parse_lookup_file(item, context=context)
                for item in raw_files
                if isinstance(item, dict)
            ),
        )


def _parse_lookup_file(item: JsonObject, *, context: str) -> AssetLookupFileResult:
    byte_size_raw = item.get("byteSize")
    byte_size = (
        int(byte_size_raw)
        if isinstance(byte_size_raw, (int, float)) and not isinstance(byte_size_raw, bool)
        else None
    )
    return AssetLookupFileResult(
        original_filename=_require_str(item, "originalFilename", context=context),
        asset_kind=_require_str(item, "assetKind", context=context),
        decision=_require_str(item, "decision", context=context),
        storage_bucket=_nullable_str(item, "storageBucket", context=context),
        storage_key=_nullable_str(item, "storageKey", context=context),
        checksum_sha256=_nullable_str(item, "checksumSha256", context=context),
        byte_size=byte_size,
        mime_type=_nullable_str(item, "mimeType", context=context),
        etag=_nullable_str(item, "etag", context=context),
    )


@dataclass(frozen=True)
class CrawlRunStatus:
    """Server view of a crawl run (status, complete, and fail responses)."""

    crawl_run_id: str
    client_run_id: str
    status: str
    is_complete: bool
    last_accepted_sequence: int
    received_count: int
    valid_count: int
    invalid_count: int
    raw: JsonObject = field(default_factory=dict)

    @classmethod
    def from_response(cls, response: ApiResponse) -> CrawlRunStatus:
        data = response.data
        context = "crawl run status response"
        return cls(
            crawl_run_id=_require_str(data, "crawlRunId", context=context),
            client_run_id=_require_str(data, "clientRunId", context=context),
            status=_require_str(data, "status", context=context),
            is_complete=bool(data.get("isComplete", False)),
            last_accepted_sequence=_require_int(
                data, "lastAcceptedSequence", context=context
            ),
            received_count=int(data.get("receivedCount") or 0),
            valid_count=int(data.get("validCount") or 0),
            invalid_count=int(data.get("invalidCount") or 0),
            raw=dict(data),
        )


def _require_dict(data: JsonObject, key: str, *, context: str) -> JsonObject:
    value = data.get(key)
    if not isinstance(value, dict):
        raise ApiResponseError(f"{context} is missing the {key!r} object")
    return value


def _require_str(data: JsonObject, key: str, *, context: str) -> str:
    value = data.get(key)
    if not isinstance(value, str) or not value:
        raise ApiResponseError(f"{context} is missing a non-empty {key!r}")
    return value


def _require_int(data: JsonObject, key: str, *, context: str) -> int:
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ApiResponseError(f"{context} is missing a numeric {key!r}")
    return int(value)


def _require_bool(data: JsonObject, key: str, *, context: str) -> bool:
    value = data.get(key)
    if not isinstance(value, bool):
        raise ApiResponseError(f"{context} is missing boolean {key!r}")
    return value


def _nullable_str(data: JsonObject, key: str, *, context: str) -> str | None:
    value = data.get(key)
    if value is None:
        return None
    if not isinstance(value, str):
        raise ApiResponseError(f"{context} has invalid {key!r}")
    return value


def _parse_upload_headers(
    headers_raw: object,
    *,
    context: str,
) -> dict[str, str] | None:
    if headers_raw is None:
        return None
    if not isinstance(headers_raw, dict):
        raise ApiResponseError(f"{context} has invalid uploadHeaders")
    content_type = headers_raw.get("Content-Type")
    if not isinstance(content_type, str) or not content_type:
        return None
    return {"Content-Type": content_type}
