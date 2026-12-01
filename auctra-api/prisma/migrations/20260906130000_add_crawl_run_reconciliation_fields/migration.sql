ALTER TABLE "crawl_runs"
  ADD COLUMN "scraper_version" VARCHAR(120),
  ADD COLUMN "discovered_count" INTEGER,
  ADD COLUMN "locally_rejected_count" INTEGER;
