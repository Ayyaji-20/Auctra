import errno
import os
import threading

import pytest

from utils import file_lock
from utils.file_lock import InterProcessFileLock


def test_lock_contention_has_a_deadline(tmp_path):
    with InterProcessFileLock(tmp_path / "run.lock"):
        waiting = InterProcessFileLock(tmp_path / "run.lock", timeout_seconds=0)
        with pytest.raises(TimeoutError):
            waiting.acquire()
        assert waiting._handle is None


def test_cancelled_lock_does_not_leak_handle(tmp_path):
    event = threading.Event()
    event.set()
    lock = InterProcessFileLock(tmp_path / "run.lock", cancelled=event)
    with pytest.raises(InterruptedError):
        lock.acquire()
    assert lock._handle is None
    with InterProcessFileLock(tmp_path / "run.lock"):
        pass


def test_unexpected_lock_error_is_not_retried(tmp_path, monkeypatch):
    calls = []
    def fail(*args):
        calls.append(args)
        raise OSError(errno.EBADF, "bad descriptor")
    if os.name == "nt":
        monkeypatch.setattr(file_lock.msvcrt, "locking", fail)
    else:
        monkeypatch.setattr(file_lock.fcntl, "flock", fail)
    lock = InterProcessFileLock(tmp_path / "run.lock")
    with pytest.raises(OSError, match="bad descriptor"):
        lock.acquire()
    assert len(calls) == 1
    assert lock._handle is None
