from __future__ import annotations

import argparse
import sys

from config.settings import Settings
from scrapers.sources.baank_net import load_baank_net_config
from scrapers.sources.baank_net.daemon import run_daemon
from scrapers.sources.baank_net.run.command import run_to_completion
from scrapers.sources.baank_net.listener.worker import run_worker


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "BAANKNET ingestion. Production is daemon + listener "
            "(python run.py scrapers)."
        ),
    )
    subparsers = parser.add_subparsers(dest="command")

    run_parser = subparsers.add_parser(
        "run",
        help="Local one-shot crawl for tests and the local JSON sink.",
    )
    run_parser.add_argument(
        "--resume",
        metavar="CLIENT_RUN_ID",
        help="Resume a specific clientRunId (default: auto-resume fresh checkpoint).",
    )

    subparsers.add_parser(
        "daemon",
        help="Long-lived daemon: poll API schedule and enqueue listing discoveries.",
    )

    subparsers.add_parser(
        "listener",
        aliases=["worker"],
        help="Long-lived listener: poll SQS and process queued property details.",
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
    if args.command in ("listener", "worker"):
        return "listener"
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
    source_config = load_baank_net_config(settings)
    mode = _resolve_mode(args, settings)

    if mode == "daemon":
        run_daemon(settings, source_config)
        raise SystemExit(0)

    if mode == "listener":
        run_worker(settings, source_config)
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
