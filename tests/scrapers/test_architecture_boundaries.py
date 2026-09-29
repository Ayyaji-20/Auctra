"""AST-based architecture import boundary tests.

Rules:
- scrapers.workqueue must not import scrapers.workers or scrapers.sources
- scrapers.workers must not import scrapers.sources (including baank_net)
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

SCRAPERS_ROOT = Path(__file__).resolve().parents[2] / "scrapers"
WORKQUEUE_DIR = SCRAPERS_ROOT / "workqueue"
WORKERS_DIR = SCRAPERS_ROOT / "workers"


def _iter_python_files(directory: Path) -> list[Path]:
    return sorted(path for path in directory.rglob("*.py") if path.is_file())


def _imported_modules(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    modules: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                modules.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.module is None:
                continue
            if node.level and node.level > 0:
                # Relative imports within the package are fine; resolve to absolute.
                package_parts = path.relative_to(SCRAPERS_ROOT).parts[:-1]
                if node.level > len(package_parts) + 1:
                    continue
                base = package_parts[: len(package_parts) - (node.level - 1)]
                absolute = ".".join(("scrapers", *base, node.module)).rstrip(".")
                modules.add(absolute)
            else:
                modules.add(node.module)
    return modules


def _forbidden_hits(modules: set[str], prefixes: tuple[str, ...]) -> list[str]:
    hits: list[str] = []
    for module in sorted(modules):
        for prefix in prefixes:
            if module == prefix or module.startswith(prefix + "."):
                hits.append(module)
                break
    return hits


@pytest.mark.parametrize("path", _iter_python_files(WORKQUEUE_DIR), ids=lambda p: p.name)
def test_workqueue_does_not_import_workers_or_sources(path: Path) -> None:
    hits = _forbidden_hits(
        _imported_modules(path),
        ("scrapers.workers", "scrapers.sources"),
    )
    assert hits == [], f"{path.name} imports forbidden modules: {hits}"


@pytest.mark.parametrize("path", _iter_python_files(WORKERS_DIR), ids=lambda p: p.name)
def test_workers_do_not_import_source_implementations(path: Path) -> None:
    hits = _forbidden_hits(
        _imported_modules(path),
        ("scrapers.sources",),
    )
    assert hits == [], f"{path.name} imports source modules: {hits}"
