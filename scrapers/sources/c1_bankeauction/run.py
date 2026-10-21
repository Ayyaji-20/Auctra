"""One-shot local run: discover, process, and write validated JSON batches.

    python run.py c1_bankeauction run --limit 10

Output (INGESTION_SINK=local, the default) goes to output/c1_bankeauction/batches/<clientRunId>/:
batch files, run-summary.json, and skipped.json (each skipped auction with its reason).
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from config.settings import Settings
from ingestion.v1.batching import BatchBuffer, BatchMeta, BatchRunSummary
from ingestion.v1.serializer import serialize_record
from scrapers.base.exceptions import ScrapeError
from scrapers.sinks.base import BatchSink
from scrapers.sinks.factory import RunStartSpec, create_batch_sink
from scrapers.sources.c1_bankeauction.config import C1Config
from scrapers.sources.c1_bankeauction.constants import SOURCE_NAME
from scrapers.sources.c1_bankeauction.mapping import MappingIssue
from scrapers.sources.c1_bankeauction.scraper import C1Scraper
from utils.atomic_json import atomic_write_json
from utils.json_types import JsonObject
from utils.logger import get_logger

logger = get_logger(SOURCE_NAME)

# Exit codes, matching BAANKNET's run command.
SUCCESS = 0
RUNTIME_FAILURE = 1
CONFIG_FAILURE = 2
PARTIAL = 3

SinkFactory = Callable[[str, JsonObject], BatchSink]


@dataclass
class RunResult:
    exit_code: int
    client_run_id: str
    summary: BatchRunSummary | None = None
    skipped: list[JsonObject] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)


def _default_sink_factory(settings: Settings, config: C1Config) -> SinkFactory:
    def build(client_run_id: str, scope: JsonObject) -> BatchSink:
        return create_batch_sink(
            settings,
            client_run_id=client_run_id,
            scraper_name=SOURCE_NAME,
            run_start=RunStartSpec(
                mode=settings.ingestion_run_mode,
                scope=scope,
                started_at=datetime.now(timezone.utc),
                scraper_version=settings.scraper_version,
            ),
            scraper_credential=None,
            batch_output_dir=Path(config.output_dir) / "batches",
        )

    return build


def run_once(
    settings: Settings,
    config: C1Config,
    *,
    limit: int | None = None,
    scraper: C1Scraper | None = None,
    sink_factory: SinkFactory | None = None,
) -> RunResult:
    client_run_id = str(uuid.uuid4())
    if settings.ingestion_sink != "local":
        logger.error("The run command writes local batches only; set INGESTION_SINK=local")
        return RunResult(CONFIG_FAILURE, client_run_id)

    limit = limit or config.max_listings
    scope: JsonObject = {"source": SOURCE_NAME, "maxListings": limit}
    scraper = scraper or C1Scraper(settings, source_config=config)
    sink = (sink_factory or _default_sink_factory(settings, config))(client_run_id, scope)
    buffer = BatchBuffer(
        settings.resolve_batch_size(config.batch_size),
        client_run_id=client_run_id,
        source_name=SOURCE_NAME,
        scope=scope,
    )
    result = RunResult(SUCCESS, client_run_id)

    def deliver(batches: list[tuple[JsonObject, BatchMeta]]) -> None:
        for batch, meta in batches:
            sink.accept_batch(batch, meta=meta)
            buffer.commit_accepted(meta)  # counters advance only once the sink has accepted

    try:
        discovery = scraper.discover(limit=limit)
    except ScrapeError as exc:
        logger.error("Discovery failed: %s", exc)
        result.exit_code = RUNTIME_FAILURE
        result.summary = buffer.run_summary(run_state="failed", error=str(exc))
        sink.write_run_summary(result.summary)
        return result

    result.problems = list(discovery.problems)
    capped = bool(limit) and any("listing cap" in p for p in discovery.problems)

    for row in discovery.rows:
        try:
            mapped = scraper.process(row)
        except ScrapeError as exc:
            mapped = MappingIssue(row.event_id, f"detail fetch failed: {exc}")
        if isinstance(mapped, MappingIssue):
            logger.warning("Skipped event %s: %s", mapped.event_id, mapped.reason)
            result.skipped.append(
                {"eventId": mapped.event_id, "productId": row.product_id, "reason": mapped.reason}
            )
            continue
        wire = serialize_record(
            mapped,
            observed_at=datetime.now(timezone.utc),  # per record, not per run
            image_ids=mapped.image_document_ids(),
            lenient=True,
        )
        deliver(buffer.add(wire))
    deliver(buffer.flush())

    other_problems = [p for p in discovery.problems if "listing cap" not in p]
    if other_problems:
        run_state, result.exit_code = "partial", PARTIAL
    elif capped:
        run_state = "limited"
    else:
        run_state = "complete"
    result.summary = buffer.run_summary(
        locally_rejected_count=len(result.skipped),
        run_state=run_state,
        error="; ".join(other_problems) or None,
        is_complete=run_state == "complete",
        discovered_count=len(discovery.rows),
    )
    sink.write_run_summary(result.summary)

    run_dir = getattr(sink, "run_dir", None)
    if run_dir is not None:
        atomic_write_json(Path(run_dir) / "skipped.json", result.skipped)
    logger.info(
        "C1 run %s %s: %d discovered, %d submitted, %d skipped",
        client_run_id,
        run_state,
        len(discovery.rows),
        result.summary.submitted_record_count,
        len(result.skipped),
    )
    return result
