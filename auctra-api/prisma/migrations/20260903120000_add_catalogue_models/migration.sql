-- CreateEnum
CREATE TYPE "property_status" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "source_listing_status" AS ENUM ('ACTIVE', 'STALE_CANDIDATE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "auction_status" AS ENUM ('DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "document_review_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "publication_status" AS ENUM ('DRAFT', 'PUBLISHED', 'UNPUBLISHED');

-- CreateTable
CREATE TABLE "properties" (
    "id" UUID NOT NULL,
    "public_id" UUID NOT NULL,
    "property_type_code" VARCHAR(50) NOT NULL,
    "address_line" TEXT NOT NULL,
    "locality" VARCHAR(120),
    "city" VARCHAR(120) NOT NULL,
    "district" VARCHAR(120),
    "state_code" VARCHAR(10) NOT NULL,
    "postal_code" VARCHAR(20),
    "country_code" VARCHAR(2) NOT NULL DEFAULT 'IN',
    "survey_number" VARCHAR(80),
    "unit_number" VARCHAR(80),
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(10,6),
    "title" TEXT,
    "description" TEXT,
    "status" "property_status" NOT NULL DEFAULT 'ACTIVE',
    "archived_at" TIMESTAMPTZ(3),
    "archived_by" UUID,
    "archive_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID NOT NULL,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "properties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_listings" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "source_record_id" VARCHAR(255),
    "fallback_identity_hash" CHAR(64),
    "source_url" TEXT NOT NULL,
    "identity_hash" CHAR(64),
    "content_hash" CHAR(64),
    "status" "source_listing_status" NOT NULL DEFAULT 'ACTIVE',
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "stale_since_run_id" UUID,
    "archived_at" TIMESTAMPTZ(3),
    "archived_by" UUID,
    "archive_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID NOT NULL,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "source_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auctions" (
    "id" UUID NOT NULL,
    "public_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "source_listing_id" UUID NOT NULL,
    "source_auction_id" VARCHAR(255),
    "reserve_price" DECIMAL(18,2) NOT NULL,
    "emd_amount" DECIMAL(18,2),
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "auction_starts_at" TIMESTAMPTZ(3),
    "auction_ends_at" TIMESTAMPTZ(3),
    "notice_date" DATE,
    "bank_name" VARCHAR(200),
    "bank_branch" VARCHAR(200),
    "status" "auction_status" NOT NULL DEFAULT 'DRAFT',
    "cancelled_at" TIMESTAMPTZ(3),
    "cancelled_by" UUID,
    "cancellation_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auctions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_documents" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "source_listing_id" UUID,
    "document_type" VARCHAR(80) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(120) NOT NULL,
    "byte_size" BIGINT NOT NULL,
    "checksum_sha256" CHAR(64) NOT NULL,
    "storage_bucket" VARCHAR(120) NOT NULL,
    "storage_key" TEXT NOT NULL,
    "review_status" "document_review_status" NOT NULL DEFAULT 'PENDING',
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "rejected_at" TIMESTAMPTZ(3),
    "rejected_by" UUID,
    "rejection_reason" TEXT,
    "created_by" UUID NOT NULL,
    "updated_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "property_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "publications" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "status" "publication_status" NOT NULL DEFAULT 'DRAFT',
    "published_at" TIMESTAMPTZ(3),
    "published_by" UUID,
    "unpublished_at" TIMESTAMPTZ(3),
    "unpublished_by" UUID,
    "reason" TEXT,
    "public_snapshot_version" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "publications_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "ingestion_candidates" ADD COLUMN "linked_property_id" UUID,
ADD COLUMN "linked_source_listing_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "properties_public_id_key" ON "properties"("public_id");

-- CreateIndex
CREATE INDEX "properties_city_property_type_code_idx" ON "properties"("city", "property_type_code");

-- CreateIndex
CREATE INDEX "properties_postal_code_idx" ON "properties"("postal_code");

-- CreateIndex
CREATE INDEX "properties_status_idx" ON "properties"("status");

-- CreateIndex
CREATE INDEX "source_listings_status_idx" ON "source_listings"("status");

-- CreateIndex
CREATE INDEX "source_listings_source_id_status_idx" ON "source_listings"("source_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "auctions_public_id_key" ON "auctions"("public_id");

-- CreateIndex
CREATE INDEX "auctions_status_idx" ON "auctions"("status");

-- CreateIndex
CREATE UNIQUE INDEX "property_documents_storage_bucket_storage_key_key" ON "property_documents"("storage_bucket", "storage_key");

-- CreateIndex
CREATE UNIQUE INDEX "publications_property_id_key" ON "publications"("property_id");

-- Partial unique indexes for source listing identity
CREATE UNIQUE INDEX "source_listings_source_id_source_record_id_key"
ON "source_listings"("source_id", "source_record_id")
WHERE "source_record_id" IS NOT NULL;

CREATE UNIQUE INDEX "source_listings_source_id_fallback_identity_hash_key"
ON "source_listings"("source_id", "fallback_identity_hash")
WHERE "source_record_id" IS NULL AND "fallback_identity_hash" IS NOT NULL;

-- Partial unique index for auction source identity
CREATE UNIQUE INDEX "auctions_source_listing_id_source_auction_id_key"
ON "auctions"("source_listing_id", "source_auction_id")
WHERE "source_auction_id" IS NOT NULL;

-- CHECK constraints
ALTER TABLE "properties"
ADD CONSTRAINT "properties_latitude_range_chk"
CHECK ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90)),
ADD CONSTRAINT "properties_longitude_range_chk"
CHECK ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180));

