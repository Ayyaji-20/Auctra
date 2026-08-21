from __future__ import annotations

CONTRACT_VERSION = "1.0"

V1_LIMITS = {
    "maxBatchRecords": 100,
    "maxBodyBytes": 1_048_576,
}

PINNED_MANIFEST_CHECKSUM = (
    "e7978cc88630c9632b2046ee8ae2ba84f8bad3a782255d47ec1abafa99fb0539"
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
