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
    "lookupMaxFiles": 100,
}

PINNED_MANIFEST_CHECKSUM = (
    "77834cf826089527bd5aee879e650339ca8e160eafe3500a0431cb2ec9fa9d08"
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
    "SQYARD": "SQ_YARD",
    "ACRE": "ACRE",
    "HECTARE": "HECTARE",
    "CENT": "CENT",
    "DECIMAL": "DECIMAL",
    "GUNTHA": "GUNTHA",
    "KANAL": "KANAL",
    "MARLA": "MARLA",
    "BIGHA": "BIGHA",
}

HASH_VERSION = "1"
FINGERPRINT_VERSION = "1"
