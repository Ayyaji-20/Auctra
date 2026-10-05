from __future__ import annotations

import os
import time
from pathlib import Path
from types import TracebackType


# Advisory lock on a stable sidecar file (not the checkpoint JSON itself).
class InterProcessFileLock:

    def __init__(self, path: Path, *, poll_seconds: float = 0.05) -> None:
        self._path = path
        self._poll_seconds = poll_seconds
        self._handle = None

    def acquire(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self._path, "a+b")
        self._handle = handle
        if os.name == "nt":
            import msvcrt

            while True:
                try:
                    handle.seek(0)
                    if handle.read(1) == b"":
                        handle.write(b"\0")
                        handle.flush()
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    return
                except OSError:
                    time.sleep(self._poll_seconds)
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)

    def release(self) -> None:
        handle = self._handle
        if handle is None:
            return
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        finally:
            handle.close()
            self._handle = None

    def __enter__(self) -> InterProcessFileLock:
        self.acquire()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.release()
