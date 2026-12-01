# Validate run configuration before any BaankNet or ingestion HTTP work.

from __future__ import annotations

import jsonschema
from referencing.exceptions import Unresolvable

from config.settings import Settings
from ingestion.v1.validation import verify_schemas_exist
from scrapers.sources.baank_net.config import BaankNetConfig


class PreflightError(Exception):
    """Run configuration is invalid; no network crawling should begin."""


# Verify required API base URL and scraper credentials when using HTTP ingestion sink.
def validate_http_sink_settings(settings: Settings) -> None:
    if settings.ingestion_sink != "http":
        return
    if not settings.auctra_api_base_url:
        raise PreflightError("HTTP sink requires AUCTRA_API_BASE_URL")
    if not settings.get_scraper_credential("baank_net"):
        raise PreflightError("HTTP sink requires BAANK_NET_SCRAPER_CREDENTIAL")


# Ensure production TARGETED runs do not accidentally restrict or cap page boundaries.
def validate_run_mode_vs_scope(
    settings: Settings,
    source_config: BaankNetConfig,
) -> None:
    if settings.ingestion_run_mode != "TARGETED":
        return
    if source_config.is_page_bounded():
        raise PreflightError(
            "TARGETED runs must not set start_page > 1, end_page or max_pages; "
            "use INGESTION_RUN_MODE=DEVELOPMENT for capped runs"
        )


# Run all preflight checks to fail fast before any external network activity begins.
def validate_run_preflight(
    settings: Settings,
    source_config: BaankNetConfig,
) -> None:
    validate_http_sink_settings(settings)
    validate_run_mode_vs_scope(settings, source_config)
    try:
        verify_schemas_exist(settings)
    except (OSError, ValueError, jsonschema.exceptions.SchemaError, Unresolvable) as exc:
        raise PreflightError(f"Invalid ingestion contract configuration: {exc}") from exc
