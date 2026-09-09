from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
RUN_PY = REPO_ROOT / "run.py"
DEFAULT_CONFIG_PATH = REPO_ROOT / "config" / "scrapers.yaml"
