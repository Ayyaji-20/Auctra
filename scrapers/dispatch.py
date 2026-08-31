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


def dispatch(
    source_name: str,
    *,
    resume_client_run_id: str | None = None,
) -> None:
    module_path = SOURCES.get(_normalize(source_name))
    if module_path is None:
        known = ", ".join(available_sources())
        raise SystemExit(f"Unknown source {source_name!r}. Known sources: {known}")

    module = importlib.import_module(module_path)
    main = getattr(module, "main", None)
    if main is None:
        raise SystemExit(f"Source module {module_path!r} has no main()")

    if resume_client_run_id is not None:
        main(resume_client_run_id=resume_client_run_id)
    else:
        main()


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    if not args or args[0] in ("-h", "--help"):
        print("Usage: py run.py <source> [clientRunId]")
        print("Sources:", ", ".join(available_sources()))
        print()
        print("  clientRunId  Optional. Resume a partial crawl for that run.")
        raise SystemExit(0 if args else 2)

    source = args[0]
    resume_client_run_id = args[1] if len(args) > 1 else None
    if len(args) > 2:
        raise SystemExit("Too many arguments. Usage: py run.py <source> [clientRunId]")

    dispatch(source, resume_client_run_id=resume_client_run_id)


if __name__ == "__main__":
    main()
