from __future__ import annotations

import argparse
import sys

from config.settings import Settings
from scrapers.sources.c1_bankeauction.config import load_c1_config


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python run.py c1_bankeauction",
        description="C1 Bankeauctions ingestion.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    run_parser = subparsers.add_parser(
        "run",
        help="One-shot crawl in one process (local JSON batches, or the API with INGESTION_SINK=http).",
    )
    run_parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Stop after this many listings (development cap); the run is reported as limited.",
    )
    subparsers.add_parser("daemon", help="Start or resume scheduled runs and queue every auction.")
    subparsers.add_parser("listener", help="Process queued auctions and complete runs.")
    subparsers.add_parser("worker", help="Same as listener (name used by the supervisor).")
    return parser


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    if args.command == "daemon":
        from scrapers.sources.c1_bankeauction.daemon import main as daemon_main

        raise SystemExit(daemon_main())
    if args.command in ("listener", "worker"):
        from scrapers.sources.c1_bankeauction.listener import main as listener_main

        raise SystemExit(listener_main())

    from scrapers.sources.c1_bankeauction.run import run_once

    settings = Settings()
    config = load_c1_config(settings)
    if args.limit is not None and args.limit <= 0:
        raise SystemExit("--limit must be greater than 0")
    result = run_once(settings, config, limit=args.limit)
    raise SystemExit(result.exit_code)


if __name__ == "__main__":
    main(sys.argv[1:])
