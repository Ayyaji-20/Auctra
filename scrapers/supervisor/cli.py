from __future__ import annotations

import argparse
import sys
from pathlib import Path

from scrapers.supervisor.config import (
    DEFAULT_CONFIG_PATH,
    SupervisorConfigError,
    load_supervisor_config,
)
from scrapers.supervisor.jobs import SupervisorPlanError, jobs_from_config
from scrapers.supervisor.runner import run_supervisor
from utils.logger import get_logger

logger = get_logger("scrapers.supervisor")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Start enabled scrapers (daemon + worker) from config/scrapers.yaml.",
    )
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG_PATH)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    try:
        jobs = jobs_from_config(load_supervisor_config(args.config))
    except (SupervisorConfigError, SupervisorPlanError) as exc:
        logger.error("%s", exc)
        raise SystemExit(2) from exc
    if args.dry_run:
        for job in jobs:
            logger.info("Would start %s", job.label)
        raise SystemExit(0)
    raise SystemExit(run_supervisor(jobs))
