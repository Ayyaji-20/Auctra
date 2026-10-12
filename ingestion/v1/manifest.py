from __future__ import annotations

import json
from pathlib import Path

from ingestion.v1.constants import CONTRACT_VERSION, PINNED_MANIFEST_CHECKSUM
from ingestion.v1.paths import api_contracts_root, manifest_pin_path
from ingestion.v1.validation import ContractValidator


def load_pin() -> dict:
    return json.loads(manifest_pin_path().read_text(encoding="utf-8"))


def load_api_manifest() -> dict:
    path = api_contracts_root() / "manifest.json"
    if not path.is_file():
        raise FileNotFoundError(
            f"API manifest not found at {path}. "
            "Set AUCTRA_API_CONTRACTS or clone auctra-api alongside auctra-scrapers."
        )
    return json.loads(path.read_text(encoding="utf-8"))


def assert_manifest_pin_matches_api() -> None:
    pin = load_pin()
    manifest = load_api_manifest()
    assert pin["contractVersion"] == CONTRACT_VERSION
    assert manifest["contractVersion"] == CONTRACT_VERSION
    assert pin["manifestChecksum"] == PINNED_MANIFEST_CHECKSUM
    assert manifest["checksum"] == pin["manifestChecksum"]
    # The backend fixture checksum alone does not identify schema definitions.
    ContractValidator(api_contracts_root()).verify()
