from __future__ import annotations

import signal

from utils.interrupt_signals import install_interrupt_handlers


def test_install_interrupt_handlers_registers_core_signals(monkeypatch):
    registered: list[int] = []

    def fake_signal(sig: int, _handler: object) -> None:
        registered.append(sig)

    monkeypatch.setattr(signal, "signal", fake_signal)
    install_interrupt_handlers(lambda _signum, _frame: None)
    assert signal.SIGINT in registered
    assert signal.SIGTERM in registered
    sigbreak = getattr(signal, "SIGBREAK", None)
    if sigbreak is not None:
        assert sigbreak in registered
