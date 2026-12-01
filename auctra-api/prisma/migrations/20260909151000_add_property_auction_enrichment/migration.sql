ALTER TABLE "properties"
ADD COLUMN "sub_type" VARCHAR(80),
ADD COLUMN "ownership_type" VARCHAR(80),
ADD COLUMN "title_deed_type" VARCHAR(120),
ADD COLUMN "built_up_area_value" DECIMAL(18, 2),
ADD COLUMN "built_up_area_unit" "property_area_unit",
ADD COLUMN "carpet_area_value" DECIMAL(18, 2),
ADD COLUMN "carpet_area_unit" "property_area_unit",
ADD COLUMN "nearest_landmark" VARCHAR(200),
ADD COLUMN "is_corner" BOOLEAN,
ADD COLUMN "facing" VARCHAR(40),
ADD COLUMN "furnishing" VARCHAR(80),
ADD COLUMN "floor" VARCHAR(20),
ADD COLUMN "total_floors" VARCHAR(20),
ADD COLUMN "units_on_floor" INTEGER,
ADD COLUMN "rooms" INTEGER,
ADD COLUMN "bathrooms" INTEGER,
ADD COLUMN "car_parking" INTEGER,
ADD COLUMN "amenities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "project_name" VARCHAR(200),
ADD COLUMN "developer_name" VARCHAR(200),
ADD COLUMN "age_of_construction" VARCHAR(40),
ADD COLUMN "water_availability" VARCHAR(80),
ADD COLUMN "electricity_status" VARCHAR(80),
ADD COLUMN "highlights" VARCHAR(2000),
ADD COLUMN "symbolic_possession_on" DATE,
ADD COLUMN "physical_possession_on" DATE;

ALTER TABLE "properties"
ADD CONSTRAINT "properties_units_on_floor_non_negative_chk"
CHECK ("units_on_floor" IS NULL OR "units_on_floor" >= 0),
ADD CONSTRAINT "properties_rooms_non_negative_chk"
CHECK ("rooms" IS NULL OR "rooms" >= 0),
ADD CONSTRAINT "properties_bathrooms_non_negative_chk"
CHECK ("bathrooms" IS NULL OR "bathrooms" >= 0),
ADD CONSTRAINT "properties_car_parking_non_negative_chk"
CHECK ("car_parking" IS NULL OR "car_parking" >= 0);

ALTER TABLE "auctions"
ADD COLUMN "emd_starts_at" TIMESTAMPTZ(3),
ADD COLUMN "inspection_ends_at" TIMESTAMPTZ(3),
ADD COLUMN "bank_address" VARCHAR(500),
ADD COLUMN "branch_ifsc" VARCHAR(15),
ADD COLUMN "legal_action" VARCHAR(120);

ALTER TABLE "property_documents"
ADD COLUMN "is_primary" BOOLEAN;
