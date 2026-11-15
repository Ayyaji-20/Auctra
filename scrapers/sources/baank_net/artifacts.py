from __future__ import annotations

from pathlib import Path

#Temporary Helper files
SIDECAR_SUFFIXES = (".processed.json", ".cancel_req.json", ".complete_req.json")


def checkpoint_paths(directory: Path) -> list[Path]:
    return sorted(path for path in directory.glob("*.json")
                  if not path.name.endswith(SIDECAR_SUFFIXES))
