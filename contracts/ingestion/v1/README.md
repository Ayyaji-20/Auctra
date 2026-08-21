# Ingestion contract v1 pin (scraper #12)

Pins the API package fingerprint only. Schemas/fixtures live in `auctra-api/contracts/ingestion/v1/`.

| File | Purpose |
|---|---|
| `manifest.pin.json` | `contractVersion` + `manifestChecksum` from API `manifest.json` |

When API updates the contract, copy the new checksum here and into `ingestion/v1/constants.py` (`PINNED_MANIFEST_CHECKSUM`), then run `pytest tests/ingestion/v1 -q`.
