"""Shared code never imports a source; sources never import each other."""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SOURCES_DIR = REPO_ROOT / "scrapers" / "sources"
SHARED_DIRS = (
    "config",
    "ingestion",
    "models",
    "services",
    "utils",
    "scrapers/base",
    "scrapers/sinks",
    "scrapers/supervisor",
    "scrapers/workqueue",
)


def _python_files(directory: Path) -> list[Path]:
    return sorted(p for p in directory.rglob("*.py") if "__pycache__" not in p.parts)


def _imported_modules(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    modules: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            modules.add(node.module)
    return modules


def _hits(path: Path, prefix: str) -> list[str]:
    return sorted(m for m in _imported_modules(path) if m == prefix or m.startswith(prefix + "."))


SHARED_FILES = [p for d in SHARED_DIRS for p in _python_files(REPO_ROOT / d)]
SOURCES = sorted(p.name for p in SOURCES_DIR.iterdir() if (p / "__init__.py").is_file())


@pytest.mark.parametrize("path", SHARED_FILES, ids=lambda p: str(p.relative_to(REPO_ROOT)))
def test_shared_code_does_not_import_sources(path: Path) -> None:
    assert _hits(path, "scrapers.sources") == []


@pytest.mark.parametrize("source", SOURCES)
def test_sources_do_not_import_each_other(source: str) -> None:
    others = [f"scrapers.sources.{name}" for name in SOURCES if name != source]
    hits = {
        str(path.relative_to(REPO_ROOT)): found
        for path in _python_files(SOURCES_DIR / source)
        if (found := [h for other in others for h in _hits(path, other)])
    }
    assert hits == {}
