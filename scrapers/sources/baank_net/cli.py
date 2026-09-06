from __future__ import annotations

import argparse
import sys

from config.settings import Settings
from scrapers.sources.baank_net import BaankNetConfig
from scrapers.sources.baank_net.daemon import run_daemon
from scrapers.sources.baank_net.run_command import run_to_completion


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run the BAANKNET scraper (scheduled run or long-lived daemon).",
    )
    subparsers = parser.add_subparsers(dest="command")

    run_parser = subparsers.add_parser(
        "run",
        help="Scheduled run-to-completion: crawl once, finalize, and exit.",
    )
    run_parser.add_argument(
        "--resume",
        metavar="CLIENT_RUN_ID",
        help="Resume a specific clientRunId (default: auto-resume fresh checkpoint).",
    )

    subparsers.add_parser(
        "daemon",
        help="Long-lived daemon that polls runtime policy and crawls on schedule.",
    )

    # Backward-compatible flags when no subcommand is given.
    parser.add_argument(
        "--once",
        action="store_true",
        help="Same as the run subcommand (single crawl then exit).",
    )
    parser.add_argument(
        "--resume",
        metavar="CLIENT_RUN_ID",
        help="Resume a specific clientRunId (run / --once mode only).",
    )
    return parser


def _resolve_mode(args: argparse.Namespace, settings: Settings) -> str:
    if args.command == "daemon":
        return "daemon"
    if args.command == "run" or args.once or args.resume is not None:
        return "run"
    if settings.ingestion_sink == "http":
        return "daemon"
    return "run"


def _resume_id(args: argparse.Namespace) -> str | None:
    return getattr(args, "resume", None)


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    settings = Settings()
    source_config = BaankNetConfig()
    mode = _resolve_mode(args, settings)

    if mode == "daemon":
        run_daemon(settings, source_config)
        raise SystemExit(0)

    raise SystemExit(
        run_to_completion(
            resume_client_run_id=_resume_id(args),
            settings=settings,
            source_config=source_config,
        )
    )


if __name__ == "__main__":
    main(sys.argv[1:])
