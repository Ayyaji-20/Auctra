ALTER TABLE "scrapers"
  ADD COLUMN "next_run_at" TIMESTAMPTZ(3),
  ADD COLUMN "schedule_interval_seconds" INTEGER NOT NULL DEFAULT 86400;

ALTER TABLE "scrapers"
  ADD CONSTRAINT "scrapers_schedule_interval_seconds_check"
  CHECK ("schedule_interval_seconds" > 0);
