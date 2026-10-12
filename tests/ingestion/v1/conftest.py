from __future__ import annotations

import json
import os
from pathlib import Path

import jsonschema
import pytest

from ingestion.v1.paths import api_contracts_root


@pytest.fixture(scope="session")
def contracts_root() -> Path:
    root = api_contracts_root()
    if not (root / "manifest.json").is_file():
        if os.environ.get("CI", "").lower() in {"1", "true"}:
            pytest.fail("CI requires API contracts; set AUCTRA_API_CONTRACTS")
        pytest.skip(
            "API contracts not found; set AUCTRA_API_CONTRACTS or clone auctra-api "
            "alongside auctra-scrapers."
        )
    return root


@pytest.fixture(scope="session")
def record_schema(contracts_root: Path) -> dict:
    return json.loads((contracts_root / "schemas" / "record.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def batch_request_schema(contracts_root: Path) -> dict:
    return json.loads(
        (contracts_root / "schemas" / "batch.request.json").read_text(encoding="utf-8")
    )


@pytest.fixture(scope="session")
def run_start_request_schema(contracts_root: Path) -> dict:
    return json.loads(
        (contracts_root / "schemas" / "run-start.request.json").read_text(encoding="utf-8")
    )


@pytest.fixture(scope="session")
def complete_request_schema(contracts_root: Path) -> dict:
    return json.loads(
        (contracts_root / "schemas" / "complete.request.json").read_text(encoding="utf-8")
    )


@pytest.fixture(scope="session")
def fail_request_schema(contracts_root: Path) -> dict:
    return json.loads(
        (contracts_root / "schemas" / "fail.request.json").read_text(encoding="utf-8")
    )


@pytest.fixture(scope="session")
def batch_response_schema(contracts_root: Path) -> dict:
    return json.loads(
        (contracts_root / "schemas" / "batch.response.json").read_text(encoding="utf-8")
    )


@pytest.fixture(scope="session")
def run_start_response_schema(contracts_root: Path) -> dict:
    return json.loads(
        (contracts_root / "schemas" / "run-start.response.json").read_text(encoding="utf-8")
    )


def validate_against_schema(instance: object, schema: dict) -> None:
    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(instance), key=lambda err: err.path)
    if errors:
        messages = "\n".join(f"{err.json_path}: {err.message}" for err in errors)
        raise AssertionError(messages)
