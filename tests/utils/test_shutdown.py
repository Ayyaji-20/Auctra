import os
import signal
import threading
import time

from utils.shutdown import ShutdownFlag


def test_sleep_returns_false_after_full_wait():
    flag = ShutdownFlag()
    assert flag.sleep(0.01) is False
    assert flag.requested is False


def test_request_wakes_sleep_early():
    flag = ShutdownFlag()
    threading.Timer(0.05, flag.request).start()
    started = time.monotonic()
    assert flag.sleep(5) is True
    assert time.monotonic() - started < 2


def test_installed_signal_sets_flag_without_raising():
    previous = signal.getsignal(signal.SIGTERM), signal.getsignal(signal.SIGINT)
    try:
        flag = ShutdownFlag().install()
        os.kill(os.getpid(), signal.SIGTERM)
        assert flag.sleep(1) is True
    finally:
        signal.signal(signal.SIGTERM, previous[0])
        signal.signal(signal.SIGINT, previous[1])
