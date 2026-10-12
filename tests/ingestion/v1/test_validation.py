from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

import pytest

from config.settings import Settings
from ingestion.v1.validation import (
    ContractValidator,
    REQUIRED_SCHEMAS,
    schema_checksum,
    schema_revision,
)
from scrapers.sinks.factory import api_client_config
from scrapers.sinks.local_json import LocalJsonBatchSink
from scrapers.sources.baank_net.config import BaankNetConfig
from scrapers.sources.baank_net.run.preflight import PreflightError, validate_run_preflight
from services.auctra_api.ingestion import IngestionService
from services.auctra_api.transport import ApiTransport


def contract(tmp_path, monkeypatch, *, name="contract", overrides=None):
    root = tmp_path / name
    (root / "schemas").mkdir(parents=True)
    for filename in REQUIRED_SCHEMAS:
        schema = (overrides or {}).get(filename, {"type": "object"})
        (root / "schemas" / filename).write_text(json.dumps(schema))
    (root / "manifest.json").write_text(json.dumps({"contractVersion": "1.0", "checksum": "fixtures"}))
    hashes = {p.name: schema_checksum(p.read_bytes()) for p in sorted((root / "schemas").glob("*.json"))}
    pin = tmp_path / f"{name}.pin.json"
    pin.write_text(json.dumps({"contractVersion": "1.0", "manifestChecksum": "fixtures",
                              "schemaRevision": schema_revision(hashes), "schemaChecksums": hashes}))
    monkeypatch.setattr("ingestion.v1.validation.manifest_pin_path", lambda: pin)
    return root


def settings(root, **kwargs):
    return Settings(_env_file=None, auctra_api_contracts=str(root), **kwargs)


def test_preflight_rejects_missing_schema(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch)
    (root / "schemas" / "batch.request.json").unlink()
    with pytest.raises(PreflightError, match="batch.request.json"):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


@pytest.mark.parametrize("schema", [[1, 2], {"type": "invented"}, {"required": "wrong"}])
def test_preflight_rejects_invalid_schema_definitions(tmp_path, monkeypatch, schema):
    root = contract(tmp_path, monkeypatch, overrides={"batch.request.json": schema})
    with pytest.raises(PreflightError):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


@pytest.mark.parametrize("ref", ["missing.json", "record.json#/missing", "https://example.test/schema.json"])
def test_preflight_rejects_unresolved_references_without_network(tmp_path, monkeypatch, ref):
    root = contract(tmp_path, monkeypatch, overrides={"batch.request.json": {"$ref": ref}})
    with pytest.raises(PreflightError):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


def test_local_skip_is_explicit_and_shared_with_sink(tmp_path, monkeypatch):
    app = settings(tmp_path / "absent", ingestion_skip_schema_validation=True)
    validate_run_preflight(app, BaankNetConfig(max_pages=None))
    validator = app.contract_validator()
    sink = LocalJsonBatchSink(tmp_path / "out", client_run_id="run", validator=validator)
    assert sink._validator is validator
    validator.validate({}, "missing.json", label="local")


def test_http_skip_is_rejected_even_with_caller_settings(tmp_path):
    app = settings(tmp_path, ingestion_sink="http", ingestion_skip_schema_validation=True,
                   auctra_api_base_url="https://api.test", baank_net_scraper_credential="token")
    with pytest.raises(PreflightError, match="only for the local"):
        validate_run_preflight(app, BaankNetConfig(max_pages=None))


def test_http_service_cannot_use_disabled_validator(tmp_path):
    with pytest.raises(ValueError, match="require schema validation"):
        IngestionService(MagicMock(), validator=ContractValidator(tmp_path, enabled=False))


def test_direct_service_construction_preserves_transport_validator(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch)
    app = settings(root, ingestion_sink="http", auctra_api_base_url="https://api.test")
    cfg = api_client_config(app, scraper_name="baank_net", scraper_credential="ak_test.secret")
    service = IngestionService(ApiTransport(cfg))
    assert service._validator is app.contract_validator()


