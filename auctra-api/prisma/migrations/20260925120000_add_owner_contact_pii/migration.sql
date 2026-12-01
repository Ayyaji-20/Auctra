-- Ops-only PII from BaankNet (not exposed on public APIs).
ALTER TABLE "properties"
  ADD COLUMN IF NOT EXISTS "owner_name" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "borrower_name" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "borrower_address" TEXT,
  ADD COLUMN IF NOT EXISTS "guarantor_name" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "guarantor_address" TEXT;

ALTER TABLE "auctions"
  ADD COLUMN IF NOT EXISTS "contact_name" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "contact_phone" VARCHAR(50);
