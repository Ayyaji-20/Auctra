from __future__ import annotations

import json
from dataclasses import asdict
from hashlib import sha256
from pathlib import Path

from ingestion.v1.batching import BatchMeta
from services.auctra_api.models import BatchAcceptResult
from utils.atomic_json import atomic_write_json, durable_unlink
from utils.identifiers import validate_run_id
from utils.json_types import JsonObject


class SubmissionJournal:
    def __init__(self, recovery_dir: Path) -> None:
        self._root = recovery_dir

    def path_for(self, meta: BatchMeta) -> Path:
        validate_run_id(meta.client_run_id)
        key = sha256(meta.client_run_id.encode("utf-8")).hexdigest()
        path = self._root / key / f"batch-{meta.sequence:08d}.json"
        if not path.resolve().is_relative_to(self._root.resolve()):
            raise ValueError("Submission journal escapes recovery root")
        return path

    def prepare(self, batch: JsonObject, meta: BatchMeta) -> None:
        path = self.path_for(meta)
        payload = {"recovery_format_version": 1, "client_run_id": meta.client_run_id,
                   "stage": "prepared", "batch": batch, "meta": asdict(meta)}
        if path.exists():
            saved = json.loads(path.read_text(encoding="utf-8"))
            if (not isinstance(saved, dict) or saved.get("batch") != batch
                    or saved.get("meta") != asdict(meta)):
                raise ValueError("Prepared submission differs from durable journal")
            return
        atomic_write_json(path, payload)

    def accepted(self, batch: JsonObject, meta: BatchMeta, result: BatchAcceptResult) -> None:
        atomic_write_json(self.path_for(meta), {
            "recovery_format_version": 1, "client_run_id": meta.client_run_id,
            "stage": "accepted", "batch": batch, "meta": asdict(meta),
            "accept_result": asdict(result)})

    def settled(self, meta: BatchMeta) -> None:
        durable_unlink(self.path_for(meta))