ALTER TABLE "source_listings"
ADD CONSTRAINT "source_listings_identity_chk"
CHECK ("source_record_id" IS NOT NULL OR "fallback_identity_hash" IS NOT NULL);

ALTER TABLE "auctions"
ADD CONSTRAINT "auctions_reserve_price_non_negative_chk"
CHECK ("reserve_price" >= 0),
ADD CONSTRAINT "auctions_emd_amount_non_negative_chk"
CHECK ("emd_amount" IS NULL OR "emd_amount" >= 0),
ADD CONSTRAINT "auctions_end_after_start_chk"
CHECK ("auction_ends_at" IS NULL OR "auction_starts_at" IS NULL OR "auction_ends_at" >= "auction_starts_at");

-- AddForeignKey
ALTER TABLE "properties" ADD CONSTRAINT "properties_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "properties" ADD CONSTRAINT "properties_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "properties" ADD CONSTRAINT "properties_archived_by_fkey" FOREIGN KEY ("archived_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_listings" ADD CONSTRAINT "source_listings_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_listings" ADD CONSTRAINT "source_listings_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_listings" ADD CONSTRAINT "source_listings_stale_since_run_id_fkey" FOREIGN KEY ("stale_since_run_id") REFERENCES "crawl_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_listings" ADD CONSTRAINT "source_listings_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_listings" ADD CONSTRAINT "source_listings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_listings" ADD CONSTRAINT "source_listings_archived_by_fkey" FOREIGN KEY ("archived_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_source_listing_id_fkey" FOREIGN KEY ("source_listing_id") REFERENCES "source_listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_documents" ADD CONSTRAINT "property_documents_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_documents" ADD CONSTRAINT "property_documents_source_listing_id_fkey" FOREIGN KEY ("source_listing_id") REFERENCES "source_listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_documents" ADD CONSTRAINT "property_documents_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_documents" ADD CONSTRAINT "property_documents_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_documents" ADD CONSTRAINT "property_documents_rejected_by_fkey" FOREIGN KEY ("rejected_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_unpublished_by_fkey" FOREIGN KEY ("unpublished_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_candidates" ADD CONSTRAINT "ingestion_candidates_linked_property_id_fkey" FOREIGN KEY ("linked_property_id") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_candidates" ADD CONSTRAINT "ingestion_candidates_linked_source_listing_id_fkey" FOREIGN KEY ("linked_source_listing_id") REFERENCES "source_listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
