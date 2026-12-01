from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime

__all__ = [
    "DeadLetter",
    "Done",
    "Hold",
    "Message",
    "Outcome",
    "Retry",
    "SettleOutcome",
]


@dataclass(frozen=True)
class Done:
    """Processed: delete the message."""


@dataclass(frozen=True)
class Retry:
    """Make the message visible again after delay_seconds; optionally pause receiving."""

    delay_seconds: int
    pause_seconds: int = 0


@dataclass(frozen=True)
class DeadLetter:
    """Send to the dead-letter queue, then delete."""

    reason: str
    error_code: str
    detail: str = ""


@dataclass(frozen=True)
class Hold:
    """Keep the message in flight (heartbeated) until message.settle(...) is called."""


SettleOutcome = Done | Retry | DeadLetter
Outcome = Done | Retry | DeadLetter | Hold

#Whenever a worker asks the queue for work, it receives a Message object.
@dataclass(frozen=True)
class Message:
    message_id: str
    body: str
    receive_count: int  #Tracks how many times workers have attempted this message. If a message keeps crashing workers, SQS uses this count to detect poison pills.
    sent_at: datetime | None
    is_last_attempt: bool
    receipt_handle: str = field(repr=False)
    _settle: Callable[[Message, SettleOutcome], None] = field(repr=False, compare=False)

    def settle(self, outcome: SettleOutcome) -> None:
        # Resolves a Hold message when long-running background tasks finish.
        self._settle(self, outcome)
