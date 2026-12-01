-- An approved update to a live property waits here until a publisher publishes it.
ALTER TABLE "review_cases" ADD COLUMN "awaiting_publish_at" TIMESTAMPTZ(3);
