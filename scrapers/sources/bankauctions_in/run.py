from __future__ import annotations

import time

from scrapers.supervisor.jobs import ChildJob
from scrapers.supervisor.processes import start_child, stop_children


def main(argv: list[str] | None = None) -> None:
    command = argv[0] if argv else None
    if command == "daemon":
        from scrapers.sources.bankauctions_in.daemon import main as run_daemon

        raise SystemExit(run_daemon())
    if command in ("listener", "worker"):
        from scrapers.sources.bankauctions_in.listener import main as run_listener

        raise SystemExit(run_listener())
    _run_daemon_and_listener()


def _run_daemon_and_listener() -> None:
    # Listener starts first so it is waiting when the daemon sends the first batch.
    jobs = (
        ChildJob("bankauctions_in", "listener"),
        ChildJob("bankauctions_in", "daemon"),
    )
    children = tuple(start_child(job) for job in jobs)
    exit_code = 0
    try:
        while True:
            finished = [child.poll() for child in children if child.poll() is not None]
            if finished:
                exit_code = next((code for code in finished if code not in (0, None)), 0)
                break
            time.sleep(0.5)
    except KeyboardInterrupt:
        exit_code = 130
    finally:
        stop_children(children)
    raise SystemExit(exit_code)
