from __future__ import annotations

import errno
import math
import os
import threading
import time
from pathlib import Path
from types import TracebackType

class InterProcessFileLock:
    def __init__(self, path: Path, *, poll_seconds: float = 0.05,
                 timeout_seconds: float = 60.0, cancelled: threading.Event | None = None) -> None:
        if not math.isfinite(poll_seconds) or poll_seconds <= 0:
            raise ValueError("poll_seconds must be finite and positive")
        if not math.isfinite(timeout_seconds) or timeout_seconds < 0:
            raise ValueError("timeout_seconds must be finite and nonnegative")
        self._path = path
        self._poll_seconds = poll_seconds
        self._timeout_seconds = timeout_seconds
        self._cancelled = cancelled
        self._handle = None

    def acquire(self) -> None:
        if self._handle is not None:
            raise RuntimeError("Lock is already acquired")
        self._path.parent.mkdir(parents=True, exist_ok=True)
        handle = open(self._path, "a+b")
        deadline = time.monotonic() + self._timeout_seconds
        try:
            while True:
                if self._cancelled is not None and self._cancelled.is_set():
                    raise InterruptedError("File lock acquisition cancelled")
                try:
                    if os.name == "nt":
                        import msvcrt

                        handle.seek(0)
                        try:
                            if handle.read(1) == b"":
                                handle.write(b"\0")
                                handle.flush()
                        except OSError as read_exc:
                            if read_exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                                raise
                        handle.seek(0)
                        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    else:
                        import fcntl

                        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self._handle = handle
                    return
                except OSError as exc:
                    if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                        raise
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError(f"Timed out acquiring file lock: {self._path}") from exc
                    delay = min(self._poll_seconds, remaining)
                    if self._cancelled is not None:
                        self._cancelled.wait(delay)
                    else:
                        time.sleep(delay)
        except BaseException:
            handle.close()
            raise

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

    def __exit__(self, exc_type: type[BaseException] | None,
                 exc: BaseException | None, tb: TracebackType | None) -> None:
        self.release()
