from __future__ import annotations

from dataclasses import dataclass

from scrapers.supervisor.config import SupervisorConfig
from scrapers.supervisor.paths import RUN_PY

ROLES: tuple[str, ...] = ("listener", "daemon")  # listener first so SQS drains before enqueue


@dataclass(frozen=True)
class ChildJob:
    source: str
    role: str
    
    # A clean, human-readable name for logging
    @property
    def label(self) -> str:
        return f"{self.source}.{self.role}"
    
    # Builds the exact OS terminal command to launch this child process
    def argv(self, python_executable: str) -> list[str]:
        return [python_executable, str(RUN_PY), self.source, self.role]


class SupervisorPlanError(ValueError):
    pass


def jobs_from_config(config: SupervisorConfig) -> tuple[ChildJob, ...]:
    jobs = tuple(
        ChildJob(source=name, role=role)
        for name in config.enabled_names()
        for role in ROLES
    )
    if not jobs:
        raise SupervisorPlanError(
            "No scrapers are enabled. Set scrapers.<name>: true for at least one source."
        )
    return jobs
