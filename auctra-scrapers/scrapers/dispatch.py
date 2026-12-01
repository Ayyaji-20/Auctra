from __future__ import annotations

import importlib
import sys

from scrapers.registry import SOURCES, available_sources, normalize_source_name
from scrapers.supervisor.cli import main as supervisor_main


def dispatch(source_name: str, *, argv: list[str] | None = None) -> None:
    normalized = normalize_source_name(source_name)
    module_path = next(
        (
            path
            for name, path in SOURCES.items()
            if name == source_name or normalize_source_name(name) == normalized
        ),
        None,
    )
    if module_path is None:
        known = ", ".join(available_sources())
        raise SystemExit(f"Unknown source {source_name!r}. Known sources: {known}")

    module = importlib.import_module(module_path)
    main = getattr(module, "main", None)
    if main is None:
        raise SystemExit(f"Source module {module_path!r} has no main()")

    if argv is not None:
        main(argv)
    else:
        main()


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    if not args or args[0] in ("-h", "--help"):
        print("Usage: python run.py <source> [options]")
        print("       Windows without python on PATH: py run.py <source> [options]")
        print("Sources:", ", ".join(available_sources()))
        print()
        print("  python run.py scrapers                  Start enabled sources (listener + daemon each)")
        print("  python run.py scrapers --dry-run        Print processes that would start")
        print("  python run.py <source> daemon           Scheduler: discover + enqueue to the source's queue")
        print("  python run.py <source> listener         Process the source's queue (alias: worker)")
        print("  python run.py <source> run              Local one-shot (local JSON sink by default)")
        print("  python run.py baanknet run --resume ID  Resume a local one-shot crawl")
        print("  python run.py c1bankeauction run --limit 10   C1 one-shot with a development cap")
        raise SystemExit(0 if args else 2)

    if args[0] == "scrapers":
        supervisor_main(args[1:])
        return

    source = args[0]
    source_argv = args[1:]
    dispatch(source, argv=source_argv)


if __name__ == "__main__":
    main()
