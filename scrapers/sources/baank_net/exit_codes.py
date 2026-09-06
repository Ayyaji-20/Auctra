"""Documented process exit codes for the BAANKNET run-to-completion command."""

from __future__ import annotations

# Success — crawl finished and finalized (including intentional DEVELOPMENT caps).
SUCCESS = 0

# Runtime failure — scrape, transport, parse, or batch handoff error.
RUNTIME_FAILURE = 1

# Configuration failure — invalid settings or scope before any source HTTP work.
CONFIG_FAILURE = 2

# Partial completion — paused by runtime policy mid-crawl; checkpoint kept for resume.
PARTIAL = 3

# Skipped — scraper disabled or not yet due; no source crawl started.
SKIPPED = 4

# Interrupted — termination signal received; last durable checkpoint preserved.
INTERRUPTED = 130

DESCRIPTIONS: dict[int, str] = {
    SUCCESS: "Crawl finished and finalized",
    RUNTIME_FAILURE: "Scrape or batch handoff failed",
    CONFIG_FAILURE: "Invalid configuration before crawl",
    PARTIAL: "Crawl paused by policy with checkpoint preserved",
    SKIPPED: "Scraper disabled or not scheduled to run yet",
    INTERRUPTED: "Run interrupted; checkpoint preserved",
}
