from __future__ import annotations

SOURCES: dict[str, str] = {
    "baanknet": "scrapers.sources.baank_net.cli",
}


def normalize_source_name(name: str) -> str:
    return name.lower().replace("-", "").replace("_", "")

#Returns sorted list of registered source names
def available_sources() -> list[str]:
    return sorted(SOURCES)
