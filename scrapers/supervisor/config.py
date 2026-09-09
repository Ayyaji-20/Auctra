from __future__ import annotations

from pathlib import Path

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from scrapers.registry import available_sources
from scrapers.supervisor.paths import DEFAULT_CONFIG_PATH


class SupervisorConfigError(ValueError):
    pass


class SupervisorConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scrapers: dict[str, bool] = Field(default_factory=dict)

    def enabled_names(self) -> tuple[str, ...]:
        return tuple(name for name, on in self.scrapers.items() if on)


def load_supervisor_config(path: Path | None = None) -> SupervisorConfig:
    config_path = path or DEFAULT_CONFIG_PATH
    if not config_path.is_file():
        raise SupervisorConfigError(f"Supervisor config not found: {config_path}")
    try:
        raw = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise SupervisorConfigError(f"Invalid YAML in {config_path}: {exc}") from exc
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise SupervisorConfigError(f"{config_path} must be a YAML mapping")
    try:
        config = SupervisorConfig.model_validate(raw)
    except ValidationError as exc:
        raise SupervisorConfigError(f"Invalid supervisor config: {exc}") from exc
    _assert_known_sources(config, config_path)
    return config


def _assert_known_sources(config: SupervisorConfig, config_path: Path) -> None:
    known = set(available_sources())
    unknown = sorted(name for name in config.scrapers if name not in known)
    if unknown:
        raise SupervisorConfigError(
            f"Unknown scraper(s) in {config_path}: {', '.join(unknown)}. "
            f"Known: {', '.join(sorted(known))}"
        )
