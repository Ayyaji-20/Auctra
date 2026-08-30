from __future__ import annotations

import json
import logging
from functools import lru_cache
from typing import Any

import jsonschema

from ingestion.v1.paths import api_contracts_root

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _batch_request_schema() -> dict[str, Any] | None:
    schema_path = api_contracts_root() / "schemas" / "batch.request.json"
    if not schema_path.is_file():
        return None
    return json.loads(schema_path.read_text(encoding="utf-8"))


def validate_batch_request(batch: dict[str, Any]) -> None:
    schema = _batch_request_schema()
    if schema is None:
        logger.warning(
            "Skipping batch.request schema validation; API contracts not found "
            "(set AUCTRA_API_CONTRACTS or clone auctra-api alongside auctra-scrapers)"
        )
        return
    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(batch), key=lambda err: err.path)
    if errors:
        messages = "\n".join(f"{err.json_path}: {err.message}" for err in errors)
        raise ValueError(f"Batch request failed schema validation:\n{messages}")