def test_preflight_and_runtime_use_same_resolved_contract(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch, overrides={"batch.request.json": {"required": ["real"]}})
    app = settings(root, ingestion_sink="http", auctra_api_base_url="https://api.test",
                   baank_net_scraper_credential="token")
    validate_run_preflight(app, BaankNetConfig(max_pages=None))
    cfg = api_client_config(app, scraper_name="baank_net", scraper_credential="ak_test.secret")
    service = IngestionService.from_config(cfg)
    assert service._validator is app.contract_validator()
    monkeypatch.setenv("AUCTRA_API_CONTRACTS", str(tmp_path / "wrong"))
    with patch("config.settings.Settings", side_effect=AssertionError("fresh settings")):
        with pytest.raises(ValueError, match="real"):
            service.submit_batch("run", {}, idempotency_key="batch")


def test_switching_contract_roots_does_not_reuse_filename_cache(tmp_path, monkeypatch):
    first = contract(tmp_path, monkeypatch, name="first", overrides={"batch.request.json": {"required": ["a"]}})
    validator_a = ContractValidator(first)
    validator_a.validate({"a": 1}, "batch.request.json", label="a")
    second = contract(tmp_path, monkeypatch, name="second", overrides={"batch.request.json": {"required": ["b"]}})
    validator_b = ContractValidator(second)
    with pytest.raises(ValueError, match="b"):
        validator_b.validate({"a": 1}, "batch.request.json", label="b")
    validator_a.validate({"a": 1}, "batch.request.json", label="a")


def test_schema_drift_is_not_accepted_under_pinned_revision(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch)
    (root / "schemas" / "batch.request.json").write_text('{"type": "string"}')
    with pytest.raises(PreflightError, match="pinned revision"):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


def test_preflight_resolves_local_references_and_runtime_uses_them(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch, overrides={
        "batch.request.json": {"$ref": "record.json#/$defs/item"},
        "record.json": {"$defs": {"item": {"type": "object", "required": ["id"]}}},
    })
    app = settings(root)
    validate_run_preflight(app, BaankNetConfig(max_pages=None))
    with pytest.raises(ValueError, match="id"):
        app.contract_validator().validate({}, "batch.request.json", label="batch")


def test_preflight_checks_transitive_references(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch, overrides={
        "batch.request.json": {"$ref": "record.json"},
        "record.json": {"$ref": "missing.json"},
    })
    with pytest.raises(PreflightError):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


def test_settings_copy_cannot_reuse_local_skip_for_http(tmp_path):
    local = settings(tmp_path, ingestion_skip_schema_validation=True)
    assert not local.contract_validator().enabled
    production = local.model_copy(update={"ingestion_sink": "http"})
    with pytest.raises(ValueError, match="only for the local"):
        production.contract_validator()


def test_malformed_schema_json_is_preflight_error(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch)
    (root / "schemas" / "batch.request.json").write_text("{")
    with pytest.raises(PreflightError):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


def test_unsupported_schema_dialect_is_preflight_error(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch, overrides={
        "batch.request.json": {"$schema": "https://example.test/unknown-dialect"},
    })
    with pytest.raises(PreflightError, match="Unsupported schema dialect"):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


def test_reference_like_instance_values_are_not_schema_references(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch, overrides={
        "batch.request.json": {
            "type": "object", "properties": {"$ref": {"type": "string"}},
            "examples": [{"$ref": "https://example.test/instance"}],
        },
    })
    validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))


def test_changed_checkout_cannot_reuse_cached_schema_under_same_pin(tmp_path, monkeypatch):
    root = contract(tmp_path, monkeypatch)
    validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))
    (root / "schemas" / "batch.request.json").write_text('{"type":"string","maxLength":10}')
    with pytest.raises(PreflightError, match="pinned revision"):
        validate_run_preflight(settings(root), BaankNetConfig(max_pages=None))
