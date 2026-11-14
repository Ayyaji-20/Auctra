from __future__ import annotations

CONTRACT_VERSION = "1.0"

#Max Batch size
V1_LIMITS = {
    "maxBatchRecords": 100,
    "maxBodyBytes": 1_048_576, #1Mb
}

#Document Size max limits
INGESTION_ASSET_LIMITS = {
    "documentMaxBytes": 26_214_400,  #25Mb
    "photoMaxBytes": 10_485_760,     #10Mb
    "sourceSnapshotMaxBytes": 2_097_152, #2Mb
    "lookupMaxFiles": 100,
}

#Pinned Contract Checksum
PINNED_MANIFEST_CHECKSUM = (
    "dafc6986026437f6e26ea380d90d181b4da417471f2bec36bc82fd7b347f913c"
)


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
