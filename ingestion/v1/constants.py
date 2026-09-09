from __future__ import annotations

CONTRACT_VERSION = "1.0"

V1_LIMITS = {
    "maxBatchRecords": 100,
    "maxBodyBytes": 1_048_576,
}

INGESTION_ASSET_LIMITS = {
    "documentMaxBytes": 26_214_400,
    "photoMaxBytes": 10_485_760,
    "sourceSnapshotMaxBytes": 2_097_152,
}

PINNED_MANIFEST_CHECKSUM = (
    "5a0bd90dd657616dd3bb4613553346e1664804e9887d228774f5f678e32a4819"
)

# API v1 wire enums are coarse; LAND_PLOT has no dedicated value → OTHER.
INTERNAL_TO_WIRE_PROPERTY_TYPE = {
    "RESIDENTIAL_APARTMENT": "RESIDENTIAL",
    "RESIDENTIAL_HOUSE": "RESIDENTIAL",
    "LAND_PLOT": "OTHER",
    "COMMERCIAL": "COMMERCIAL",
    "INDUSTRIAL": "INDUSTRIAL",
    "AGRICULTURAL": "AGRICULTURAL",
    "OTHER": "OTHER",
}

INTERNAL_TO_WIRE_AREA_UNIT = {
    "SQFT": "SQ_FT",
    "SQM": "SQ_M",
    "ACRE": "ACRE",
    "HECTARE": "HECTARE",
}

HASH_VERSION = "1"
FINGERPRINT_VERSION = "1"
