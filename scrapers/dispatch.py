from __future__ import annotations

import importlib
import sys

SOURCES: dict[str, str] = {
    "baanknet": "scrapers.sources.baank_net.cli",
}


def _normalize(name: str) -> str:
    return name.lower().replace("-", "").replace("_", "")


def available_sources() -> list[str]:
    return sorted(SOURCES)


def dispatch(source_name: str, *, argv: list[str] | None = None) -> None:
    module_path = SOURCES.get(_normalize(source_name))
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
        print("Usage: py run.py <source> [options]")
        print("Sources:", ", ".join(available_sources()))
        print()
        print("  py run.py baanknet run              Scheduled run-to-completion")
        print("  py run.py baanknet daemon           Long-running daemon (HTTP sink)")
        print("  py run.py baanknet --once           Same as run (backward compatible)")
        print("  py run.py baanknet run --resume ID  Resume one-shot crawl")
        raise SystemExit(0 if args else 2)

    source = args[0]
    source_argv = args[1:]
    dispatch(source, argv=source_argv)


if __name__ == "__main__":
    main()
