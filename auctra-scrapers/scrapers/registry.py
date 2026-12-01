from __future__ import annotations

SOURCES: dict[str, str] = {
    "baanknet": "scrapers.sources.baank_net.cli",
    # forbankautions_in
    "bankauctions_in": "scrapers.sources.bankauctions_in.run",
    "c1bankeauction": "scrapers.sources.c1_bankeauction.cli",
}


def normalize_source_name(name: str) -> str:
    return name.lower().replace("-", "").replace("_", "")

#Returns sorted list of registered source names
def available_sources() -> list[str]:
    return sorted(SOURCES)
