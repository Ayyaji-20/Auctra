from __future__ import annotations

import hashlib
import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import unquote, urldefrag, urlparse

import jsonschema
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from ingestion.v1.paths import api_contracts_root, manifest_pin_path
from utils.json_types import JsonObject

if TYPE_CHECKING:
    from config.settings import Settings

logger = logging.getLogger(__name__)
REQUIRED_SCHEMAS = (
    "record.json", "run-start.request.json", "batch.request.json",
    "complete.request.json", "fail.request.json", "run-start.response.json",
    "batch.response.json", "asset-upload-url.request.json",
    "asset-upload-url.response.json", "asset-complete.request.json",
    "asset-complete.response.json", "asset-lookup.request.json",
    "asset-lookup.response.json",
)


class ContractConfigurationError(ValueError):
    """The resolved contract cannot safely validate requests or responses."""


def schema_checksum(raw: bytes) -> str:
    # Ignore checkout whitespace/line endings; pin the actual schema definition.
    canonical = json.dumps(json.loads(raw), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def schema_revision(checksums: dict[str, str]) -> str:
    parts = "\n".join(f"{name}:{checksums[name]}" for name in sorted(checksums))
    return hashlib.sha256(parts.encode("utf-8")).hexdigest()


@lru_cache(maxsize=256)
def _load_schema(
    root: Path, revision: str, file_name: str, checksum: str,
    modified_ns: int, byte_size: int,
) -> dict | bool:
    # Identity includes the resolved root and schema revision, never just a name.
    path = (root / "schemas" / file_name).resolve()
    if not path.is_relative_to((root / "schemas").resolve()):
        raise ContractConfigurationError(f"Schema escapes contract root: {file_name}")
    raw = path.read_bytes()
    if checksum and schema_checksum(raw) != checksum:
        raise ContractConfigurationError(f"Schema does not match pinned revision: {path}")
    schema = json.loads(raw)
    if not isinstance(schema, (dict, bool)):
        raise ContractConfigurationError(f"Schema must be an object or boolean: {path}")
    if isinstance(schema, dict) and "$schema" in schema:
        validator_type = jsonschema.validators.validator_for(schema, default=None)
        if validator_type is None:
            raise ContractConfigurationError(f"Unsupported schema dialect: {schema['$schema']}")
    else:
        validator_type = jsonschema.Draft202012Validator
    validator_type.check_schema(schema)
    return schema


class ContractValidator:
    """An immutable contract configuration shared by preflight and runtime."""

    def __init__(self, root: Path, *, enabled: bool = True) -> None:
        self.root = root.resolve()
        self.enabled = enabled
        pin = json.loads(manifest_pin_path().read_text(encoding="utf-8"))
        if (not isinstance(pin, dict)
                or not all(isinstance(pin.get(key), str) and pin[key]
                           for key in ("contractVersion", "manifestChecksum", "schemaRevision"))
                or not isinstance(pin.get("schemaChecksums"), dict)
                or not all(isinstance(name, str) and isinstance(digest, str) and digest
                           for name, digest in pin["schemaChecksums"].items())):
            raise ContractConfigurationError("Invalid contract pin structure")
        self.revision = pin["schemaRevision"]
        self.contract_version = pin["contractVersion"]
        if self.revision != schema_revision(pin["schemaChecksums"]):
            raise ContractConfigurationError("Schema revision does not match pinned checksums")
        self._pin = pin
        self._validators: dict[str, object] = {}

    def _schema(self, name: str):
        checksums = self._pin["schemaChecksums"]
        if name not in checksums:
            raise ContractConfigurationError(f"Schema is not pinned: {name}")
        stat = (self.root / "schemas" / name).stat()
        # A checkout changing under the same configured pin must not reuse stale data.
        return _load_schema(self.root, self.revision, name, checksums[name], stat.st_mtime_ns, stat.st_size)

    def _retrieve(self, uri: str) -> Resource:
        parsed = urlparse(urldefrag(uri)[0])
        if parsed.scheme != "file" or parsed.netloc:
            raise ContractConfigurationError(f"Only local contract references are allowed: {uri}")
        path = Path(unquote(parsed.path))
        if len(parsed.path) > 2 and parsed.path[0] == "/" and parsed.path[2] == ":":
            path = Path(unquote(parsed.path[1:]))
        path = path.resolve()
        if not path.is_relative_to((self.root / "schemas").resolve()):
            raise ContractConfigurationError(f"Reference escapes contract root: {uri}")
        name = path.relative_to(self.root / "schemas").as_posix()
        return Resource.from_contents(self._schema(name), default_specification=DRAFT202012)

    def _validator(self, name: str):
        if name in self._validators:
            return self._validators[name]
        schema = self._schema(name)
        uri = (self.root / "schemas" / name).as_uri()
        resource = Resource.from_contents(schema, default_specification=DRAFT202012)
        registry = Registry(retrieve=self._retrieve).with_resource(uri, resource)  # type: ignore
        resolver = registry.resolver(uri)
        visited = set()

        def resolve_references(resource, current):
            node = resource.contents
            current = current.in_subresource(resource)
            if isinstance(node, dict):
                for key in ("$ref", "$dynamicRef"):
                    if key in node:
                        # Lookup checks both the target file and JSON pointer/anchor.
                        reference = (str(current), node[key])
                        if reference not in visited:
                            visited.add(reference)
                            resolved = current.lookup(node[key])
                            target = Resource.from_contents(resolved.contents, default_specification=DRAFT202012)
                            resolve_references(target, resolved.resolver)
            # Walk schema locations, excluding instance examples/defaults and property names.
            for child in resource.subresources():
                resolve_references(child, current)

        resolve_references(resource, resolver)
        validator_type = jsonschema.validators.validator_for(schema, default=jsonschema.Draft202012Validator)
        validator = validator_type(schema, registry=registry, _resolver=resolver)  # type: ignore
        self._validators[name] = validator
        return validator

    def verify(self) -> None:
        if not self.enabled:
            logger.warning("Schema validation explicitly disabled for local output")
            return
        manifest = json.loads((self.root / "manifest.json").read_text(encoding="utf-8"))
        if not isinstance(manifest, dict):
            raise ContractConfigurationError("Contract manifest must be an object")
        if (manifest.get("contractVersion") != self._pin["contractVersion"]
                or manifest.get("checksum") != self._pin["manifestChecksum"]):
            raise ContractConfigurationError("Contract manifest does not match the pin")
        for name in sorted(set(REQUIRED_SCHEMAS) | self._pin["schemaChecksums"].keys()):
            self._validator(name)

    def validate(self, payload: JsonObject, file_name: str, *, label: str) -> None:
        if not self.enabled:
            return
        validator = self._validator(file_name)
        errors = sorted(validator.iter_errors(payload), key=lambda err: err.json_path)
        if errors:
            messages = "\n".join(f"{err.json_path}: {err.message}" for err in errors)
            raise ValueError(f"{label} failed schema validation:\n{messages}")


def is_schema_validation_skipped(settings: Settings | None = None) -> bool:
    if settings is None:
        return False
    if settings.ingestion_skip_schema_validation and settings.ingestion_sink != "local":
        raise ContractConfigurationError("Schema validation skip is allowed only for the local sink")
    return settings.ingestion_skip_schema_validation


def validator_from_settings(settings: Settings) -> ContractValidator:
    return settings.contract_validator()


def verify_schemas_exist(settings: Settings | None = None) -> None:
    validator = validator_from_settings(settings) if settings is not None else ContractValidator(api_contracts_root())
    validator.verify()


def _validate(payload: JsonObject, file_name: str, *, label: str,
              validator: ContractValidator | None = None) -> None:
    (validator or ContractValidator(api_contracts_root())).validate(payload, file_name, label=label)


def validate_run_start_request(payload: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(payload, "run-start.request.json", validator=validator, label="run-start.request")


def validate_batch_request(batch: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(batch, "batch.request.json", validator=validator, label="batch.request")


def validate_complete_request(payload: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(payload, "complete.request.json", validator=validator, label="complete.request")


def validate_fail_request(payload: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(payload, "fail.request.json", validator=validator, label="fail.request")


def validate_run_start_response(data: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(data, "run-start.response.json", validator=validator, label="run-start.response")


def validate_batch_response(data: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(data, "batch.response.json", validator=validator, label="batch.response")


def validate_asset_upload_url_request(payload: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(payload, "asset-upload-url.request.json", validator=validator, label="asset-upload-url.request")


def validate_asset_upload_url_response(data: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(
        data,
        "asset-upload-url.response.json",
        validator=validator, label="asset-upload-url.response",
    )


def validate_asset_complete_request(payload: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(payload, "asset-complete.request.json", validator=validator, label="asset-complete.request")


def validate_asset_complete_response(data: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(data, "asset-complete.response.json", validator=validator, label="asset-complete.response")


def validate_asset_lookup_request(payload: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(payload, "asset-lookup.request.json", validator=validator, label="asset-lookup.request")


def validate_asset_lookup_response(data: JsonObject, *, validator: ContractValidator | None = None) -> None:
    _validate(data, "asset-lookup.response.json", validator=validator, label="asset-lookup.response")
