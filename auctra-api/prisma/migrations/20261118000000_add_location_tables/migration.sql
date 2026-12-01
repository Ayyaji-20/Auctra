-- CreateEnum
CREATE TYPE "location_type" AS ENUM ('STATE', 'CITY');

-- CreateTable
CREATE TABLE "locations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(100) NOT NULL,
    "slug" VARCHAR(100) NOT NULL,
    "type" "location_type" NOT NULL,
    "parent_id" UUID,
    "state_code" VARCHAR(2),
    "aliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_popular" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "locations_pkey" PRIMARY KEY ("id")
);

-- AlterTable: add location_id to properties
ALTER TABLE "properties" ADD COLUMN "location_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "locations_slug_key" ON "locations"("slug");

CREATE INDEX "locations_type_is_active_idx" ON "locations"("type", "is_active");

CREATE INDEX "locations_parent_id_idx" ON "locations"("parent_id");

CREATE INDEX "properties_location_id_idx" ON "properties"("location_id");

-- AddForeignKey
ALTER TABLE "locations" ADD CONSTRAINT "locations_parent_id_fkey"
    FOREIGN KEY ("parent_id") REFERENCES "locations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "properties" ADD CONSTRAINT "properties_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
