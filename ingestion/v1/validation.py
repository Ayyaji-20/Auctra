from __future__ import annotations

import json
import logging
from functools import lru_cache

import jsonschema

from config.settings import Settings
from ingestion.v1.paths import api_contracts_root
from utils.json_types import JsonObject, as_json_object

logger = logging.getLogger(__name__)

def is_schema_validation_skipped(settings: Settings | None = None) -> bool:
    if settings is None:
        settings = Settings()
    return settings.ingestion_sink == "local" and settings.ingestion_skip_schema_validation

    
#Verify that all required JSON schemas exist and are valid JSON
def verify_schemas_exist(settings: Settings | None = None) -> None:
    if is_schema_validation_skipped(settings):
        logger.warning(
            "Schema validation is explicitly disabled in settings "
            "(INGESTION_SKIP_SCHEMA_VALIDATION=true in local mode)"
        )
        return

    required = [
        "run-start.request.json",
        "batch.request.json",
        "complete.request.json",
        "fail.request.json",
        "run-start.response.json",
        "batch.response.json",
        "asset-upload-url.request.json",
        "asset-upload-url.response.json",
        "asset-complete.request.json",
        "asset-complete.response.json",
        "asset-lookup.request.json",
        "asset-lookup.response.json",
    ]
    
    missing = []
    for schema_name in required:
        if _load_schema(schema_name) is None:
            missing.append(schema_name)
            
    if missing:
        raise FileNotFoundError(
            f"Missing required API contract schemas: {', '.join(missing)}. "
            "Ensure the auctra-api repository is cloned alongside auctra-scrapers, "
            "or AUCTRA_API_CONTRACTS is correctly set."
        )


@lru_cache(maxsize=None)
def _load_schema(file_name: str) -> JsonObject | None:
    schema_path = api_contracts_root() / "schemas" / file_name
    if not schema_path.is_file():
        return None
    loaded: object = json.loads(schema_path.read_text(encoding="utf-8"))
    return as_json_object(loaded)


def _validate(payload: JsonObject, file_name: str, *, label: str) -> None:
    schema = _load_schema(file_name)
    if schema is None:
        if is_schema_validation_skipped():
            logger.warning("Skipping schema validation for %s; missing %s", label, file_name)
            return
        raise FileNotFoundError(
            f"Missing required schema '{file_name}' for {label}. "
            "Validation is required unless explicitly disabled in local mode."
        )

    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(payload), key=lambda err: err.path)
    if errors:
        messages = "\n".join(f"{err.json_path}: {err.message}" for err in errors)
        raise ValueError(f"{label} failed schema validation:\n{messages}")


def validate_run_start_request(payload: JsonObject) -> None:
    _validate(payload, "run-start.request.json", label="run-start.request")


def validate_batch_request(batch: JsonObject) -> None:
    _validate(batch, "batch.request.json", label="batch.request")


def validate_complete_request(payload: JsonObject) -> None:
    _validate(payload, "complete.request.json", label="complete.request")


def validate_fail_request(payload: JsonObject) -> None:
    _validate(payload, "fail.request.json", label="fail.request")


def validate_run_start_response(data: JsonObject) -> None:
    _validate(data, "run-start.response.json", label="run-start.response")


def validate_batch_response(data: JsonObject) -> None:
    _validate(data, "batch.response.json", label="batch.response")


def validate_asset_upload_url_request(payload: JsonObject) -> None:
    _validate(payload, "asset-upload-url.request.json", label="asset-upload-url.request")


def validate_asset_upload_url_response(data: JsonObject) -> None:
    _validate(
        data,
        "asset-upload-url.response.json",
        label="asset-upload-url.response",
    )


def validate_asset_complete_request(payload: JsonObject) -> None:
    _validate(payload, "asset-complete.request.json", label="asset-complete.request")


def validate_asset_complete_response(data: JsonObject) -> None:
    _validate(data, "asset-complete.response.json", label="asset-complete.response")


def validate_asset_lookup_request(payload: JsonObject) -> None:
    _validate(payload, "asset-lookup.request.json", label="asset-lookup.request")


def validate_asset_lookup_response(data: JsonObject) -> None:
    _validate(data, "asset-lookup.response.json", label="asset-lookup.response")
