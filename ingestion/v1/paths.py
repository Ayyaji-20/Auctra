from __future__ import annotations

import os
from pathlib import Path

SCRAPER_ROOT = Path(__file__).resolve().parents[2]


def api_contracts_root() -> Path:
    override = os.environ.get("AUCTRA_API_CONTRACTS")
    if override:
        return Path(override)
    return SCRAPER_ROOT.parent / "auctra-api" / "contracts" / "ingestion" / "v1"


def schema_path(name: str) -> Path:
    return api_contracts_root() / "schemas" / name


def manifest_pin_path() -> Path:
    return SCRAPER_ROOT / "contracts" / "ingestion" / "v1" / "manifest.pin.json"
